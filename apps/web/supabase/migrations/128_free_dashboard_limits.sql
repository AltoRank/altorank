-- 128: limits for the dashboard that is open without a card
-- Depends on: 085 (accounts), 091 + 127 (tool runs), 125 + 126 (preview budget).
-- Safe on either side of the deploy: code from before it names nothing here,
-- and the code that ships with it falls back to 127's daily limits, and treats
-- every account as recently seen, until it is applied.
--
-- 1. tool_runs_monthly + reserve_tool_run(): the paid free tools, by the month
--    for accounts without a plan. 127 counts by the day only.
-- 2. preview_monthly_limits + preview_spend_claim(): a month's ceiling over the
--    free setups, beside 126's daily one.
-- 3. account_visits: the day an account last opened the dashboard, so nightly
--    work stops for free accounts nobody comes back to.
-- Rollback in RUNBOOK.md.

-- 1 ---------------------------------------------------------------------------

-- Aggregate counts only, as in 127: no tool inputs, no email, no network.
create table if not exists public.tool_runs_monthly (
  month date not null,
  bucket text not null,
  runs integer not null check (runs > 0),
  plans integer not null check (plans between 0 and runs),
  primary key (month, bucket)
);
alter table public.tool_runs_monthly enable row level security;
revoke all on public.tool_runs_monthly from public, anon, authenticated;
grant select,insert,update,delete on public.tool_runs_monthly to service_role;

-- caller: apps/web/lib/public-tools/spend.ts, service role only
-- p_month_runs / p_month_plans null: no monthly limit (a trial, a plan, an
-- operator). The run is counted either way. Everything 127 checks still holds:
-- the day's reservation is its function, taken under the same lock.
create or replace function public.reserve_tool_run(
  p_user uuid, p_account uuid, p_network text, p_tool text,
  p_estimate_cents numeric, p_cap_cents numeric,
  p_month_runs integer, p_month_plans integer
) returns text language plpgsql security invoker set search_path = public as $$
declare
  m date := date_trunc('month', now() at time zone 'utc')::date;
  personal text[] := array['user:' || p_user, 'account:' || p_account];
  plan integer := (p_tool = 'growth-plan')::integer;
  result text;
begin
  perform pg_advisory_xact_lock(hashtext('public_tool_usage'));
  if p_month_runs is not null and exists (
    select 1 from public.tool_runs_monthly where month=m and bucket=any(personal) and runs>=p_month_runs)
    then return 'month_cap'; end if;
  if plan=1 and p_month_plans is not null and exists (
    select 1 from public.tool_runs_monthly where month=m and bucket=any(personal) and plans>=p_month_plans)
    then return 'month_plan_cap'; end if;

  result := public.reserve_verified_tool_run(p_user,p_account,p_network,p_tool,p_estimate_cents,p_cap_cents);
  if result <> 'allowed' then return result; end if;

  delete from public.tool_runs_monthly where month < (m - interval '1 month')::date;
  insert into public.tool_runs_monthly as v (month,bucket,runs,plans)
    select m, k, 1, plan from unnest(personal) as k
  on conflict (month,bucket) do update set runs=v.runs+1, plans=v.plans+excluded.plans;
  return 'allowed';
end;
$$;
revoke all on function public.reserve_tool_run(uuid,uuid,text,text,numeric,numeric,integer,integer) from public, anon, authenticated;
grant execute on function public.reserve_tool_run(uuid,uuid,text,text,numeric,numeric,integer,integer) to service_role;

-- 2 ---------------------------------------------------------------------------

-- One row a month, written by the first claim in it. To change this month's
-- ceiling, update the row; to change every month's, alter the default.
create table if not exists public.preview_monthly_limits (
  month date primary key,
  ceiling numeric not null default 100 check (ceiling >= 0),
  warned boolean not null default false,
  stopped boolean not null default false
);
alter table public.preview_monthly_limits enable row level security;
revoke all on public.preview_monthly_limits from public, anon, authenticated;
grant select on public.preview_monthly_limits to service_role;

-- 126's function with the month added; nothing else in it changes.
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
  monthly public.preview_monthly_limits%rowtype;
  month_used numeric;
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
  -- The month, over the same reservations. A free account's own caps bound one
  -- account; the day bounds a burst; this bounds a month of full days.
  insert into public.preview_monthly_limits(month) values(date_trunc('month',today)::date) on conflict do nothing;
  select * into strict monthly from public.preview_monthly_limits where month=date_trunc('month',today)::date for update;
  select coalesce(sum(d.reserved),0) into month_used from public.preview_daily_spend d
    where d.day>=monthly.month and d.day<(monthly.month+interval '1 month')::date;
  if monthly.ceiling-month_used < p_min or monthly.ceiling-month_used <= 0 then
    if not monthly.stopped then
      update public.preview_monthly_limits set stopped=true where month=monthly.month;
      insert into public.system_events(level,source,message,context) values
        ('error','billing.preview','Monthly preview budget refused a provider call.',
         jsonb_build_object('month',monthly.month,'reservedUsd',month_used,'ceilingUsd',monthly.ceiling));
    end if;
    return null;
  end if;
  wanted := least(p_want,daily.ceiling-daily.reserved,monthly.ceiling-month_used);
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
  if not monthly.warned and month_used+granted >= monthly.ceiling*0.8 then
    update public.preview_monthly_limits set warned=true where month=monthly.month;
    insert into public.system_events(level,source,message,context) values
      ('warn','billing.preview','Preview spending reached 80% of the monthly budget.',
       jsonb_build_object('month',monthly.month,'reservedUsd',month_used+granted,'ceilingUsd',monthly.ceiling));
  end if;
  return granted;
end;
$$;
revoke all on function public.preview_spend_claim(uuid,uuid,text,numeric,numeric) from public,anon,authenticated;
grant execute on function public.preview_spend_claim(uuid,uuid,text,numeric,numeric) to service_role;

-- 3 ---------------------------------------------------------------------------

create table if not exists public.account_visits (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  last_at timestamptz not null default now()
);
comment on table public.account_visits is
  'When someone on the account last opened the dashboard, to the day. "View as" is not a visit. Server-written only (migration 128).';
alter table public.account_visits enable row level security;
revoke all on public.account_visits from public, anon, authenticated;
grant select,insert,update,delete on public.account_visits to service_role;

-- Everyone here today starts counting from today.
insert into public.account_visits (account_id, last_at)
  select id, now() from public.accounts
on conflict (account_id) do nothing;
