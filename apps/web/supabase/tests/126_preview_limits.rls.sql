-- Local Supabase only. All fixtures, reservations and events roll back.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  acct uuid := gen_random_uuid();
  site uuid := gen_random_uuid();
  run uuid := gen_random_uuid();
  door uuid := gen_random_uuid();
  article uuid := gen_random_uuid();
  dest uuid := gen_random_uuid();
  at_time timestamptz := now();
  today date := (now() at time zone 'UTC')::date;
  post jsonb := '{"type":"doc","content":[{"type":"paragraph"}]}';
  domain text := site::text||'.example';
  other uuid;
  other_site uuid;
  other_door uuid;
  result numeric;
  role_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    assert not has_function_privilege(role_name,'public.preview_spend_claim(uuid,uuid,text,numeric,numeric)','execute');
    assert not has_function_privilege(role_name,'public.claim_preview_publication(uuid,uuid,uuid,uuid,uuid,text,timestamptz,jsonb)','execute');
    assert not has_table_privilege(role_name,'public.preview_publications','insert');
    assert not has_table_privilege(role_name,'public.preview_allowances','select');
  end loop;
  insert into auth.users(id,email) values(owner_id,owner_id::text||'@example.test');
  insert into accounts(id,name,slug) values(acct,'Preview',acct::text);
  insert into account_members(account_id,user_id,role) values(acct,owner_id,'owner');
  insert into workspaces(id,account_id,name,domain) values(site,acct,'Preview',domain);
  insert into articles(id,workspace_id,title,slug,status,content,word_count,updated_at)
    values(article,site,'Preview','preview','review',post,30,at_time);
  insert into workspace_integrations(id,workspace_id,integration_id,publish_mode) values(dest,site,'webhook','draft');
  insert into onboarding_runs(id,workspace_id,account_id,status,article_id) values(run,site,acct,'done',article);
  insert into run_budgets(run_id,workspace_id,ceiling_usd) values(run,site,1);
  insert into spend_door_uses(id,account_id,workspace_id,door) values(door,acct,site,'wizard-site-read');
  insert into preview_daily_spend(day,ceiling) values(today,1)
    on conflict(day) do update set reserved=0,ceiling=1,warned=false,stopped=false;

  assert preview_spend_claim(run,null,'draft',0.10,0.10) is null, 'unverified owner';
  assert not claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time,post);
  update auth.users set email_confirmed_at=now() where id=owner_id;
  assert preview_spend_claim(null,door,'other',0.25,0.25)=0.25;
  assert preview_spend_claim(null,door,'other',0.01,0.01) is null, 'wizard cap';
  assert preview_spend_claim(run,null,'draft',0.55,0.55)=0.55;
  assert (select warned from preview_daily_spend where day=today);
  assert preview_spend_claim(run,null,'draft',0.21,0.21) is null, 'daily cutoff';
  assert preview_spend_claim(run,null,'draft',0.21,0.21) is null;
  assert (select count(*)=2 from system_events where source='billing.preview' and created_at=now()), 'deduplicate alerts';
  assert preview_spend_claim(run,null,'draft',0.30,0.10)=0.20, 'resized grant';
  assert (select reserved=1 from preview_daily_spend where day=today);
  assert (select committed_usd=0.75 from run_budgets where run_id=run);
  update preview_daily_spend set ceiling=10 where day=today;
  update workspaces set domain='different.example' where id=site;
  assert preview_spend_claim(run,null,'draft',0.01,0.01) is null, 'rotating sites';
  update workspaces set domain=site::text||'.example' where id=site;

  assert not claim_preview_publication(acct,site,article,owner_id,dest,'publish',at_time,post), 'mode changed';
  assert not claim_preview_publication(acct,site,article,owner_id,gen_random_uuid(),'draft',at_time,post);
  assert not claim_preview_publication(acct,site,article,gen_random_uuid(),dest,'draft',at_time,post);
  assert not claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time,'{}');
  assert not claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time-interval '1 second',post);
  update accounts set trial_ends_at=now()-interval '1 day' where id=acct;
  assert not claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time,post), 'expired trial';
  update accounts set trial_ends_at=null where id=acct;
  assert claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time,post);
  assert not claim_preview_publication(acct,site,article,owner_id,dest,'draft',at_time,post), 'duplicate';
  delete from workspaces where id=site;
  assert exists(select 1 from preview_publications where account_id=acct);
  delete from accounts where id=acct;
  -- Same owner cannot start over. A second verified owner can try the same
  -- domain, but no third owner can farm it through a www alias.
  for i in 1..3 loop
    other:=gen_random_uuid(); other_site:=gen_random_uuid(); other_door:=gen_random_uuid();
    if i>1 then
      owner_id:=gen_random_uuid();
      insert into auth.users(id,email,email_confirmed_at) values(owner_id,owner_id::text||'@example.test',now());
    end if;
    insert into accounts(id,name,slug) values(other,'Preview',other::text);
    insert into account_members(account_id,user_id,role) values(other,owner_id,'owner');
    insert into workspaces(id,account_id,name,domain) values(other_site,other,'Preview','www.'||domain);
    insert into spend_door_uses(id,account_id,workspace_id,door) values(other_door,other,other_site,'wizard-rivals');
    result:=preview_spend_claim(null,other_door,'other',0.02,0.02);
    assert (result is not null) = (i=2), 'recreated account or repeated site';
    delete from accounts where id=other;
  end loop;
end;
$$;
rollback;
