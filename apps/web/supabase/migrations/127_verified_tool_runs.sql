-- Only aggregate attempts for abuse control. No tool inputs, email or raw IP.
create table if not exists public.verified_tool_runs (
  day date not null,
  bucket text not null,
  runs integer not null check (runs > 0),
  plans integer not null check (plans between 0 and runs),
  primary key (day, bucket)
);
alter table public.verified_tool_runs enable row level security;
revoke all on public.verified_tool_runs from public, anon, authenticated;
grant select,insert,update,delete on public.verified_tool_runs to service_role;

-- Take every allowance or none, even across instances. Share the lock and
-- ledger with 091 while older app instances drain during a rolling deploy.
create or replace function public.reserve_verified_tool_run(
  p_user uuid, p_account uuid, p_network text, p_tool text,
  p_estimate_cents numeric, p_cap_cents numeric
) returns text language plpgsql security invoker set search_path = public as $$
declare
  d date := (now() at time zone 'utc')::date;
  personal text[] := array['user:' || p_user, 'account:' || p_account];
  network_key text := 'network:' || p_network;
  plan integer := (p_tool = 'growth-plan')::integer;
begin
  if p_network is null or p_network !~ '^[a-f0-9]{64}$'
    or p_tool is null or p_tool !~ '^[a-z0-9-]{1,100}$'
    or p_estimate_cents is null or p_estimate_cents <= 0
    or not exists (select 1 from public.account_members where user_id=p_user and account_id=p_account)
  then return 'unavailable'; end if;

  perform pg_advisory_xact_lock(hashtext('public_tool_usage'));
  if exists (select 1 from public.verified_tool_runs where day=d and bucket=any(personal) and runs>=3)
    then return 'account_cap'; end if;
  if plan=1 and exists (select 1 from public.verified_tool_runs where day=d and bucket=any(personal) and plans>=1)
    then return 'plan_cap'; end if;
  if exists (select 1 from public.verified_tool_runs where day=d and bucket=network_key and runs>=10)
    then return 'network_cap'; end if;
  if not public.reserve_public_tool_spend(p_tool,p_estimate_cents,p_cap_cents)
    then return 'daily_cap'; end if;

  delete from public.verified_tool_runs where day < d - 1;
  insert into public.verified_tool_runs as v (day,bucket,runs,plans)
    select d, k, 1, plan from unnest(array_append(personal, network_key)) as k
  on conflict (day,bucket) do update set runs=v.runs+1, plans=v.plans+excluded.plans;
  return 'allowed';
end;
$$;
revoke all on function public.reserve_verified_tool_run(uuid,uuid,text,text,numeric,numeric) from public, anon, authenticated;
grant execute on function public.reserve_verified_tool_run(uuid,uuid,text,text,numeric,numeric) to service_role;
