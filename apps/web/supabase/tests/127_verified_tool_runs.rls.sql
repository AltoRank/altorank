-- Local Supabase only. All fixtures and reservations roll back.
begin;
do $$
declare
  uid uuid := gen_random_uuid();
  other_uid uuid := gen_random_uuid();
  acct uuid := gen_random_uuid();
  other_acct uuid := gen_random_uuid();
  ip text := repeat('a',64);
  other_ip text := repeat('b',64);
  today date := (now() at time zone 'UTC')::date;
  role_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    assert not has_function_privilege(role_name,'public.reserve_verified_tool_run(uuid,uuid,text,text,numeric,numeric)','execute');
    assert not has_table_privilege(role_name,'public.verified_tool_runs','select');
    assert not has_table_privilege(role_name,'public.verified_tool_runs','insert');
  end loop;
  insert into auth.users(id,email) values(uid,uid::text||'@example.test'),(other_uid,other_uid::text||'@example.test');
  insert into accounts(id,name,slug) values(acct,'Tools',acct::text),(other_acct,'Second',other_acct::text);
  insert into account_members(account_id,user_id,role) values(acct,uid,'owner'),(other_acct,uid,'owner'),(acct,other_uid,'admin');
  delete from public.public_tool_usage where day=today;
  delete from public.verified_tool_runs where day=today;
  assert reserve_verified_tool_run(other_uid,other_acct,ip,'growth-plan',30,100)='unavailable';
  assert reserve_verified_tool_run(uid,acct,ip,'growth-plan',30,0)='daily_cap';
  assert not exists (select 1 from verified_tool_runs where day=today);
  assert reserve_verified_tool_run(uid,acct,ip,'growth-plan',30,100)='allowed';
  assert reserve_verified_tool_run(uid,acct,other_ip,'growth-plan',30,100)='plan_cap';
  assert reserve_verified_tool_run(uid,acct,ip,'keyword-research',4,100)='allowed';
  insert into verified_tool_runs(day,bucket,runs,plans) values(today,'network:'||other_ip,10,0);
  assert reserve_verified_tool_run(uid,acct,other_ip,'backlink-checker',9,100)='network_cap';
  assert reserve_verified_tool_run(uid,acct,ip,'backlink-checker',9,100)='allowed';
  assert reserve_verified_tool_run(uid,other_acct,ip,'alt-text-generator',1,100)='account_cap';
  assert reserve_verified_tool_run(other_uid,acct,ip,'alt-text-generator',1,100)='account_cap';
  assert (select sum(cost_cents) from public_tool_usage where day=today)=43;
end $$;
rollback;
