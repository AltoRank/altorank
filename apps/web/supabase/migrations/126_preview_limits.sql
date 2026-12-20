-- Apply after 125 and before enabling the preview. Service-role writes only.
-- Daily and wizard limits count gross authorizations. Unpriced responses,
-- lost responses and settlement across midnight cannot restore this credit.
create table if not exists public.preview_daily_spend (
  day date primary key,
  reserved numeric not null default 0 check (reserved >= 0),
  ceiling numeric not null default 10 check (ceiling >= 0),
  warned boolean not null default false,
  stopped boolean not null default false
);
create table if not exists public.preview_allowances (
  account_id uuid primary key,
  site_hash bytea not null,
  owner_hash bytea not null,
  wizard_usd numeric not null default 0 check (wizard_usd between 0 and 0.25),
  started_at timestamptz not null default now()
);
-- Intentionally no site/account FK. Deletion must not restore a new allowance.
create index if not exists preview_allowances_site on public.preview_allowances(site_hash,started_at);
create index if not exists preview_allowances_owner on public.preview_allowances(owner_hash,started_at);
alter table public.preview_daily_spend enable row level security;
alter table public.preview_allowances enable row level security;
revoke all on public.preview_daily_spend, public.preview_allowances from public, anon, authenticated;
grant select on public.preview_daily_spend, public.preview_allowances to service_role;

-- caller: apps/web/lib/billing/run-budget.ts, service role only
create or replace function public.preview_spend_claim(
  p_run_id uuid, p_door_id uuid, p_stage text, p_want numeric, p_min numeric
) returns numeric language plpgsql security definer set search_path = '' as $$
declare
  acct uuid;
  site uuid;
  domain_key bytea;
  owner_key bytea;
  today date := (now() at time zone 'UTC')::date;
  daily public.preview_daily_spend%rowtype;
  allowance public.preview_allowances%rowtype;
  wanted numeric;
  granted numeric;
begin
  if num_nonnulls(p_run_id,p_door_id) <> 1 or p_want is null or p_min is null
     or p_min < 0 or p_want < p_min or p_want <= 0 or p_stage is null then return null; end if;
  if p_run_id is not null then
    select r.account_id,r.workspace_id into acct,site from public.onboarding_runs r
      join public.run_budgets b on b.run_id=r.id and b.workspace_id=r.workspace_id where r.id=p_run_id;
  else
    select d.account_id,d.workspace_id into acct,site from public.spend_door_uses d
      where d.id=p_door_id and d.door in ('wizard-site-read','wizard-rivals','wizard-rival-resolve')
        and d.used_at > now() - interval '30 minutes';
  end if;
  if acct is null or site is null then return null; end if;

  select sha256(convert_to(nullif(regexp_replace(lower(rtrim(trim(w.domain),'.')), '^www[.]',''),''),'UTF8')),
         sha256(convert_to(regexp_replace(lower(u.email),'[+][^@]*@','@'),'UTF8'))
    into domain_key,owner_key from public.workspaces w
    join public.account_members m on m.account_id=w.account_id and m.role='owner'
    join auth.users u on u.id=m.user_id and u.email_confirmed_at is not null
    where w.id=site and w.account_id=acct order by m.created_at,m.id limit 1;
  if domain_key is null or owner_key is null then return null; end if;

  -- One short transaction, no provider work under this lock. Serialize claims
  -- across workers, sites and account recreation, including at a UTC rollover.
  perform pg_advisory_xact_lock(hashtextextended('altorank:preview:reservations',0));
  select * into allowance from public.preview_allowances where account_id=acct;
  if not found then
    -- Orphaned fingerprints have no purpose once the repeat window closes.
    delete from public.preview_allowances p where p.started_at<=now()-interval '30 days'
      and not exists(select 1 from public.accounts a where a.id=p.account_id);
    -- Allow an agency and a client to evaluate one site. Neither the same
    -- owner nor a third new account can mint another preview within 30 days.
    if exists(select 1 from public.preview_allowances where owner_hash=owner_key and started_at>now()-interval '30 days')
       or (select count(*) from public.preview_allowances where site_hash=domain_key and started_at>now()-interval '30 days')>=2
    then return null; end if;
    insert into public.preview_allowances(account_id,site_hash,owner_hash)
      values(acct,domain_key,owner_key) returning * into allowance;
  elsif allowance.site_hash<>domain_key then return null;
  end if;

  insert into public.preview_daily_spend(day) values(today) on conflict do nothing;
  select * into strict daily from public.preview_daily_spend where day=today for update;
  wanted := least(p_want,daily.ceiling-daily.reserved);
  if wanted < p_min or wanted <= 0 then
    if not daily.stopped then
      update public.preview_daily_spend set stopped=true where day=today;
      insert into public.system_events(level,source,message,context) values
        ('error','billing.preview','Daily preview budget refused a provider call.',
         jsonb_build_object('day',today,'reservedUsd',daily.reserved,'ceilingUsd',daily.ceiling));
    end if;
    return null;
  end if;
  if p_run_id is not null then
    granted := public.preview_budget_claim(p_run_id,p_stage,wanted,p_min);
  else
    granted := least(wanted,0.25-allowance.wizard_usd);
    if granted < p_min or granted <= 0 then return null; end if;
    update public.preview_allowances set wizard_usd=wizard_usd+granted where account_id=acct;
  end if;
  if granted is null or granted <= 0 then return null; end if;
  update public.preview_daily_spend set reserved=reserved+granted where day=today;
  if not daily.warned and daily.reserved+granted >= daily.ceiling*0.8 then
    update public.preview_daily_spend set warned=true where day=today;
    insert into public.system_events(level,source,message,context) values
      ('warn','billing.preview','Preview spending reached 80% of the daily budget.',
       jsonb_build_object('day',today,'reservedUsd',daily.reserved+granted,'ceilingUsd',daily.ceiling));
  end if;
  return granted;
