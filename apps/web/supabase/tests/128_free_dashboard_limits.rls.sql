-- Local Supabase only. All fixtures and reservations roll back.
begin;
do $$
declare
  uid uuid := gen_random_uuid();
  other_uid uuid := gen_random_uuid();
  acct uuid := gen_random_uuid();
  other_acct uuid := gen_random_uuid();
  site uuid := gen_random_uuid();
  run uuid := gen_random_uuid();
  ip text := repeat('a',64);
  today date := (now() at time zone 'UTC')::date;
  m date := date_trunc('month',(now() at time zone 'UTC'))::date;
  role_name text;
  tbl text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    assert not has_function_privilege(role_name,'public.reserve_tool_run(uuid,uuid,text,text,numeric,numeric,integer,integer)','execute');
    assert not has_function_privilege(role_name,'public.preview_spend_claim(uuid,uuid,text,numeric,numeric)','execute');
    foreach tbl in array array['tool_runs_monthly','preview_monthly_limits','account_visits'] loop
      assert not has_table_privilege(role_name,'public.'||tbl,'select'), tbl;
      assert not has_table_privilege(role_name,'public.'||tbl,'insert'), tbl;
    end loop;
  end loop;

  insert into auth.users(id,email,email_confirmed_at) values
    (uid,uid::text||'@example.test',now()),(other_uid,other_uid::text||'@example.test',now());
  insert into accounts(id,name,slug) values(acct,'Tools',acct::text),(other_acct,'Second',other_acct::text);
  insert into account_members(account_id,user_id,role) values(acct,uid,'owner'),(other_acct,uid,'owner'),(acct,other_uid,'admin');
  delete from public_tool_usage where day=today;
  delete from verified_tool_runs where day=today;

  -- The month's limit, by person and by account.
  assert reserve_tool_run(uid,acct,ip,'growth-plan',30,1000,3,1)='allowed';
  delete from verified_tool_runs where day=today;
  assert reserve_tool_run(uid,acct,ip,'growth-plan',30,1000,3,1)='month_plan_cap', 'one plan a month';
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,3,1)='allowed';
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,3,1)='allowed';
  delete from verified_tool_runs where day=today;
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,3,1)='month_cap';
  assert reserve_tool_run(uid,other_acct,ip,'backlink-checker',9,1000,3,1)='month_cap', 'same person, second account';
  assert reserve_tool_run(other_uid,acct,ip,'backlink-checker',9,1000,3,1)='month_cap', 'same account, second person';
  -- A plan has no monthly limit, and keeps the daily one.
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,null,null)='allowed';
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,null,null)='allowed';
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,null,null)='allowed';
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,null,null)='account_cap';
  assert (select runs from tool_runs_monthly where month=m and bucket='account:'||acct)=6, 'a refused run is not counted';
  -- Last month does not count.
  update tool_runs_monthly set month=(m-interval '1 month')::date where bucket in ('user:'||uid,'account:'||acct,'user:'||other_uid);
  delete from verified_tool_runs where day=today;
  assert reserve_tool_run(uid,acct,ip,'backlink-checker',9,1000,3,1)='allowed';

  -- The setups' month, over the same reservations as the day's.
  insert into workspaces(id,account_id,name,domain) values(site,other_acct,'Preview',site::text||'.example');
  insert into onboarding_runs(id,workspace_id,account_id,status) values(run,site,other_acct,'done');
  insert into run_budgets(run_id,workspace_id,ceiling_usd) values(run,site,1);
  delete from preview_daily_spend where day>=m;
  delete from preview_monthly_limits where month=m;
  insert into preview_monthly_limits(month,ceiling) values(m,1);
  assert preview_spend_claim(run,null,'draft',0.5,0.5)=0.5;
  assert not (select warned from preview_monthly_limits where month=m);
  assert preview_spend_claim(run,null,'draft',0.3,0.3)=0.3;
  assert (select warned from preview_monthly_limits where month=m);
  assert preview_spend_claim(run,null,'draft',0.15,0.15)=0.15;
  assert preview_spend_claim(run,null,'draft',0.1,0.1) is null, 'over the month';
  assert preview_spend_claim(run,null,'draft',0.1,0.1) is null;
  assert (select stopped from preview_monthly_limits where month=m);
  assert (select count(*)=2 from system_events where source='billing.preview' and created_at=now()), 'one warning, one stop';
  assert (select reserved from preview_daily_spend where day=today)=0.95;
end;
$$;
rollback;
