-- Optional cardless preview. Apply before enabling FREE_PREVIEW_ENABLED.
-- Prior setup commitments survive workspace deletion (100, 106). Hold back
-- the same draft reserve as 106 even on the last partially funded retry.
-- caller: internal (preview_budget_claim and the server's run budget)
create or replace function public.preview_budget_room(p_run_id uuid, p_stage text)
returns numeric language sql stable set search_path = public as $$
  select greatest(0, public.run_budget_room(b.run_id,p_stage)
    + least(0, least(1, 2 - (
      select coalesce(sum(other.committed_usd),0)
      from public.onboarding_runs r
      join public.run_budgets other on other.run_id=r.id
      where r.account_id=own.account_id and r.id<>own.id
    )) - b.ceiling_usd))
  from public.run_budgets b
  join public.onboarding_runs own on own.id=b.run_id
  where b.run_id=p_run_id and own.account_id is not null;
$$;

-- caller: apps/web/lib/billing/run-budget.ts, service role only
-- Claims across different runs of one account must see each other. Settle
-- uses 106 as usual, including retaining the estimate for unpriced calls.
create or replace function public.preview_budget_claim(
  p_run_id uuid, p_stage text, p_want numeric, p_min numeric default null
) returns numeric language plpgsql set search_path = public as $$
declare
  owner_id uuid;
  room numeric;
  minimum numeric := coalesce(p_min,p_want);
begin
  if p_stage is null or p_want is null or p_want<0 or minimum<0 or minimum>p_want then
    raise exception 'Invalid preview claim' using errcode='22023';
  end if;
  select account_id into strict owner_id from public.onboarding_runs where id=p_run_id;
  if owner_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('preview:' || owner_id::text,0));
  select public.preview_budget_room(p_run_id,p_stage) into room;
  if room is null or room<minimum then
    update public.run_budgets set refused=refused+1, updated_at=now() where run_id=p_run_id;
    return null;
  end if;
  return public.run_budget_claim(p_run_id,p_stage,least(room,p_want),minimum);
end;
$$;
revoke all on function public.preview_budget_room(uuid,text) from public, anon, authenticated;
revoke all on function public.preview_budget_claim(uuid,text,numeric,numeric) from public, anon, authenticated;
grant execute on function public.preview_budget_room(uuid,text) to service_role;
grant execute on function public.preview_budget_claim(uuid,text,numeric,numeric) to service_role;