end;
$$;
revoke all on function public.preview_spend_claim(uuid,uuid,text,numeric,numeric) from public,anon,authenticated;
grant execute on function public.preview_spend_claim(uuid,uuid,text,numeric,numeric) to service_role;

-- The sign-off is a durable account entitlement separate from the queue.
-- Never cascade on site/article/connection deletion. An uncertain transfer
-- stays claimed until a human reconciles the CMS and the delivery log.
create table if not exists public.preview_publications (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  workspace_id uuid not null,
  article_id uuid not null unique,
  destination_id uuid not null,
  delivery_mode text not null check (delivery_mode in ('publish','draft')),
  approved_by uuid not null,
  approved_at timestamptz not null default now(),
  version_at timestamptz not null,
  outcome text not null default 'pending' check (outcome in ('pending','live','draft','uncertain'))
);
alter table public.preview_publications enable row level security;
revoke all on public.preview_publications from public,anon,authenticated;
grant select,update(outcome) on public.preview_publications to service_role;

-- caller: apps/web/app/actions/publish.ts, service role only
create or replace function public.claim_preview_publication(
  p_account uuid, p_site uuid, p_article uuid, p_owner uuid,
  p_destination uuid, p_mode text, p_version timestamptz, p_content jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.accounts a join public.account_members m on m.account_id=a.id
    join auth.users u on u.id=m.user_id join public.workspaces w on w.account_id=a.id
    where a.id=p_account and w.id=p_site and m.user_id=p_owner and m.role='owner'
      and (m.workspace_ids is null or p_site=any(m.workspace_ids))
      and u.email_confirmed_at is not null and a.trial_ends_at is null
      and a.stripe_subscription_id is null and coalesce(a.plan_status,'') not in ('active','trialing')
  ) then return false; end if;
  if (select r.article_id from public.onboarding_runs r
      where r.account_id=p_account and r.article_id is not null order by r.started_at,r.id limit 1)
      is distinct from p_article then return false; end if;
  if not exists (
    select 1 from public.workspace_integrations wi join public.integrations i on wi.integration_id=i.id
    where wi.workspace_id=p_site and wi.id=p_destination and i.tag='CMS'
      and wi.publish_mode=p_mode and not coalesce(wi.needs_reconnect,false)
  ) then return false; end if;
  perform 1 from public.articles a where a.id=p_article and a.workspace_id=p_site
    and a.status='review' and a.held_by is null and a.approved_by is null and a.scheduled_at is null
    and a.external_id is null and a.published_at is null and a.published_url is null
    and a.found_on_site_at is null and a.updated_at=p_version and a.content=p_content
    and a.content is not null and a.word_count>0 for update;
  if not found then return false; end if;
  insert into public.preview_publications
    (account_id,workspace_id,article_id,approved_by,destination_id,delivery_mode,version_at)
    values(p_account,p_site,p_article,p_owner,p_destination,p_mode,p_version)
    on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.claim_preview_publication(uuid,uuid,uuid,uuid,uuid,text,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.claim_preview_publication(uuid,uuid,uuid,uuid,uuid,text,timestamptz,jsonb) to service_role;
