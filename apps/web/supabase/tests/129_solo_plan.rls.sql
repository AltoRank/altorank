-- Local Supabase only. Everything here rolls back.
begin;
do $$
declare
  uid uuid := gen_random_uuid();
  acct uuid := gen_random_uuid();
  tier text;
  refused boolean := false;
begin
  insert into auth.users(id,email,email_confirmed_at) values(uid,uid::text||'@example.test',now());
  insert into accounts(id,name,slug) values(acct,'Solo',acct::text);
  insert into account_members(account_id,user_id,role) values(acct,uid,'owner');
  assert (select plan from accounts where id=acct)='starter', 'the default is unchanged';

  foreach tier in array array['solo','starter','growth','scale'] loop
    update accounts set plan=tier where id=acct;
    assert (select plan from accounts where id=acct)=tier, tier;
  end loop;

  begin
    update accounts set plan='enterprise' where id=acct;
  exception when check_violation then refused := true;
  end;
  assert refused, 'a plan nobody sells is still refused';
  assert (select count(*)=1 from pg_constraint where conrelid='public.accounts'::regclass and contype='c'
    and pg_get_constraintdef(oid) like '%plan %starter%'), 'one check on the plan';
end;
$$;

-- An owner still cannot give themselves a plan.
create temp table solo_test as select id, plan from accounts where plan='scale' and name='Solo' limit 1;
grant select on solo_test to authenticated;
select set_config('request.jwt.claims', json_build_object('sub',(select user_id from account_members where account_id=(select id from solo_test)),'role','authenticated')::text, true);
set local role authenticated;
do $$
begin
  update public.accounts set plan='solo' where id=(select id from solo_test);
exception when insufficient_privilege then null;
end;
$$;
reset role;
do $$ begin
  assert (select plan from accounts where id=(select id from solo_test))='scale', 'plan is server-written';
end; $$;
rollback;
