# Migration runbook

How to take the production database from wherever it is to the current head of
`apps/web/supabase/migrations/`, one file at a time, with `psql`.

Migrations here are applied **by hand**, not by CI and not by the Supabase CLI.
There is no `schema_migrations` bookkeeping table: the pre-flight query below
works out what is applied by looking for one distinguishing object per file.

Verified 2026-09-05 against a fresh `supabase/postgres:15.8.1.060` container:
files 001–061 apply cleanly in numeric order (see
`docs/integration/MIGRATION-REPORT-2026-09-05.md` for the evidence and the
caveats). 062–078 have not been through that container check; they are in the
pre-flight query below and each is `if not exists` / `if exists` throughout, so
re-running one is safe — except 072, whose `create policy` statements are not
guarded (see its note below).

**Head is 085**, plus **091** (public tool usage), **093** (draft claims), **094** (found on site), **095** (site pages extract), **097** (article text server-only), **098** (fact check unchecked), **099** (trial gate server writes), **100** (pre-trial spend bounds), **101** (account creator), **102** (rows stay put, and the member-role guard), **104** (onboarding nothing planned; 103 is taken by an open branch), **105** (publish_log found on site), **106** (run budgets), **107** (first-look timings, the streamed first body and the owed-body record), **108** (the first body's counts-only progress), **109** (approval written by server), **110** (Shopify installations), **111** (member scope guards), **112** (article images served by path, not listed), **113** (who pushed a reviewed rewrite, written by the server), **114** (blog keys), **115** (Search Console sync outcome), **116** (how often a paid door may be pressed, the Operations totals, and the customer's own last sign-in across "View as") and **117** (refresh engine bookkeeping) and **118** (Shopify billing) and **121** (pre-trial gate visits; 119 and 120 are taken by open branches) and **122** (AI-visibility sweeps as sampled runs) and **123** (what a first look read, kept for replay), each with its section at the end. **101, 104, 105, 106, 107, 108, 110, 118, 121, 122 and 123 go in BEFORE their code is deployed; 097, 099, 100, 109, 111, 113, 114, 115, 116 and 117 go in AFTER**; **102 and 112 go in any time**, and so do **128** and **129** (129 before Solo's two Stripe variables are set) - see §3. **086–090 are not in this runbook**: they shipped without entries; check each by hand before applying 091, which does not depend on any of them. The one-line-per-file list in §3 and the pre-flight query in §1
both run to the head; `lib/__tests__/migration-runbook.test.ts` fails when a file is missing from either. **085 renames `agencies` → `accounts`** (and `agency_id`, `agency_members`, the RLS helpers); every pre-flight marker that named an old object now accepts either name, so the query reads correctly before and after it. **There is no 081**: it was left free for a track that never
shipped it, and a gap is not a missing file — do not go looking for one. **083 is not
listed here**: it shipped from another branch without a runbook entry; check it by
hand (`accounts.free_drafts_used`) before applying 084. (076
and 077 came from two tracks on the same day and are
independent of each other; either may be applied first. 078 stacks on the same
branch as 076 and does not depend on it.) If you add a
migration, add its marker to the query in the same
commit — the post-flight step is "every row is `t`", and a file with no row
passes that check by being absent from it.

## Conventions

- "Deployed" means live on the app's own address. For `app.altorank.co` a merge to
  `main` does not do that: since 2026-12-30 somebody runs `node cloudflare/deploy.mjs`.
  Where a note below says that Vercel builds `main`, read that.
- `DATABASE_URL` is the direct Postgres connection string of the target project
  (the `postgres` role, port 5432 or the session pooler). Never paste it into a
  file in this repository.
- Every file is applied with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f <file>`:
  - `-v ON_ERROR_STOP=1` aborts at the first failing statement instead of
    ploughing on.
  - `-1` wraps the whole file in one transaction, so a failure leaves nothing
    half-applied. None of the files use `CREATE INDEX CONCURRENTLY`, so this is
    safe for all of them.
- Run from the repository root; paths below are relative to it.
- Apply in numeric order and never skip a number. A few files depend on an
  earlier one from a different PR (listed under **Dependencies**), so a
  lower-numbered file whose PR has not merged yet blocks the higher one.
- Take a backup or a point-in-time-recovery marker before a batch. Several
  files are not reversible without data loss (see **Rollback notes**).

## 1. Pre-flight: what is already applied?

Paste this into `psql "$DATABASE_URL"`. It prints one row per migration file
with `t` (applied) or `f` (not applied). It assumes 001 is present, which is
true of every environment that has ever run the app; on a truly empty database
run 001 first.

```sql
with col as (
  select table_name t, column_name c, column_default d, is_nullable n,
         col_description((table_schema||'.'||table_name)::regclass, ordinal_position) cm
  from information_schema.columns where table_schema = 'public'
),
chk as (
  select conname, pg_get_constraintdef(oid) def from pg_constraint
),
m(file, applied) as (values
  ('001_initial_schema',                     to_regclass('public.agencies') is not null or to_regclass('public.accounts') is not null),
  ('002_backend_additions',                  exists (select 1 from col where t='articles' and c='external_id')),
  ('003_publishing_schedule',                to_regclass('public.publishing_cadences') is not null),
  ('004_workspace_locale_and_integrations',  exists (select 1 from col where t='workspaces' and c='language')),
  ('005_featured_images',                    exists (select 1 from col where t='articles' and c='featured_image_url')),
  ('006_analytics_metrics',                  to_regclass('public.analytics_metrics') is not null),
  ('007_content_refresh',                    exists (select 1 from col where t='articles' and c='replaces_article_id')),
  ('008_backlink_exchange',                  to_regclass('public.backlink_exchanges') is not null),
  ('009_domain_audits',                      to_regclass('public.domain_audits') is not null),
  ('010_invites',                            to_regclass('public.invites') is not null),
  ('011_rls_backlinks_audits_invites',       exists (select 1 from pg_policy where polname in ('Exchanges visible to requester or provider agency','Exchanges visible to requester or provider account'))),
  ('012_tool_leads',                         to_regclass('public.tool_leads') is not null),
  ('013_approval_workflow',                  exists (select 1 from chk where conname='articles_status_check' and def like '%approved%')),
  ('014_billing',                            exists (select 1 from col where t in ('agencies','accounts') and c='plan_status')),
  ('015_article_research',                   exists (select 1 from col where t='articles' and c='research')),
  ('016_fix_agency_members_rls_recursion',   to_regprocedure('public.user_admin_agency_ids()') is not null or to_regprocedure('public.user_admin_account_ids()') is not null),
  ('017_autonomous_generation',              exists (select 1 from col where t='workspaces' and c='auto_generate')),
  ('018_domain_analysis',                    exists (select 1 from col where t='domain_audits' and c='readiness')),
  ('019_topical_profile',                    exists (select 1 from col where t='workspaces' and c='topical_profile')),
  ('020_ai_visibility',                      to_regclass('public.geo_prompts') is not null),
  ('021_ranked_keywords',                    exists (select 1 from col where t='domain_audits' and c='ranked_keywords')),
  ('022_article_selection_rationale',        exists (select 1 from col where t='articles' and c='selection_reasons')),
  ('023_unmeasured_dr_is_null',              exists (select 1 from col where t='workspaces' and c='dr' and d is null)),
  ('024_detected_platform',                  exists (select 1 from col where t='workspaces' and c='detected_platform')),
  ('025_provider_spend',                     to_regclass('public.provider_spend') is not null),
  ('026_unranked_is_null',                   exists (select 1 from col where t='keyword_rankings' and c='position' and n='YES')),
  ('027_citation_readiness',                 exists (select 1 from col where t='articles' and c='aeo_score')),
  ('028_indexnow_key',                       exists (select 1 from col where t='workspaces' and c='indexnow_key')),
  ('029_growth_plans',                       to_regclass('public.growth_plans') is not null),
  ('030_admin_impersonations',               to_regclass('public.admin_impersonations') is not null),
  ('031_workspace_domain_unique',            to_regclass('public.workspaces_agency_domain_unique') is not null or to_regclass('public.workspaces_account_domain_unique') is not null),
  ('032_backlink_detail',                    exists (select 1 from col where t='backlinks' and c='source_url')),
  ('033_agency_google',                      to_regclass('public.agency_integrations') is not null or to_regclass('public.account_integrations') is not null),
  ('034_workspace_metrics',                  to_regclass('public.workspace_metrics') is not null),
  ('035_keyword_source',                     exists (select 1 from col where t='keywords' and c='source')),
  ('036_keyword_source_gap',                 exists (select 1 from chk where conname='keywords_source_check' and def like '%gap%')),
  ('037_bing_webmaster',                     exists (select 1 from chk where conname='analytics_metrics_source_check' and def like '%bing%')),
  ('038_analytics_metrics_rls',              (select relrowsecurity from pg_class where oid = to_regclass('public.analytics_metrics'))),
  ('039_exchange_content_credits',           exists (select 1 from chk where conname='backlink_credits_reason_check' and def like '%supply_article%')),
  ('040_git_integration',                    exists (select 1 from integrations where id='git')),
  ('041_generation_pace',                    exists (select 1 from chk where conname='workspaces_auto_generate_weekly_limit_check')),
  ('042_default_pace',                       exists (select 1 from col where t='workspaces' and c='auto_generate_weekly_limit' and d='7')),
  ('043_article_link_checks',                exists (select 1 from col where t='articles' and c='link_checks')),
  ('044_site_pages',                         to_regclass('public.site_pages') is not null),
  ('045_article_images_bucket',              exists (select 1 from storage.buckets where id='article-images')),
  ('046_site_pages_type',                    exists (select 1 from col where t='site_pages' and c='page_type')),
  ('047_site_pages_rendered',                exists (select 1 from col where t='site_pages' and c='rendered_by')),
  ('048_workspace_business_profile',         exists (select 1 from col where t='workspaces' and c='business_profile')),
  ('049_onboarding_plan (tables/columns)',   to_regclass('public.workspace_output_settings') is not null),
  ('049_onboarding_plan (language CHECK)',   exists (select 1 from chk where conname='workspaces_language_is_code')),
  ('050_keyword_object',                     exists (select 1 from col where t='keywords' and c='article_type')),
  ('051_api_keys',                           to_regclass('public.api_keys') is not null),
  ('052_refresh_engine',                     to_regclass('public.refresh_candidates') is not null),
  ('053_workspace_roles',                    to_regprocedure('public.user_workspace_ids()') is not null),
  ('054_keyword_research',                   to_regclass('public.keyword_research_runs') is not null),
  ('055_linking',                            to_regclass('public.link_sources') is not null),
  ('056_wordpress_plugin',                   exists (select 1 from chk where conname='publish_log_triggered_by_check' and def like '%webhook%')),
  ('057_public_checks',                      to_regclass('public.public_checks') is not null),
  ('058_agency_attribution',                 exists (select 1 from col where t in ('agencies','accounts') and c='attribution_source')),
  ('059_publish_mode_and_retry',             exists (select 1 from col where t='publish_log' and c='retry_of')),
  ('060_keyword_cpc',                        exists (select 1 from col where t='keywords' and c='cpc' and cm is not null)),
  ('061_workspace_pause_meta',               exists (select 1 from col where t='workspaces' and c='paused_meta')),
  ('062_workspace_scope_followups',          exists (select 1 from pg_policy where polname='Research runs by access')),
  ('064_output_toggles',                     exists (select 1 from col where t='workspace_output_settings' and c='infographics')),
  ('065_integration_tile_copy',              exists (select 1 from integrations where id='magento' and description like 'Static CMS pages%')),
  ('066_reports_bucket',                     exists (select 1 from storage.buckets where id='reports' and not public)),
  ('067_keyword_source_types',               exists (select 1 from chk where conname='keywords_source_type_check' and def like '%playbook%')),
  ('068_workspace_share_token',              exists (select 1 from col where t='workspaces' and c='share_token')),
  ('069_generate_idempotency',               to_regclass('public.agent_idempotency_keys') is not null),
  ('070_google_needs_reconnect',             exists (select 1 from col where t='workspace_integrations' and c='needs_reconnect')),
  ('071_billing_past_due',                   exists (select 1 from col where t in ('agencies','accounts') and c='payment_failed_at')),
  ('072_tenant_authz_hardening',             exists (select 1 from pg_trigger where tgname in ('agencies_guard_privileged_columns','accounts_guard_privileged_columns'))),
  ('073_lifecycle_emails',                   to_regclass('public.idx_invites_one_pending_per_email') is not null),
  ('074_one_autonomous_draft_per_keyword',   to_regclass('public.idx_articles_one_autonomous_draft_per_keyword') is not null),
  ('075_reports_one_per_period',             to_regclass('public.idx_reports_one_per_period') is not null),
  ('076_onboarding_runs',                    to_regclass('public.onboarding_runs') is not null),
  ('077_workspace_vocabulary_comments',      exists (select 1 from col where t='workspaces' and c='paused_meta' and cm like '%Pause this workspace%')),
  ('078_site_pages_tech_findings',           exists (select 1 from col where t='site_pages' and c='tech_findings')),
  ('079_auto_approve',                       exists (select 1 from col where t='workspaces' and c='auto_approve')),
  ('080_oauth_connectors',                   to_regclass('public.oauth_codes') is not null),
  ('082_system_events',                      to_regclass('public.system_events') is not null),
  ('084_analysis_attempts',                  exists (select 1 from col where t='workspaces' and c='analysis_attempts')),
  ('085_agencies_to_accounts',               to_regclass('public.accounts') is not null and to_regclass('public.agencies') is null),
  ('091_public_tool_usage',                  to_regclass('public.public_tool_usage') is not null and to_regprocedure('public.reserve_public_tool_spend(text,numeric,numeric)') is not null),
  ('093_draft_claims',                       exists (select 1 from col where t='calendar_entries' and c='draft_owed_at') and exists (select 1 from col where t='workspaces' and c='trial_resume_claimed_at')),
  ('097_article_body_server_only',           not has_column_privilege('authenticated', 'public.articles', 'content', 'SELECT')),
  ('095_site_pages_extract',                 exists (select 1 from col where t='site_pages' and c='extract')),
  ('094_found_on_site',                      to_regclass('public.found_on_site_checks') is not null and exists (select 1 from col where t='articles' and c='found_on_site_rejected') and exists (select 1 from col where t='workspaces' and c='found_on_site_unreadable')),
  ('098_fact_check_unchecked',               exists (select 1 from pg_constraint where conname = 'articles_fact_check_verdict_check' and pg_get_constraintdef(oid) like '%unchecked%')),
  ('099_trial_gate_server_writes',           not has_table_privilege('authenticated', 'public.api_keys', 'INSERT') and pg_get_functiondef('public.accounts_guard_privileged_columns'::regproc) like '%free_drafts_used%'),
  ('100_pre_trial_spend_bounds',             not has_table_privilege('authenticated', 'public.workspaces', 'INSERT') and exists (select 1 from pg_trigger where tgname = 'account_members_guard_own_row') and not has_column_privilege('authenticated', 'public.workspaces', 'first_analysed_at', 'UPDATE')),
  ('101_account_creator',                    exists (select 1 from col where t='accounts' and c='created_by') and not has_table_privilege('authenticated', 'public.account_members', 'INSERT')),
  ('102_rows_stay_put',                      exists (select 1 from pg_trigger where tgname = 'account_members_guard_roles') and exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'rows_stay_put' and c.relname = 'articles')),
  ('104_onboarding_nothing_planned',         exists (select 1 from col where t='onboarding_runs' and c='empty_pool') and exists (select 1 from chk where conname='onboarding_runs_status_check' and def like '%nothing_planned%')),
  ('105_publish_log_found_on_site',          exists (select 1 from col where t='publish_log' and c='source') and exists (select 1 from col where t='publish_log' and c='url') and to_regclass('public.publish_log_found_on_site_once') is not null),
  ('106_run_budgets',                        to_regclass('public.run_budgets') is not null and exists (select 1 from col where t='provider_spend' and c='stage') and to_regprocedure('public.run_budget_claim(uuid,text,numeric,numeric)') is not null),
  ('107_fast_first_look',                    exists (select 1 from col where t='onboarding_runs' and c='timings') and exists (select 1 from col where t='articles' and c='body_stream') and not has_column_privilege('authenticated', 'public.articles', 'body_stream', 'SELECT') and to_regclass('public.owed_bodies') is not null and exists (select 1 from pg_trigger where tgname = 'articles_body_stream_server_only')),
  ('108_first_body_progress',                exists (select 1 from col where t='articles' and c='body_progress') and not has_column_privilege('authenticated', 'public.articles', 'body_progress', 'SELECT') and pg_get_functiondef('public.articles_body_stream_server_only'::regproc) like '%body_progress%'),
  ('109_approval_written_by_server',         exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'articles_guard_approval' and c.relname = 'articles') and exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'workspaces_guard_auto_approve' and c.relname = 'workspaces')),
  ('111_member_scope_guards',                exists (select 1 from pg_trigger where tgname = 'api_keys_creator_sees_every_site') and exists (select 1 from pg_trigger where tgname = 'workspaces_domain_needs_every_site') and exists (select 1 from pg_trigger where tgname = 'workspace_integrations_google_server_written') and not has_column_privilege('authenticated', 'public.account_integrations', 'tokens', 'SELECT') and pg_get_functiondef('public.account_members_guard_roles'::regproc) like '%actor_sites%'),
  ('112_article_images_private',             not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'Article images are readable by anyone')),
  ('113_push_record',                        exists (select 1 from col where t='refresh_executions' and c='pushed_by') and exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'refresh_executions_guard_push' and c.relname = 'refresh_executions')),
  ('114_blog_keys',                          exists (select 1 from col where t='api_keys' and c='workspace_id') and exists (select 1 from pg_constraint where conname = 'api_keys_blog_key_shape') and exists (select 1 from pg_trigger where tgname = 'api_keys_site_in_account')),
  ('115_gsc_sync_outcome',                   exists (select 1 from col where t='workspace_integrations' and c='last_synced_at') and exists (select 1 from col where t='workspace_integrations' and c='synced_from') and exists (select 1 from col where t='workspace_integrations' and c='synced_through')),
  ('116_spend_doors',                        to_regclass('public.spend_door_uses') is not null and to_regprocedure('public.take_spend_door(uuid,uuid,text,jsonb)') is not null and to_regprocedure('public.provider_spend_summary(timestamptz)') is not null and exists (select 1 from col where t='admin_impersonations' and c='target_last_sign_in_at') and exists (select 1 from col where t='provider_spend' and c='job')),
  ('117_refresh_engine',                     exists (select 1 from col where t='refresh_tasks' and c='started_at') and exists (select 1 from col where t='refresh_candidates' and c='resolved_at')),
  ('110_shopify_installations',             exists (select 1 from col where t='shopify_installations' and c='refresh_token') and exists (select 1 from col where t='shopify_webhook_events' and c='webhook_id')),
  ('118_shopify_billing',                   exists (select 1 from col where t='accounts' and c='billing_provider') and exists (select 1 from col where t='shopify_installations' and c='shop_gid')),
  ('121_gate_visits',                       to_regclass('public.gate_visits') is not null),
  ('122_geo_sampling',                      to_regclass('public.geo_runs') is not null and exists (select 1 from col where t='geo_results' and c='run_id') and exists (select 1 from col where t='workspaces' and c='geo_samples')),
  ('123_first_look_replays',                to_regclass('public.first_look_replays') is not null),
  ('124_retention_offers',                  to_regclass('public.retention_offers') is not null),
  ('125_preview_setup_budget',             to_regprocedure('public.preview_budget_claim(uuid,text,numeric,numeric)') is not null and to_regprocedure('public.preview_budget_room(uuid,text)') is not null),
  ('126_preview_limits',                    to_regprocedure('public.preview_spend_claim(uuid,uuid,text,numeric,numeric)') is not null and to_regprocedure('public.claim_preview_publication(uuid,uuid,uuid,uuid,uuid,text,timestamptz,jsonb)') is not null),
  ('127_verified_tool_runs',               to_regprocedure('public.reserve_verified_tool_run(uuid,uuid,text,text,numeric,numeric)') is not null),
  ('128_free_dashboard_limits',            to_regprocedure('public.reserve_tool_run(uuid,uuid,text,text,numeric,numeric,integer,integer)') is not null and to_regclass('public.preview_monthly_limits') is not null and to_regclass('public.account_visits') is not null),
  ('129_solo_plan',                         exists (select 1 from pg_constraint where conname = 'accounts_plan_check' and pg_get_constraintdef(oid) like '%solo%'))
)
select file, applied from m order by file;
```

Notes on two markers:

- `049` has two rows because two versions of the file exist on open branches.
  The newer one (on `sup-onboarding-wizard`) adds the `workspaces_language_is_code`
  CHECK; the older one does not. If the first row is `t` and the second `f`,
  re-run the current `049_onboarding_plan.sql` — it is idempotent apart from
  the policy line, which 053 has by then replaced (see report).
- `060` is detected by the column *comment* on `keywords.cpc`, because 050
  also adds the column. `060` applied is what puts the comment there.
- **`063` has no row and cannot have one.** It is a one-shot data backfill
  whose predicate is `created_at < now()`, so any workspace created *after* it
  ran and not yet onboarded looks identical to a database it never touched.
  There is nothing to detect. It is idempotent and cheap: if you are unsure,
  run it again.

## 2. Pre-checks that can make a file fail on real data

Run these before the batch that contains the file. Empty result = safe.

**049 — `workspaces.language` must normalise to a locale code.**
The file rewrites labels ("English") to codes and then adds a CHECK. Any row
the rewrite cannot turn into `^[a-z]{2}(-[a-z]{2})?$` makes the `ADD CONSTRAINT`
fail and the whole file roll back.

```sql
select id, name, language from workspaces
where language !~ '^[a-z]{2}(-[a-z]{2})?$'
  and language !~* '^(english|italian|spanish|french|german|portuguese|dutch)'
  and lower(left(language, 2)) !~ '^[a-z]{2}$';
```

Fix offending rows by hand (`update workspaces set language = 'en' where id = ...`).

**054 — `keywords.status` values must all be in the new list.**
The new CHECK is a superset of the old one (adds `stored`), so this is a
formality:

```sql
select status, count(*) from keywords
where status not in ('new','stored','planned','drafting','scheduled','shipped','error')
group by 1;
```

**056 — `publish_log.triggered_by` values must all be in the new list.**
Also a superset (adds `webhook`):

```sql
select triggered_by, count(*) from publish_log
where triggered_by not in ('cron','manual','webhook') group by 1;
```

**053 — behaviour change, not a failure risk.** It replaces every
workspace-scoped `"... by agency"` policy with a `"... by access"` policy that
honours `agency_members.workspace_ids`. Existing members have `workspace_ids
= NULL` (all workspaces) after the file, so nobody loses access on apply.
Restricting a member is a later, explicit write to that column.

## 3. Apply

Set the target once:

```bash
export DATABASE_URL='postgresql://postgres:...@db.<project>.supabase.co:5432/postgres'
cd apps/web/supabase/migrations
```

### Fresh database (everything)

```bash
# Every numbered file, in numeric order (names are zero-padded, so a plain sort
# is numeric). `0*.sql` stopped at 099.
for f in $(ls [0-9]*.sql | sort); do
  echo "== $f"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f "$f" || { echo "FAILED at $f"; break; }
done
```

`045_article_images_bucket.sql` needs the real Supabase storage schema
(`storage.buckets.public`, `file_size_limit`, `allowed_mime_types`). It works on
a hosted project and on `supabase start`; it fails on a bare
`supabase/postgres` Docker image, which only ships a stub `storage` schema.
That is the one file that could not be exercised in the 2026-09-05 check.

### Production, from 048 to 078

Only the files whose PR has merged to `main` exist in the checkout. Apply what
is there, in order. One line per file so a failure is attributable:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 048_workspace_business_profile.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 049_onboarding_plan.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 050_keyword_object.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 051_api_keys.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 052_refresh_engine.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 053_workspace_roles.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 054_keyword_research.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 055_linking.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 056_wordpress_plugin.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 057_public_checks.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 058_agency_attribution.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 059_publish_mode_and_retry.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 060_keyword_cpc.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 061_workspace_pause_meta.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 062_workspace_scope_followups.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 063_onboarded_backfill.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 064_output_toggles.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 065_integration_tile_copy.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 066_reports_bucket.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 067_keyword_source_types.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 068_workspace_share_token.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 069_generate_idempotency.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 070_google_needs_reconnect.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 071_billing_past_due.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 072_tenant_authz_hardening.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 073_lifecycle_emails.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 074_one_autonomous_draft_per_keyword.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 075_reports_one_per_period.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 076_onboarding_runs.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 077_workspace_vocabulary_comments.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 078_site_pages_tech_findings.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 079_auto_approve.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 080_oauth_connectors.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 082_system_events.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 084_analysis_attempts.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 085_agencies_to_accounts.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 091_public_tool_usage.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 093_draft_claims.sql   # BEFORE its code is merged; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 094_found_on_site.sql   # BEFORE its code is merged; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 095_site_pages_extract.sql   # BEFORE its code is merged; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 098_fact_check_unchecked.sql   # BEFORE its code is merged; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 101_account_creator.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 102_rows_stay_put.sql   # any time; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 104_onboarding_nothing_planned.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 105_publish_log_found_on_site.sql   # BEFORE its code is merged (merge = deploy); see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 106_run_budgets.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 107_fast_first_look.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 108_first_body_progress.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 097_article_body_server_only.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 099_trial_gate_server_writes.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 100_pre_trial_spend_bounds.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 109_approval_written_by_server.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 111_member_scope_guards.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 112_article_images_private.sql   # any time; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 113_push_record.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 114_blog_keys.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 115_gsc_sync_outcome.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 116_spend_doors.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 117_refresh_engine.sql   # AFTER its code is live; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 110_shopify_installations.sql   # BEFORE its code is deployed
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 118_shopify_billing.sql   # BEFORE its code is deployed (after 110)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 121_gate_visits.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 122_geo_sampling.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 123_first_look_replays.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 124_retention_offers.sql   # BEFORE its code is deployed; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 125_preview_setup_budget.sql   # before enabling FREE_PREVIEW_ENABLED
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 126_preview_limits.sql   # before enabling FREE_PREVIEW_ENABLED
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 127_verified_tool_runs.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 128_free_dashboard_limits.sql   # either side of its deploy; see its section
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f 129_solo_plan.sql   # BEFORE setting STRIPE_PRICE_SOLO and STRIPE_PRICE_SOLO_YEARLY
```

Re-running a file that is already applied is safe from 048 on, with one
exception: 072, two of whose `create policy` statements have no
`drop policy if exists` in front of them (see its note). Re-running it errors
on the existing policy; with `-1` that error is harmless (nothing changes), but
it will stop a loop. 049, 051, 052, 054 and 055 used to be in the same position
and now drop each policy before creating it.

## 4. Post-flight

1. Run the pre-flight query again; every row should be `t`.
2. Every table with a `workspace_id` column has RLS on and at least one policy:

```sql
select c.relname, c.relrowsecurity,
       (select count(*) from pg_policy p where p.polrelid = c.oid) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
  and exists (select 1 from pg_attribute a
              where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
  and (not c.relrowsecurity
       or not exists (select 1 from pg_policy p where p.polrelid = c.oid));
```

Expected: exactly one row, `sent_emails` (073) — it carries a `workspace_id`
with RLS on and no policy **by design**, service-role only, the same shape as
`agent_idempotency_keys` (069). `public_checks`, `growth_plans`,
`admin_impersonations`, `agent_idempotency_keys` (069) and `email_preferences`
(073) are the same shape but have no `workspace_id`, so they do not appear.
Anything else in the result is a table with a real gap. Confirm a row is one of
ours (`grep -l <table> *.sql`) before acting on it: a **shared local stack**
carries tables no file here creates (on 2026-09-06, `webhook_deliveries`, which
no code in the repo references either).

3. Smoke the app: sign in, open a workspace, open Settings, load the planner.

## 5. File → PR map and dependencies

| File | Branch / PR | Depends on | Idempotent | Reversible |
|---|---|---|---|---|
| 048_workspace_business_profile.sql | `sup-onboarding-wizard` #60 (also carried by #67 #72 #70 #79 #82 #84 #75 #77) | 001 | yes | yes |
| 049_onboarding_plan.sql | `sup-onboarding-wizard` #60 (newer variant also on #79 #82; older variant on #67 #72 #70 #75 #77 #84) | 001 | after 053 | mostly (see notes) |
| 050_keyword_object.sql | `sup-keyword-object` #67 (also #84) | 001 | yes | yes |
| 051_api_keys.sql | `sup-agent-surface` #68 | 001, `auth.users` | **no** | yes, loses issued keys |
| 052_refresh_engine.sql | `sup-refresh-engine` #73 | 044 | **no** | yes, loses refresh history |
| 053_workspace_roles.sql | `sup-settings-roles` #75 | **049**, 002, 003, 006, 009, 010, 020, 025, 034, 044 | yes | **no** (policy rewrite) |
| 054_keyword_research.sql | `sup-keyword-research` #72 | 001 | **no** | conditional |
| 055_linking.sql | `sup-linking` #70 | **049**, 044 | **no** | yes |
| 056_wordpress_plugin.sql | `sup-wordpress-plugin` #71 | 001, 003 | yes | conditional |
| 057_public_checks.sql | `sup-public-readiness` #69 | none | yes | yes |
| 058_agency_attribution.sql | `sup-attribution-question` #79 | 001 | yes | yes, loses answers |
| 059_publish_mode_and_retry.sql | `sup-publish-mode-retry` #83 | 001, 003 | yes | yes |
| 060_keyword_cpc.sql | `sup-traffic-value` #80 | 001 (050 optional) | yes | see notes |
| 061_workspace_pause_meta.sql | `sup-pace-cadence` #82 | 001 | yes | yes |
| 076_onboarding_runs.sql | `onboarding/poll-run` (stacks on #146) | 001, **053** | yes | yes, loses run history |
| 077_workspace_vocabulary_comments.sql | `ui/workspace-vocabulary` (stacks on #146) | 001, 052, 053, 061 | yes | yes (old wording) |
| 078_site_pages_tech_findings.sql | `onboarding/site-crawl` (stacks on `onboarding/poll-run`) | **044**, 046 | yes | yes, loses findings only |
| 079_auto_approve.sql | `feat/auto-approve` | 001, 003 | yes | yes, loses hold stamps and approval kinds |
| 080_oauth_connectors.sql | `distribution/hosted-mcp` #158 | 001, **051** | yes | yes, disconnects connectors |
| 085_agencies_to_accounts.sql | `rename/agencies-to-accounts` | 001, 016, 053, 072 | yes (every step guarded) | by renaming back; nothing is dropped |
| 082_system_events.sql | `round5/observability` #172 | 001 | yes | yes, loses the event log and every signup's recorded source (export them first, see 082 below) |
| 084_analysis_attempts.sql | `fix/reanalyse-and-cms-gate` | 001 | yes | yes, but the backfill's re-queue is not undone |
| 091_public_tool_usage.sql | `tools/public-api` | none | yes | yes, `drop function public.reserve_public_tool_spend(text,numeric,numeric); drop table public.public_tool_usage;` (paid public tools then refuse to run) |
| 093_draft_claims.sql | `fix/trial-hold-and-resume` | 001, 049 | yes | yes, drop the eight columns and the two indexes; the code that reads them must go first |
| 097_article_body_server_only.sql | `fix/trial-gate-first-article` | 001, 053; **its code deployed first** | yes | yes, `grant select on table public.articles to anon, authenticated;` (the text is then readable through the API again) |
| 095_site_pages_extract.sql | `fix/writer-site-facts` | **044**; **applied before its code merges** | yes | yes, after its code is reverted: `alter table site_pages drop column if exists extract;` (loses the stored extracts only) |
| 094_found_on_site.sql | `feat/published-elsewhere` | 001 | yes | yes, see its section (the check then fails loudly in the cron body, and the crawl still runs) |
| 098_fact_check_unchecked.sql | `fix/locale-contract` | 015 | yes | only once no row holds `unchecked`: re-add the three-value check |
| 099_trial_gate_server_writes.sql | `fix/trial-gate-first-article` | 083, 086, the `api_keys` table; **its code deployed first** | yes | yes, see its section (the three holes it closes reopen) |
| 100_pre_trial_spend_bounds.sql | `integration/root-causes-2026-09-25` | 076, 085, 053/072, 093; **its code deployed first** | yes | yes, see its section (the four holes it closes reopen) |
| 101_account_creator.sql | `integration/root-causes-2026-09-25` | 085; **applied before its code is deployed** | yes | yes, see its section (an owner can again add any user as a member) |
| 104_onboarding_nothing_planned.sql | `fix/onboarding-no-empty-gate` | 076; **applied before its code is deployed** | yes | only after its code is reverted and no row holds `nothing_planned`: see its section |
| 105_publish_log_found_on_site.sql | `feat/found-live-receipt` | 003, 094; **applied before its code is merged** | yes | only after its code is reverted: see its section |
| 106_run_budgets.sql | `fix/first-look-spend-reserve` | 025, 076; **applied before its code is deployed** | yes | yes, after its code is reverted: see its section |
| 107_fast_first_look.sql | `feat/fast-first-look` | 076, 097, 106; **applied before its code is deployed** | yes | yes, after its code is reverted: see its section (loses the timing tables, any body mid-stream and the record of bodies owed) |
| 108_first_body_progress.sql | `feat/first-look-ui` | 097, **107**; **applied before its code is deployed** | yes | yes, after its code is reverted: see its section (loses only the progress of a body mid-write) |
| 109_approval_written_by_server.sql | `fix/approval-integrity` | 002, 003, 005, 013, 079, 094; **its code deployed first** | yes | yes, see its section (a member can again forge an approval over PostgREST) |
| 111_member_scope_guards.sql | `fix/tighten-site-scope` | 033, 051, 053, 085, 099, 102; **its code deployed first** | yes | yes, see its section (re-apply 102 for the two member guards) |
| 112_article_images_private.sql | `fix/tighten-site-scope` | 045; any time | yes | yes, see its section (the bucket can be listed again) |
| 113_push_record.sql | `fix/approval-around-push` | 052, `auth.users`; **its code deployed first** | yes | yes, see its section (loses who pushed each rewrite; a member can again mark a rewrite pushed over PostgREST) |
| 114_blog_keys.sql | `fix/blog-api-key-scope` | 051, 085, 099; **its code deployed first** | yes | yes, see its section (blog keys are revoked; agent keys are untouched) |
| 115_gsc_sync_outcome.sql | `fix/search-console-truth` | 001, 070; **its code deployed first** | yes | yes, see its section (loses only the recorded sync range) |
| 116_spend_doors.sql | `fix/spend-doors` | 025, 030, 085, 106; **its code deployed first** | yes | yes, see its section (presses are counted per instance again, the Operations page pages through provider_spend, and the kept last sign-ins are lost) |
| 117_refresh_engine.sql | `fix/refresh-engine` | 052; **its code deployed first** | yes | yes, see its section (loses the start times and which candidates a pass retired; the code works without both) |
| 110_shopify_installations.sql | `shopify/app-install` | 001, 085; **applied before its code is deployed** | yes | yes: `drop table shopify_webhook_events, shopify_installations` (loses every store's tokens; each must reopen the app) |
| 118_shopify_billing.sql | `shopify/app-billing` | **110**, 085; **applied before its code is deployed** | yes | yes: drop the trigger and function, then the three installation columns and `accounts.billing_provider` (Shopify-billed accounts would then read as Stripe) |
| 121_gate_visits.sql | `fix/pretrial-gate-rework` | 001, 082, 085; **applied before its code is deployed** | yes | yes: `drop table gate_visits` (nobody is greeted as returning until visits are recorded again) |
| 122_geo_sampling.sql | `fix/geo-tracker-sampling` | 020, 053; **applied before its code is deployed** | yes | yes, see its section (loses every sweep's plan and counts and every stored answer) |
| 123_first_look_replays.sql | `feat/first-look-always-plans` | 001, 076; **applied before its code is deployed** | yes | yes: `drop table first_look_replays` (no run can be replayed until runs are kept again) |
| 124_retention_offers.sql | `feat/cancel-winback` | 001, 085; **applied before its code is deployed** | yes | yes: `drop table retention_offers` (every account can be offered again) |
| 125_preview_setup_budget.sql | `feat/free-preview` | 100, 106 | yes | yes, disable preview first |
| 126_preview_limits.sql | `feat/free-preview` | 082, 109, 116, 125 | yes | disable preview, keep reservations |
| 127_verified_tool_runs.sql | `feat/verified-tool-limits` | 085, 091 | yes | set PUBLIC_TOOLS_DAILY_CAP_CENTS=0 and retain counters |
| 128_free_dashboard_limits.sql | `feat/solo-plan` | 085, 126, 127 | yes | yes, see its section |
| 129_solo_plan.sql | `feat/solo-plan` | 085 | yes | yes, once no account is on Solo |

Bold dependencies cross PRs: **053 and 055 cannot be applied before 049.**
If #75 or #70 merges before #60, the merged tree still contains 049 (both
branches carry it), so numeric order handles it; just do not cherry-pick a
single file.

## 6. Rollback notes

Roll back the whole batch by restoring the backup if you can. Per-file notes
for when you cannot:

- **048** `alter table workspaces drop column business_profile;`
- **049** Schema is reversible (`drop table workspace_output_settings; alter
  table workspaces drop column sitemap_url, drop column blog_root_url, drop
  column example_article_urls, drop column onboarded_at, drop column
  onboarding_skipped_at, drop constraint workspaces_language_is_code; alter
  table calendar_entries drop column keyword_id; drop index
  idx_calendar_entries_workspace_date;`). The **data rewrite of
  `workspaces.language`** (labels → codes) is not reversible; the original
  labels are gone. That is intended — the app reads codes.
- **050** Drop the added columns on `keywords` and `articles`, plus
  `idx_articles_keyword_id`. The `articles.keyword_id` backfill lives in the
  dropped column, so it goes with it.
- **051** `drop table api_keys;` — every issued key is lost; agents holding
  them stop working. `agencies.api_key` is untouched (only its comment
  changed).
- **052** `drop table refresh_executions, refresh_tasks, refresh_candidates;
  alter table workspaces drop constraint workspaces_refresh_days_check, drop
  column refresh_enabled, drop column refresh_days, drop column
  refresh_last_analyzed_at;`
- **053** Not cleanly reversible. It drops the 001/002/003/006/009/020/025/
  034/038/044/049 `"... by agency"` policies and the 010 `"Agency members ..."`
  invite policies and creates `"... by access"` replacements. Rolling back
  means re-creating ~25 policies from the original files by hand while
  leaving the new functions in place (dropping `user_workspace_ids()` while
  a policy still references it fails). Treat 053 as forward-only; if the new
  policies misbehave, fix them forward. Columns (`agency_members.workspace_ids`,
  `invites.workspace_ids`, `workspaces.paused_until`, `agencies.cancels_at`)
  and `cancellation_feedback` drop normally.
- **054** Before restoring the old CHECK: `update keywords set status = 'new'
  where status = 'stored';` then `alter table keywords drop constraint
  keywords_status_check, add constraint keywords_status_check check (status
  in ('new','planned','drafting','scheduled','shipped','error'));` and `drop
  table keyword_research_runs;`
- **055** `drop table link_targets, link_sources;` — the seeded rows came
  from `workspaces.sitemap_url` / `blog_root_url`, which still hold them.
- **056** Restoring the two-value CHECK requires no `webhook` rows in
  `publish_log`. Deleting the `integrations` row `wordpress-plugin` **cascades**
  to every `workspace_integrations` row for it — every site connected through
  the plugin loses its connection. Leave the row.
- **057** `drop table public_checks;`
- **058** Drop the three `agencies.attribution_*` columns; answers are lost.
- **059** `alter table workspace_integrations alter column publish_mode set
  default 'publish';` then drop `publish_log.retry_of`, `publish_log.publish_mode`,
  `publish_log.destination_id`, index `publish_log_article`, and
  `workspace_integrations.publish_mode`.
- **060** Only the comment is 060's: `comment on column keywords.cpc is
  null;`. Do **not** drop `keywords.cpc` unless 050 is being rolled back too;
  050 declares the same column.
- **061** `alter table workspaces drop column paused_meta;`

## 062 — added 2026-09-05

`062_workspace_scope_followups.sql` (integration branch #91, review fix): drops the six
agency-scoped policies on `refresh_candidates`, `refresh_tasks`, `refresh_executions`,
`keyword_research_runs`, `link_sources`, `link_targets` and recreates them "by access" on
`user_workspace_ids()`. No data change. Requires 053 (defines `user_workspace_ids()`) and
052/054/055 (the tables). Requires 053.

## 063 — added 2026-09-05

`063_onboarded_backfill.sql` (PR #94): `onboarded_at = created_at` for workspaces created before the wizard, so existing customers are not redirected to /onboarding after deploy. Idempotent; no schema change.

## 066 — added 2026-09-06

`066_reports_bucket.sql`: creates the private `reports` storage bucket (PDF only) that
`lib/reports/generate.ts` has always uploaded to, with select/insert/update/delete
policies on `storage.objects` keyed on the workspace folder segment via
`user_workspace_ids()`. If the bucket was created by hand as public, this flips it to
private: the app now mails and opens signed URLs, and `reports.url` holds the object
path rather than a public link (old rows are read either way). Requires 053. No data
change. Detect with `exists (select 1 from storage.buckets where id='reports' and not public)`.
## 064, 065, 067, 068, 069, 071 — added 2026-09-06

The six files that reached `main` without a note here. All six are
`if not exists` / `if exists` throughout and safe to re-run.

- **`064_output_toggles.sql`** — `workspace_output_settings` gains
  `infographics`, `video`, `emojis`, `faq_schema` (booleans) and `image_style`
  (text, default `'sketch'`). Read by `lib/content/enrich/index.ts` and written
  by the Article settings tab. Depends on 049. Roll back by dropping the five
  columns; the settings tab falls back to its defaults.
- **`065_integration_tile_copy.sql`** — data only: rewrites
  `integrations.description` for the CMS rows to match
  `apps/web/lib/cms/integration-descriptions.ts`, which is the source of truth
  and is tested against the adapters' payloads. **Change both together.** No
  rollback needed; re-running is the fix.
- **`067_keyword_source_types.sql`** — widens `keywords_source_type_check` to
  `competitor, audience, profile, gsc, manual, playbook, ranked, gap, ideas,
  ads, chat, generate, import` (or null). A superset of the old list, so it
  cannot fail on real data. Note `keywords.source` is a *different* column with
  a *narrower* CHECK (`ranked/gap/ideas/ads` or null): provenance goes in
  `source_type`.
- **`068_workspace_share_token.sql`** — `workspaces.share_token text`, the
  token behind `/share/[token]` and `/api/og/share/[token]`. Null means the
  site has never been shared. Roll back by dropping the column; every issued
  share link dies with it.
- **`069_generate_idempotency.sql`** — `agent_idempotency_keys
  (agency_id, key)` primary key, plus a created_at index. RLS on with **no
  policy**, deliberately: only the service role touches it
  (`lib/agent/idempotency.ts`). Roll back with `drop table
  agent_idempotency_keys;` — in-flight retries of `POST /articles/generate`
  become second drafts, nothing worse.
- **`071_billing_past_due.sql`** — `agencies.payment_failed_at timestamptz`
  and a widened `agencies_plan_status_check` that admits `past_due` and
  `unpaid`. Before restoring the old CHECK, move any row in those two states
  to `active` or `canceled` first, or the constraint will refuse to apply.

## 070 — added 2026-09-06

`070_google_needs_reconnect.sql`: adds `workspace_integrations.needs_reconnect boolean not null default false`
and `workspace_integrations.last_sync_error text`. The nightly analytics sync sets them when Google refuses
the stored refresh token (`invalid_grant` / 401); the OAuth callback clears them on reconnect; the settings
Search Console tab, the dashboard's Search Console blocks and the agent's `sync` block read them. Idempotent
(`add column if not exists`), no data change, depends on 001 only. Pre-flight:
`exists (select 1 from col where t='workspace_integrations' and c='needs_reconnect')`. Roll back with
`alter table workspace_integrations drop column needs_reconnect, drop column last_sync_error;`.

## 072 — added 2026-09-06

`072_tenant_authz_hardening.sql`: least privilege on the agency-scoped tables.
`api_keys` INSERT/UPDATE/DELETE and `invites` SELECT move to owner/admin
(`user_admin_agency_ids()`, from 053); the member-wide `backlink_credits`
INSERT policy is dropped (only the service role settles an exchange);
`workspaces` DELETE becomes admin-only; and a `BEFORE UPDATE` trigger on
`agencies` (`agencies_guard_privileged_columns`) raises `42501` when a
signed-in user (`auth.uid()` not null) changes `plan`, `plan_status`,
`stripe_*`, `current_period_end`, `cancels_at`, `payment_failed_at` or
`api_key`, and when a non-admin changes name/slug/branding/`report_email`.
**Consequence for the app:** every write to those billing columns must go
through `createServiceClient()` — the Stripe webhook already does, and
`app/actions/billing.ts` / `retention.ts` were moved to it in the same
integration branch. Depends on 053 (`user_admin_agency_ids`,
`user_can_access_workspace`) and 071 (`payment_failed_at`). No data change.
**Not safe to re-run**: the `create policy` statements have no `if not exists`,
so a second apply stops on `policy "API keys visible to agency members" …
already exists` (harmless under `-1`, nothing changes). Pre-flight:
`exists (select 1 from pg_trigger where tgname='agencies_guard_privileged_columns')`.
Roll back with `drop trigger agencies_guard_privileged_columns on agencies;
drop function agencies_guard_privileged_columns();` and re-create the 001/053
policies it dropped (`API keys by agency`, `Credits insert scoped to agency`,
`Invites visible to agency members`, `Workspaces deleted by access`).

## 073 — added 2026-09-06

`073_lifecycle_emails.sql`: adds `sent_emails` (a send is claimed here *before* it leaves,
keyed by type + subject + recipient, and the claim is released if the send fails, so a
retried Stripe webhook or a re-run cron cannot mail the same fact twice), `email_preferences`
(keyed by address rather than user id, because the monthly report may go to a shared inbox)
and a partial unique index giving one pending invite per address. Depends on 001 and 010.
Idempotent; the only data change is collapsing pre-existing duplicate pending invites.
Pre-flight: `to_regclass('public.idx_invites_one_pending_per_email') is not null` — the
index, not the table, because `sent_emails` and `email_preferences` already existed on the
local dev stack from an earlier hand-run and would report the file as applied before it was.
Roll back with `drop index idx_invites_one_pending_per_email; drop table sent_emails,
email_preferences;` — every lifecycle email becomes re-sendable and every opt-out is lost.
This file was `072_lifecycle_emails.sql` on its branch until 2026-09-07; it was renumbered
because 072 is the tenant hardening file above.

## 074 — added 2026-09-06

`074_one_autonomous_draft_per_keyword.sql`: partial unique index
`idx_articles_one_autonomous_draft_per_keyword` on `articles (workspace_id, keyword)`
where `status = 'drafting' and generated_autonomously`. The second of two overlapping
`cron/generate` runs fails its insert with `23505`, which `lib/content/generate.ts` maps to
`ConcurrentGenerationError` and the cron skips. Hand-written articles are
`generated_autonomously = false` and never collide. Depends on 001. Idempotent
(`create unique index if not exists`); fails to create only if two in-flight autonomous
drafts already share a keyword — the file's header has the query that finds them. Pre-flight:
`to_regclass('public.idx_articles_one_autonomous_draft_per_keyword') is not null`. Roll back
with `drop index idx_articles_one_autonomous_draft_per_keyword;`.

## 075 — added 2026-09-07

`075_reports_one_per_period.sql`: unique index `idx_reports_one_per_period` on
`reports (workspace_id, period)`. `lib/reports/generate.ts` has always upserted on
`onConflict: "workspace_id,period"`, and without this index PostgREST refuses every
upsert, so `cron/reports` never wrote a row. Depends on 001. Idempotent
(`create unique index if not exists`). Pre-flight:
`to_regclass('public.idx_reports_one_per_period') is not null`. Roll back with
`drop index idx_reports_one_per_period;`.

## 076 — added 2026-09-07

`076_onboarding_runs.sql`: table `onboarding_runs` (one row per onboarding run:
`status`, the progress screen's `phases` and `planned` as jsonb, `article_id`,
`error`, timestamps), partial unique index
`idx_onboarding_runs_one_running_per_workspace` (one `running` row per
workspace) and `idx_onboarding_runs_workspace_started`. RLS on, one `select`
policy for members (`user_workspace_ids()`, so it depends on **053**); every
write is service-role (`/api/onboard/start`, the `/api/onboard/run` worker,
`/api/internal/draft`). Replaces the SSE route `/api/onboard/stream`: the run
no longer lives inside the browser's request, so a reload or a closed tab no
longer stops it. Idempotent (`if not exists` throughout; the policy is
`drop … if exists` then `create`). Post-flight §4 step 2 does not list it: it
has a `workspace_id`, RLS on and a policy, so it does not appear. Pre-flight:
`to_regclass('public.onboarding_runs') is not null`. Roll back with
`drop table onboarding_runs;` (loses run history only; articles, keywords and
calendar entries are untouched).

## 077 — added 2026-09-07

`077_workspace_vocabulary_comments.sql`: four `comment on column` statements and
nothing else. `workspaces.auto_generate_weekly_limit`, `workspaces.paused_meta`,
`workspaces.refresh_days` and `invites.workspace_ids` each described the
*entity* as a "site", which POSITIONING.md settled as "workspace" on 2026-08-30.
The rest of the schema was already right: every scoped table carries
`workspace_id`, every account-scoped one `agency_id`, and `site_pages` is
correctly named because its rows are pages of the customer's real website.

No DDL, no rename, no data touched — only catalogue rows, so it takes no lock
worth naming and cannot fail on existing data. Depends on 001 (workspaces,
invites), 052 (`refresh_days`), 053 (`invites.workspace_ids`) and 061
(`paused_meta`); if any of those columns is missing, `comment on` errors and the
transaction rolls back, which is the intended signal. Idempotent (`comment on`
replaces). Pre-flight: `col_description` on `workspaces.paused_meta` contains
`Pause this workspace`. Roll back by re-applying the previous wording, which is
in this file's git history — there is nothing else to undo.

Numbering: 076 (`onboarding_runs`) and 077 came from two tracks on the same
day. Neither depends on the other; apply in numeric order as usual.

## 078 — added 2026-09-07

`078_site_pages_tech_findings.sql`: three columns on `site_pages`
(`tech_findings jsonb`, `tech_issue_count integer`, `tech_checked_at timestamptz`)
plus their comments and one partial index
`idx_site_pages_tech_issues (workspace_id, tech_issue_count desc) where tech_issue_count > 0`.

Onboarding now crawls the pages a customer already published and records what
is mechanically wrong with each one — status codes, tag lengths, H1 counts,
canonicals, robots directives, alt text, duplicates across the site. Free: a
plain GET and regular expressions, no model and no DataForSEO. Before this the
only thing that ever fetched those pages was `cron/site-pages`, gated on
`first_analysed_at` and one workspace a night, so on day one `site_pages` was
empty.

`tech_findings` NULL means nobody has checked the page; `[]` means checked and
clean. Keep the two distinguishable — collapsing them makes an unchecked site
render as a perfect one, which is the exact shape of CLAUDE.md rule 5.

No RLS change: 044's `"Site pages by agency"` policy is `for all` over the whole
row, so the new columns are covered. Depends on **044** (the table) and 046
(`page_type`, which the thin-content check reads). Idempotent
(`add column if not exists`, `create index if not exists`, `comment on`
replaces). Post-flight §4 step 2 does not list it: it adds no table. Pre-flight:
a `site_pages.tech_findings` column exists. Roll back with
`alter table site_pages drop column tech_findings, drop column tech_issue_count, drop column tech_checked_at;`
— the next crawl recomputes everything, so nothing is lost but the last run's
findings.

## 079 — added 2026-09-07

`079_auto_approve.sql`: six columns on `workspaces` (`auto_approve`,
`auto_approve_hold_hours`, `auto_approve_min_seo`, `auto_approve_min_aeo`,
`auto_approve_set_by`, `auto_approve_set_at`), five on `articles`
(`approval_kind`, `held_by`, `held_at`, `auto_approve_after`,
`auto_approve_hold_reason`), three check constraints, and one partial index
`idx_articles_auto_approve_due`.

A workspace may publish drafts without a click: after the hold window the
publish cron runs the checks the Approve button runs (plan, fact check, audit,
score floor) and moves the draft to the cadence queue with `approved_by` set to
whoever turned the rule on (`lib/publishing/auto-approve.ts`). The gate in
`lib/publishing/core.ts` is unchanged. Every existing workspace stays on manual
review (`auto_approve default false`); only signup sets it true for the
workspace it creates.

No RLS change: both tables' policies are `for all` over the row. Depends on 001
and 003. Idempotent throughout (`if not exists`, `drop constraint if exists` +
`add`, `comment on`). Post-flight §4 step 2 does not list it: no new table.
Pre-flight: `workspaces.auto_approve` exists. Roll back with
`alter table workspaces drop column auto_approve, drop column auto_approve_hold_hours, drop column auto_approve_min_seo, drop column auto_approve_min_aeo, drop column auto_approve_set_by, drop column auto_approve_set_at; alter table articles drop column approval_kind, drop column held_by, drop column held_at, drop column auto_approve_after, drop column auto_approve_hold_reason;`
— approvals already made stay approved (the status and `approved_by` columns
predate this file); only the record of *how* they were approved is lost.

## 080 — added 2026-09-07

`080_oauth_connectors.sql`: two tables, `oauth_clients` (dynamically registered
MCP clients: id, name, redirect_uris) and `oauth_codes` (one-shot authorization
codes with their PKCE challenge, scopes, agency and user), plus one nullable
column `api_keys.oauth_client_id`. The token an approved connector receives is
an `api_keys` row, so nothing else about authentication changes; this file only
records who minted a key and holds the ten-minute codes in flight.

RLS is enabled on both tables with **no policies**: the registration and token
endpoints run on the service role, and no user-facing query touches them.
Depends on 001 (`agencies`, `auth.users`) and **051** (`api_keys`); if 051 is
missing the `alter table api_keys` fails and the transaction rolls back.
Idempotent (`if not exists` throughout). Post-flight §4 step 2: both new tables
must show `rowsecurity = t`. Pre-flight: `to_regclass('public.oauth_codes')`.
Roll back with
`alter table api_keys drop column if exists oauth_client_id; drop table if exists oauth_codes; drop table if exists oauth_clients;`
— keys already issued to connectors keep working (they are ordinary rows); only
the record of which app holds them is lost, and no new connector can be
approved until the file is re-applied.

Numbering: 079 (`auto_approve`) landed on `main` while this file was in review
as 079; renamed to 080 before merge. Neither depends on the other.

## 082 — added 2026-09-07

`082_system_events.sql`: one new table, `system_events` (level, source,
message, nullable `agency_id`/`workspace_id`, `context jsonb`), four indexes,
no columns added anywhere else. It is the operational log written by
`lib/observability/record.ts` and read by `/admin/events` and the daily
operator digest.

RLS is enabled with **no policies**, the posture 069 and 080 use: every write
is the service role and the only reader is the operator page, which already
reads through the service client. A customer-facing `select` policy was
considered and left out — the rows carry raw provider error text, and the rule
to add when an account-level feed exists is
`agency_id in (select user_admin_agency_ids())` (owner/admin, per 072).

Depends only on **001** (`agencies`, `workspaces`); both foreign keys are
`on delete set null`, so deleting a workspace neither deletes nor blocks on the
record that it once failed. Idempotent (`if not exists` throughout, plus
`drop policy if exists`). Post-flight §4 step 2: the new table must show
`rowsecurity = t` and zero policies. Pre-flight:
`to_regclass('public.system_events')`.

Two check constraints are load-bearing and the recorder enforces the same
rules before it inserts: `level in ('info','warn','error')` and
`char_length(source) between 1 and 120`.

Numbering: this file is 082 and **081 does not exist**. It was written while
081 looked taken by a parallel track; that track did not ship a migration, and
renumbering after the branch was pushed would have been the riskier move —
another session picking 082 in the meantime is a collision, a gap is only a
gap. Nothing orders on the missing number and nothing waits for it.

**One kind of row is a record, not a log line: where each account came from.**
The signup action writes one `level = 'info'`, `source = 'signup'` row per new
account, `context->>'stage' = 'created'`, with the page, referring site and
campaign in `context` (`src`, `ref`, `utm`; `lib/auth/signup-source.ts`). It is
the only place that is stored, and grading a channel needs all of them, old
ones included. Everything else here is operational and safe to prune or lose.
There is no retention job yet; at eleven daily crons writing one row each plus
failures, expect a few thousand rows a year. When it needs one, keep the signup
rows:

```sql
delete from system_events
where created_at < now() - interval '90 days'
  and not (source = 'signup' and level = 'info' and context->>'stage' = 'created');
```

Roll back with `drop table if exists system_events;` — the code keeps working,
but the signup sources go with it, so export them first:

```sql
\copy (select created_at, account_id, context from system_events where source = 'signup' and level = 'info' and context->>'stage' = 'created') to 'signup-sources.csv' csv header
```

After the drop, `recordEvent` treats a missing table as a failed insert, logs one line and
returns false, and `/admin/events` says the log is unavailable rather than
showing an empty table.

## 091 — public tool usage

`public_tool_usage` and `reserve_public_tool_spend(text, numeric, numeric)`,
for the paid public tools behind `POST /api/public/tools/<slug>`
(`lib/public-tools/spend.ts`). No dependencies; idempotent (`if not exists`,
`create or replace`). Post-flight §4 step 2 does not list it (no
`workspace_id`), but it is the same shape: RLS on, zero policies, service role
only.

**Until this is applied, every paid public tool answers `daily_cap`** — the
spend guard fails closed when the RPC errors. The six fetch-only tools do not
use it and work either way.

Smoke after applying (service role, then clean up):

```sql
select public.reserve_public_tool_spend('smoke-test', 0, 0);  -- t
select * from public.public_tool_usage where tool = 'smoke-test';
delete from public.public_tool_usage where tool = 'smoke-test';
```

## 093 — draft claims

Five nullable columns on `calendar_entries` (`draft_claimed_at`,
`draft_claimed_by`, `draft_failed_at`, `draft_failure`, `draft_owed_at`),
three on `workspaces` (`trial_resume_key`, `trial_resume_claimed_at`,
`trial_resumed_at`) and two partial indexes. Depends on 001 and 049
(`calendar_entries.keyword_id`); idempotent throughout (`if not exists`),
verified by applying it twice to the local stack.

**Apply before the code merges. This is a hard precondition, not a
nicety.** `main` auto-deploys on merge and migrations are applied by hand, so
the order is on whoever merges. If the code runs without these columns:

- **cron/generate drafts nothing for anybody, paying accounts included.** For
  every auto-generate site it counts the drafts in flight
  (`claimsInFlight`, lib/plan/draft-claim.ts) before its quota or due-entry
  reads, that count errors on the missing column and throws (an unknown is
  never a zero), and the per-site catch reports `error` for every site. Its
  first step, the unfinished-resume sweep, reports that it could not read
  them.
- **The calendar shows no planned entries at all**: lib/queries/calendar.ts
  selects `draft_failure`, the planned-entries read errors, and that read's
  error is not checked, so the calendar renders the written articles only.
- **Every checkout's Stripe webhook answers 500**: it writes
  `workspaces.trial_resume_key` inside the request and throws when it cannot,
  so Stripe retries the event (plan, status and pace are written before that
  point and are not lost) until the column exists.
- The trial resume claims nothing, and the draft route skips every resumed
  entry as not claimed.

Smoke after applying (read only):

```sql
select count(*) from calendar_entries where draft_claimed_at is not null;  -- 0 on day one
select count(*) from calendar_entries where draft_owed_at is not null;     -- 0 on day one
select count(*) from workspaces where trial_resume_key is not null;        -- 0 on day one
```

## 097 — article text server-only

Revokes table-level `SELECT` on `articles` from `anon` and `authenticated` and
grants back every column except the six that carry or quote the text:
`content`, `meta_description`, `fact_checks`, `link_checks`, `seo_checks`,
`aeo_checks`. `INSERT`/`UPDATE` and the service role are unchanged.
Idempotent (revoke, then grant whatever non-body columns exist now). Depends
on 001 and 053.

**Apply AFTER the code that ships with it is live on production, never
before.** The order is the reverse of 093. Code from before this migration
reads articles with `select("*")` through the signed-in person's client; with
097 applied that is `permission denied for table articles`, and the dashboard,
the editor, approve and publish error for every account. The new code reads
the text on the service role (`lib/articles/body-read.ts`) and works with or
without 097, so: merge, confirm the Vercel deploy of that commit is live (a
merge on a day the deploy cap is hit ships nothing), then apply.

Until it is applied, an account before its trial can still read its draft
straight from `/rest/v1/articles?select=content`: the app withholds the text,
the database does not.

Post-flight (expect `f`, `t`, `t`):

```sql
select has_column_privilege('authenticated', 'public.articles', 'content', 'SELECT'),
       has_column_privilege('authenticated', 'public.articles', 'title', 'SELECT'),
       has_column_privilege('service_role', 'public.articles', 'content', 'SELECT');
```

**A column added to `articles` later is not readable by a client token until
it is granted.** The migration that adds it must say
`grant select (<column>) on public.articles to anon, authenticated;` - unless
the column holds the article's text, in which case add it to the list in 097's
comment and to `ARTICLE_BODY_COLUMNS` instead. A missing grant fails loudly
(`permission denied`), never by leaking.

## 099 — trial gate server writes

Three writes and one read a signed-in person could make over PostgREST, each of
which undid the trial gate (`lib/billing/trial.ts`):

- `accounts.free_drafts_used` joins the columns `accounts_guard_privileged_columns`
  refuses to a signed-in user (the function from 086, one line added). It is
  the floor under the count the trial hold and the spend gate read; set to 0
  with the first article set to `error`, it read as "nothing written" and
  bought another paid draft.
- `api_keys`: `INSERT` and `UPDATE` revoked from `anon` and `authenticated`,
  `UPDATE (revoked_at)` granted back to `authenticated` (what Settings'
  Revoke writes). Keys are created by the server only (`createApiKey`, the
  OAuth code exchange). A client could insert a key it chose (the hash is a
  plain sha256) and name any user as `created_by`.
- `articles.research #- '{enrichment,faqSchema}'` on the rows that carry it:
  the stored FAQPage schema held the FAQ answers word for word, and `research`
  is readable by a client token. The writer no longer stores it; the
  publisher builds it from the text.

**Apply AFTER its code is live**, like 097. Code from before it writes
`free_drafts_used` and inserts API keys through the person's own client; with
099 applied, the counter write is refused (the live article count still
floors the allowance) and creating a key in Settings fails. The new code
writes both with the service role and works with or without 099.

Post-flight (expect `f`, `t`, `f`, `t`, `0`):

```sql
select has_table_privilege('authenticated', 'public.api_keys', 'INSERT'),
       has_column_privilege('authenticated', 'public.api_keys', 'revoked_at', 'UPDATE'),
       has_column_privilege('authenticated', 'public.api_keys', 'key_hash', 'UPDATE'),
       pg_get_functiondef('public.accounts_guard_privileged_columns'::regproc) like '%free_drafts_used%',
       (select count(*) from articles where research -> 'enrichment' ? 'faqSchema');
```

Rollback: re-run 086's `create or replace function` (drops the one line),
`grant insert, update on table public.api_keys to authenticated;`. The
stripped schemas are not restored; nothing read them.

## 100 — pre-trial spend bounds

The app now counts what an account before its trial ATTEMPTS: the one
pre-trial draft is claimed on `accounts.free_drafts_used` before anything is
bought, and setup runs are counted from `onboarding_runs`
(`lib/billing/trial-hold.ts`). This closes the four client-token writes that
could reset or multiply those counts:

- `onboarding_runs.workspace_id` becomes nullable and its foreign key
  `on delete set null` (was `cascade`), plus an index on `account_id`. A run
  outlives its site, so deleting a site and adding it again no longer hands
  back the account's setup runs.
- `workspaces`: `INSERT` revoked from `anon` and `authenticated`. Sites are
  inserted by the server (`lib/workspaces/insert.ts`, from createWorkspace and
  the Search Console import; signup already did). A client could insert any
  number of rows past the one-site allowance.
- `workspaces`: table `UPDATE` revoked from `anon` and `authenticated`, and
  granted back on every column except `id`, `account_id`, `ai_provider`,
  `ai_model`, `trial_resume_key` / `trial_resume_claimed_at` /
  `trial_resumed_at`, and the nightly first look's queue columns
  `first_analysed_at` / `analysis_attempts` / `last_analysis_attempt_at` /
  `created_at`. No code writes those through a person's client (the Search
  Console import runs its setup through the onboarding worker since this
  change). A model name that does not exist made every draft fail after its
  research was bought; clearing the queue columns re-bought a ~$0.20 first
  look, and backdating `created_at` pinned a row at the head of the queue.
- `account_members`: trigger `account_members_guard_own_row` refuses a
  signed-in user deleting their own membership or changing its `user_id` or
  `account_id`. With it gone, `ensureAccount` made them a fresh never-trialed
  account on the next page load. The server and cascades (no `auth.uid()`)
  pass.

**Apply AFTER its code is live**, like 097 and 099. Code from before it
inserts workspaces through the person's own client; with 100 applied, "Add
workspace" and the Search Console import fail for every account. The new code
writes the row with the service role and works with or without 100. Merge,
confirm the Vercel deploy of that commit is live, then apply.

Until it is applied, the holes stay open, and the app's counts still bound
most of them: a draft attempt is claimed either way, and setup runs are
counted either way (but a deleted site takes its runs with it).

**A column added to `workspaces` later is not writable by a client token
until it is granted.** Its migration must say
`grant update (<column>) on public.workspaces to authenticated;` unless only
the server writes it. A missing grant fails loudly (`permission denied`).

Post-flight (expect `t`, `t`, `f`, `f`, `f`, `t`, `t`):

```sql
select (select is_nullable from information_schema.columns
         where table_schema = 'public' and table_name = 'onboarding_runs' and column_name = 'workspace_id') = 'YES',
       (select confdeltype from pg_constraint where conname = 'onboarding_runs_workspace_id_fkey') = 'n',
       has_table_privilege('authenticated', 'public.workspaces', 'INSERT'),
       has_column_privilege('authenticated', 'public.workspaces', 'ai_model', 'UPDATE'),
       has_column_privilege('authenticated', 'public.workspaces', 'first_analysed_at', 'UPDATE'),
       has_column_privilege('authenticated', 'public.workspaces', 'name', 'UPDATE'),
       exists (select 1 from pg_trigger where tgname = 'account_members_guard_own_row');
```

Verified 2026-09-25 on an isolated copy of the local schema, as
`authenticated` with an owner's JWT claims: before, `insert into workspaces`,
`update workspaces set ai_model = ...` and `delete from account_members` of
the caller's own row all succeeded; after, the first two are `permission
denied` and the third is refused by the trigger, while `update workspaces set
name = ...`, deleting another member and deleting a site all still work, and
the deleted site's run is kept with `workspace_id` null. Applied twice: the
second run is a no-op.

Rollback:
`drop trigger account_members_guard_own_row on public.account_members; drop function public.account_members_guard_own_row();`
`grant insert, update on table public.workspaces to authenticated;`
and, only once no run has a null `workspace_id`
(`delete from onboarding_runs where workspace_id is null;` loses the count),
`alter table public.onboarding_runs alter column workspace_id set not null;`
with the foreign key recreated `on delete cascade`.

## 101 — account creator

Whether an account is ours - unmetered in the crons, open at the trial gate,
no "Powered by" line on what it publishes - was "is any member an
operator?", and membership is the account owner's to give. An owner could
POST any user id into `account_members` over PostgREST, and an operator who
accepted an invitation to help a customer made that customer's account
"ours". Now:

- `accounts.created_by` (uuid, `auth.users` on delete set null): the user of
  the account's FIRST membership, set by the trigger
  `account_members_set_account_creator` (every path that makes an account -
  signup, ensureAccount, the e2e fixtures - writes its owner's membership
  right after the row), backfilled from each account's oldest membership, and
  guarded by `accounts_guard_created_by` against any signed-in user.
  `apps/web/lib/billing/operator-account.ts` asks only about the creator.
- `account_members`: `INSERT` revoked from `anon` and `authenticated` (every
  membership is written with the service role: signup, invite acceptance,
  ensureAccount), and table `UPDATE` revoked and granted back on `role` and
  `workspace_ids` only (what the Team page writes). `DELETE` stays with the
  policy and 100's trigger.

**Apply BEFORE its code is deployed** - the opposite of 097/099/100. The code
that ships with it reads `accounts.created_by`; without the column the
operator question fails (said in the log, never cached) and our own accounts
are metered like customers' until it is applied. The code from before it
never reads the column and only inserts memberships with the service role,
so applying it first changes nothing for the running app. Independent of
097-100 in either order.

Pre-flight - the accounts the backfill will call ours. Run it before
applying, with the operator addresses from `ADMIN_EMAILS` pasted in by hand
(never commit them): every account you expect to be ours should be listed,
and nothing else.

```sql
select a.id, a.name, u.email
  from public.accounts a
  join lateral (select m.user_id from public.account_members m
                 where m.account_id = a.id
                 order by m.created_at asc nulls last, m.id limit 1) first on true
  join auth.users u on u.id = first.user_id
 where lower(u.email) = any (array['<operator address>']);
```

Post-flight (expect `t`, `f`, `t`, `f`, `t`, `t`, `0`):

```sql
select exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'accounts' and column_name = 'created_by'),
       has_table_privilege('authenticated', 'public.account_members', 'INSERT'),
       has_column_privilege('authenticated', 'public.account_members', 'role', 'UPDATE'),
       has_column_privilege('authenticated', 'public.account_members', 'created_at', 'UPDATE'),
       exists (select 1 from pg_trigger where tgname = 'account_members_set_account_creator'),
       exists (select 1 from pg_trigger where tgname = 'accounts_guard_created_by'),
       (select count(*) from public.accounts a
         where a.created_by is null
           and exists (select 1 from public.account_members m where m.account_id = a.id));
```

Then deploy, and after the deploy is live re-run the pre-flight list: the
same accounts, now read through `created_by`
(`join auth.users u on u.id = a.created_by`).

Verified 2026-09-25 on an isolated schema-only copy of the local stack
(created and dropped for the check; the shared stack was not touched), as
`authenticated` with an owner's JWT claims: before, inserting a stranger as
a member and backdating a membership both succeeded; after, both are
`permission denied`, rewriting `accounts.created_by` is refused by the
trigger, and changing a teammate's role and renaming the account still
work. The backfill named each account's oldest member; a new account's
first membership written as `service_role` set `created_by`, and a second
(an accepted invitation) did not change it. Applied twice: the second run is
a no-op. With 100 applied after it, clearing `first_analysed_at` /
`analysis_attempts` / `last_analysis_attempt_at` and backdating a site's
`created_at` are `permission denied`, and renaming the site still works.

Rollback (then the operator question falls back to nothing: the code that
reads `created_by` must be reverted before the column is dropped):
`drop trigger account_members_set_account_creator on public.account_members; drop function public.account_members_set_account_creator();`
`drop trigger accounts_guard_created_by on public.accounts; drop function public.accounts_guard_created_by();`
`grant insert, update on table public.account_members to authenticated;`
and, once no deployed code reads it, `alter table public.accounts drop column created_by;`

## 102 — rows stay put

Two triggers, each refusing a signed-in user (`auth.uid()` set) something the
app never does with a person's client:

- `rows_stay_put`, `before update` on every public table with a
  `workspace_id` or `account_id` column (attached by a loop, 39 tables on
  the local schema): changing either column. Somebody who owned an account
  before its trial and was also an editor of one site of a paying account
  could PATCH the pre-trial article's `workspace_id` into the paying site and
  read the text there; the same move took calendar entries, keywords and
  research between accounts.
- `account_members_guard_roles`, `before update or delete` on
  `account_members`: a member changing their own `role` or `workspace_ids`,
  and a non-owner changing, removing or appointing an owner. The database now
  says what `canEditMember` (`lib/team/access.ts`) says, so an admin cannot
  take the account over, widen their own sites, or delete the owner (which,
  through `ensureAccount`, handed the owner a fresh account with its own
  pre-trial article). An account always keeps an owner.

Both pass the service role and changes the database makes itself (a foreign
key's `set null` / `cascade`, `pg_trigger_depth() > 1`), so deleting a site
or an account still works.

**Apply any time, before or after the deploy.** No code, old or new, moves a
row between sites or accounts through a person's client, or edits
memberships past what the Team page allows; the code that ships with it
(`ensureAccount` carrying a person's pre-trial count into an account made
for them again) does not depend on it. Independent of 097-101: it replaces no
function of theirs.

**A table added later with `workspace_id` or `account_id` is not covered
until its migration attaches the trigger:**
`create trigger rows_stay_put before update on public.<table> for each row execute function public.rows_stay_put();`

Test: `supabase/tests/102_rows_stay_put.rls.sql` (self-contained, rolls
back; run it on an isolated copy). Green 2026-09-25 on an isolated database
built from 001-102: the article and calendar moves, the admin's four
takeover writes and an owner's self-demotion are 42501; renaming an article,
an owner managing a member, and deleting a site (its run kept with
`workspace_id` null) still work. With the two triggers dropped, the first
case fails. Applied twice: the second run is a no-op.

Post-flight (expect `t`, `t`, `0`):

```sql
select exists (select 1 from pg_trigger where tgname = 'account_members_guard_roles'),
       exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                where t.tgname = 'rows_stay_put' and c.relname = 'articles'),
       (select count(distinct c.table_name) from information_schema.columns c
          join information_schema.tables tb using (table_schema, table_name)
         where c.table_schema = 'public' and tb.table_type = 'BASE TABLE'
           and c.column_name in ('workspace_id', 'account_id')
           and not exists (select 1 from pg_trigger t
                            where t.tgname = 'rows_stay_put'
                              and t.tgrelid = format('public.%I', c.table_name)::regclass));
```

Rollback:
`drop trigger account_members_guard_roles on public.account_members; drop function public.account_members_guard_roles();`
and, per table, `drop trigger rows_stay_put on public.<table>;` then
`drop function public.rows_stay_put();` (or `drop function public.rows_stay_put() cascade;`, which drops every attachment).

## 095 — site pages extract

`095_site_pages_extract.sql`: one nullable `jsonb` column, `site_pages.extract`,
and new comments on the column and the table. It keeps what a business page
says about the business (its role - home, offering, work, about, contact,
pricing - its name, an index page's headings and named links, an about page's
opening text, and the founding, team and location statements the page makes),
read off the HTML the crawls already fetch (`lib/audit/site-extract.ts`). The
writer's site facts are built from it (`lib/content/site-facts.ts`), and a row
with an extract counts as a page the site has for the internal-link check
(`lib/linking/targets.ts`).

No RLS change: 053's `"Site pages by access"` policy is `for all` over the
whole row. Depends on **044** (the table). Idempotent
(`add column if not exists`, `comment on` replaces). Post-flight §4 step 2 does
not list it: it adds no table. Pre-flight: a `site_pages.extract` column
exists.

**Apply BEFORE the code that ships with it is merged.** The column is additive
and code from before it never names it, so applying first changes nothing. The
reverse breaks things the moment the deploy is live: the sitemap crawl's upsert
names `extract`, so every `site_pages` write fails (the onboarding pages phase
and the nightly `/api/cron/site-pages`); the writer's site-facts read errors,
and the writer is told the business's pages could not be read; and the
internal-link check's query errors, which it does not surface, so links to
crawled pages are stripped from drafts. So: apply, run the post-flight below,
then merge.

Existing rows stay NULL until a crawl reads the page again. The nightly
site-pages cron refills sitemap sites, one stale workspace per run; a site with
no sitemap is only reached by the first-look link crawl, which runs once per
workspace, so an existing workspace of that kind has no extract until it is
analysed again.

Post-flight (expect `jsonb`, then a count that is `0` right after applying and
grows as crawls run):

```sql
select data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'site_pages' and column_name = 'extract';
select count(*) from site_pages where extract is not null;
```

Roll back only after the code is reverted:
`alter table site_pages drop column if exists extract;` — the writer then
knows only the profile again, which is how it was before.

## 094 — found on site

`094_found_on_site.sql`, for the nightly check that notices a draft published
on the customer's own site without going through AltoRank
(`lib/found-on-site/`, run from `cron/site-pages`). A real signup (2026-09-22)
published a draft on a site with no CMS connected and nothing recorded it.

- `articles`: `found_on_site_at`, `found_on_site_evidence` (jsonb),
  `found_on_site_prior` (jsonb), `found_on_site_rejected` (`text[] not null
  default '{}'`, a fast default, no rewrite). A find sets `status = 'live'`
  and `published_url` on the existing publish record; these columns say it
  was found rather than published by us, and hold what "Not my article"
  restores. `grant select` on the four to `anon, authenticated`: none is the
  article's text, and the calendar and "Not my article" read them through the
  person's own client. That keeps them readable whichever of 094 and **097**
  (article text server-only, `fix/trial-gate-first-article`) is applied
  first; 097 grants back only the columns that exist when it runs. Both
  orders were checked on the local stack inside rolled-back transactions.
- `workspaces.found_on_site_checked_at`: the check's turn order.
- `workspaces.found_on_site_unreadable`: why the check cannot see the site's
  new pages (`robots-unanswered`, `robots-disallowed`, `no-sitemap`,
  `empty-sitemap`, `javascript`; a check constraint holds the list), shown in
  the editor's Publish panel. Null = it can.
- `found_on_site_checks`: one row per page read, `(workspace_id, url)` primary
  key, with the page's main-content `words` (under 60 = a JavaScript shell).
  RLS on with **no policies**, the posture of 080 and 082: only the cron
  (service role) reads or writes it. Post-flight §4 step 2 lists it with zero
  policies; that is expected.

Depends only on **001**. Idempotent (`if not exists` throughout, and a
repeated `grant` is a no-op; applied twice in a row on the local stack,
2026-09-25). Nothing in the file backfills: no
article is marked found until the cron runs.

**Apply before the merge deploys.** `cron/site-pages` runs the check first; on
a database without these columns the check's first query fails, the body says
so (`found_on_site_error`, and a `job: "found-on-site"` result with status
`error`, which `system_events` records as a warning), and the crawl still runs.
The editor and the Articles list read the columns with `select *`, so they
degrade to "no find" rather than failing. These name the columns and fail
without them, which is why the order matters:

- the calendar (`lib/queries/planner-state.ts`) throws, so `/content` errors;
- the blog API (`/api/blog/v1/articles`, `altorank-next-blog`) answers 500;
- the free allowance's first-draft gate cannot read the drafts, and fails
  closed: cron/generate writes nothing on the free allowance and says why;
- the admin Users page shows no article counts.

Roll back with
`drop table if exists found_on_site_checks; alter table workspaces drop column if exists found_on_site_checked_at, drop column if exists found_on_site_unreadable; alter table articles drop column if exists found_on_site_at, drop column if exists found_on_site_evidence, drop column if exists found_on_site_prior, drop column if exists found_on_site_rejected;`
— run it only after putting any found article back first
(`update articles set status = found_on_site_prior->>'status', published_url = found_on_site_prior->>'published_url', published_at = (found_on_site_prior->>'published_at')::timestamptz where found_on_site_at is not null;`),
or those articles stay `live` at a URL nobody can then take back.

## 098 — fact-check `unchecked` verdict

Widens `articles_fact_check_verdict_check` to allow `'unchecked'`, the verdict
the fact checker returns for an article in a language the locale contract
(`lib/i18n/locale.ts`) does not describe. No dependencies beyond 015;
idempotent (`drop constraint if exists`, then add). Every existing row stays
valid.

**Apply before the code that writes it ships.** Until then, generating a draft
for a site whose language is not English, Italian, Spanish, French, German or
Turkish fails at the article save (the constraint refuses `unchecked`), where
before it saved a verdict read with English rules.

Smoke after applying:

```sql
select pg_get_constraintdef(oid) from pg_constraint
 where conname = 'articles_fact_check_verdict_check';  -- lists 'unchecked'
```

## 104 — a first look that planned nothing

Adds `nothing_planned` to `onboarding_runs_status_check` and a nullable
`empty_pool jsonb` column: which stage of the first look emptied the pool
(research, qualification, planning) and the verdict tally behind it. On
2026-09-28 both real signups' first looks planned nothing without anything
failing; the row said `partial`, so they got the setup-failed email and a
card ask over an empty calendar.

**Apply BEFORE its code is deployed.** The new code selects `empty_pool` on
every run read (`RUN_COLUMNS`: `/api/onboard/state`, the wizard page, the
dashboard banner) and writes `nothing_planned`; on a database without the
file those reads fail and a finished run cannot be closed. Old code never
reads the column and never writes the new status, so applying early is
harmless. Re-running is a no-op (drop-and-add of the same constraint,
`add column if not exists`).

Post-flight (expect `t`, `t`):

```sql
select exists (select 1 from information_schema.columns
                where table_name = 'onboarding_runs' and column_name = 'empty_pool'),
       exists (select 1 from pg_constraint
                where conname = 'onboarding_runs_status_check'
                  and pg_get_constraintdef(oid) like '%nothing_planned%');
```

Rollback, only after the code is reverted:
`update onboarding_runs set status = 'partial' where status = 'nothing_planned';`
then re-add the four-value check and `alter table onboarding_runs drop column empty_pool;`.

Test: `lib/onboarding/__tests__/run-store.db.test.ts` (db tier). Green
2026-09-29 on the local stack with 104 applied twice.

## 105 — a find on the customer's site is a publish_log row, once

`105_publish_log_found_on_site.sql`, for the found-live receipt
(`lib/publishing/on-article-live.ts`, called by the nightly found-on-site
check the moment it marks an article live). 094 wrote no publish_log row for
a find; now one is written, and it is the claim that makes the receipt (the
owner's email, the keyword in rank tracking, the operators' note) happen once.

- `publish_log.source text not null default 'push'`, checked to `push` or
  `found_on_site`. A constant default, so no table rewrite; every existing row
  reads `push`, which is what it is.
- `publish_log.url text`: the page a `found_on_site` row was found on; a check
  requires it on those rows.
- `publish_log_found_on_site_once`: unique `(article_id, url) where source =
  'found_on_site'`. A second receipt for the same article and page fails with
  23505 and sends nothing.

**Apply BEFORE MERGING its code: a merge to `main` is the deploy.** The new
code filters publish_log on `source = 'push'` in cron/publish's "already
published today", the Retry button's last attempt (Articles list, editor,
agent API) and the check's own "did we push it before"; on a database without
the column those queries fail. cron/publish fails closed on that (it skips
every cadence with "publish log unreadable" rather than reading "never
published", which on an hourly cron would publish once an hour), so the cost
of merging first is no scheduled publishing, the Retry button hidden and no
finds recorded (the check's "did we push it before" read fails) until 105 is
in. Old code never names
either column, so applying early is harmless. Re-running is a no-op
(`add column if not exists`, drop-and-add of the same checks, `create unique
index if not exists`). Depends on 003 and 094.

No backfill. Articles already found (`found_on_site_at is not null`) are
never candidates again, so they never get a row or an email.

Post-flight (expect `t`, `t`, `t`):

```sql
select exists (select 1 from information_schema.columns where table_name = 'publish_log' and column_name = 'source'),
       exists (select 1 from information_schema.columns where table_name = 'publish_log' and column_name = 'url'),
       to_regclass('public.publish_log_found_on_site_once') is not null;
```

Rollback, only after the code is reverted:
`drop index if exists publish_log_found_on_site_once; delete from publish_log where source = 'found_on_site'; alter table publish_log drop constraint if exists publish_log_found_url_check, drop constraint if exists publish_log_source_check, drop column if exists url, drop column if exists source;`
(the delete matters: without it, old cron/publish code reads a find as
today's publish and skips the scheduled post).

Test: `lib/publishing/__tests__/on-article-live.db.test.ts` (db tier). Green
2026-10-02 on the local stack with 105 applied twice.

## 106 — run budgets

Adds `run_budgets` (one row per onboarding run: the ceiling, the reserves
for the draft and an outline swap, what is committed, the per-stage split),
the three functions the code claims and settles through
(`run_budget_room`, `run_budget_claim`, `run_budget_settle`, service role
only) and a nullable `provider_spend.stage`. The first look's $1 used to be
checked after the fact against provider_spend, so calls in flight landed
over it (2 of 9 live runs: $1.031, $1.004) and a process-global spend
reporter let concurrent runs bill each other. Now every paid call of a first
look claims its estimate before it is made, and a refused claim buys
nothing.

**Apply BEFORE its code is deployed.** The new code opens a budget row at
the start of every run and writes `stage` on first-look spend rows. On a
database without the file the row cannot be written, so the worker bounds
the run in its own memory instead and the draft route holds the draft to its
reserve (logged as `[spend] ... bounded in memory` / `no budget row`): never
unbounded, but the split is then only in the log. A spend row whose insert
names `stage` is retried without it, so no row is lost. **Merging deploys**
(Vercel builds `main`), so run the post-flight below before the merge, not
after. Old code never reads the table or the column, so applying early is
harmless. Re-running is a no-op (`if not exists`, `create or replace`).

Post-flight (expect `t`, `t`, `f`):

```sql
select to_regclass('public.run_budgets') is not null,
       exists (select 1 from information_schema.columns
                where table_name = 'provider_spend' and column_name = 'stage'),
       has_function_privilege('authenticated', 'public.run_budget_claim(uuid,text,numeric,numeric)', 'EXECUTE');
```

What a run spent, by stage, once it has run:

```sql
select stage, count(*), sum(cost_usd) from provider_spend
 where run_id = '<onboarding run id>' group by stage order by 3 desc;
select ceiling_usd, committed_usd, refused, stages from run_budgets where run_id = '<onboarding run id>';
```

Rollback, only after the code is reverted:
`drop function public.run_budget_settle(uuid,text,numeric,numeric); drop function public.run_budget_claim(uuid,text,numeric,numeric); drop function public.run_budget_room(uuid,text); drop table public.run_budgets; drop index if exists idx_provider_spend_run_stage; alter table provider_spend drop column stage;`
(the last loses the stage tags only).

Test: `lib/billing/__tests__/run-budget.db.test.ts` (db tier). Applied twice
on the local stack 2026-10-01.

## 107 — a first look's timings, its first article's streamed body, and the bodies it owes

Three things, all new, none read by old code:

- `onboarding_runs.timings` (jsonb): every stage of a first look in
  milliseconds since `started_at`, written by the worker and merged by the
  draft route (`apps/web/lib/onboarding/timings.ts`). Written in an update of
  its own and never selected by the polling screen, so a database without it
  loses only the table (`[timings] ... could not write timings` in the log).
- `articles.body_stream` (text): the first article's body as the writer
  streams it, for the gate's reader while `PRETRIAL_FULL_ARTICLE` is on -
  which since 2026-10-12 is the default (unset or `1`; `0` turns it off, see
  `docs/deploy.md`), so with this code deployed the column is written on
  every first article unless the switch is set to `0`. A body
  column: no client grant (097 granted the columns that existed then; a new
  column has none), revoked again here to say so. Written by the server only:
  097 left UPDATE on the whole table to clients, so the trigger
  `articles_body_stream_server_only` refuses a client token (`anon`,
  `authenticated`) that sets it. Written only with the switch on; cleared
  when the body is saved or fails.
- `owed_bodies` (table, server only: RLS on, no policy, client privileges
  revoked): a first article whose outline the gate is showing and whose body
  is still owed. Inserted by `/api/internal/draft` when the gate opens,
  deleted when the body is saved or given up; the body's retries and the
  nightly sweep (`apps/web/lib/content/owed-bodies.ts`) read only this, never
  the article row, which a client can write.

**Apply before its code is deployed.** Without `owed_bodies` a body that
fails after the gate is not tried again, and the reader's column is missing.
Re-running is a no-op (`if not exists`, `create or replace`, drop-then-create
for the trigger).

Post-flight (expect `t`, `t`, `f`, `t`, `t`, `f`):

```sql
select exists (select 1 from information_schema.columns where table_name = 'onboarding_runs' and column_name = 'timings'),
       exists (select 1 from information_schema.columns where table_name = 'articles' and column_name = 'body_stream'),
       has_column_privilege('authenticated', 'public.articles', 'body_stream', 'SELECT'),
       to_regclass('public.owed_bodies') is not null,
       exists (select 1 from pg_trigger where tgname = 'articles_body_stream_server_only'),
       has_table_privilege('authenticated', 'public.owed_bodies', 'SELECT');
```

Where a first look's time went, once it has run:

```sql
select timings->'marks', timings->'stages' from onboarding_runs where id = '<onboarding run id>';
```

What is owed right now:

```sql
select article_id, attempts, allowance_usd, owed_since, last_tried_at from owed_bodies order by owed_since;
```

Rollback, only after the code is reverted:

```sql
drop table if exists public.owed_bodies;
drop trigger if exists articles_body_stream_server_only on public.articles;
drop function if exists public.articles_body_stream_server_only();
alter table public.onboarding_runs drop column if exists timings;
alter table public.articles drop column if exists body_stream;
```

Tests: `lib/onboarding/__tests__/first-look-gate.db.test.ts` and
`lib/content/__tests__/owed-bodies.db.test.ts` (db tier: the columns and the
table refused to a client token, the trigger, the reader's checks, a re-armed
article buying nothing, a try claimed once, the one top-up). Applied on the
local stack 2026-10-11, and again with `owed_bodies` and the trigger.

## 108 — the first body's progress, counts only

One column, and the 107 trigger widened to guard it:

- `articles.body_progress` (jsonb): while the first article's body is
  written behind its gate, the draft route keeps `{v, stage, since,
  sections, words}` on the row - the stage (`thinking`, `writing`,
  `finishing`), when it began, the H2s the writer has started and the words
  so far. Counts only: no heading, no term, no sentence. Written about once a
  second with `PRETRIAL_FULL_ARTICLE` off (beside `body_stream` every half
  second with it on); cleared when the body is saved or fails. Read only by
  `/api/onboard/first-article/progress` (and the reader's route), after the
  owner and first-article checks, which turn it into the indexes of the
  outline written so far.
- No client grant (a column added after 097 has none; revoked again to say
  so), and `articles_body_stream_server_only` now refuses a client token that
  sets `body_stream` **or** `body_progress`.

**Apply before its code is deployed - a hard pre-flight, not a nicety.** The
code reads `body_progress` on every path that shows the first article before
the trial: the gate's progress route, the owner's reader route and the page's
first render (`lib/onboarding/first-article-body.ts`), and the draft route
writes it in the same update as `body_stream`. Deployed without the column:

- the reads retry without it (`readArticleRow`, on Postgres error `42703`)
  and the draft route sends `body_stream` on its own after the first failed
  write (logged once, `[internal/draft] body_progress missing`), so the gate
  still flips to "written" and the owner's reader still streams;
- what is lost is the outline's ticks and the words so far - the gate shows
  "Planning each section…" until the body lands.

Before that fallback existed (the first cut of this branch), every read
errored into a 404, the gate took the 404 as a refusal and stopped polling,
it never said "written" without a manual reload, and with
`PRETRIAL_FULL_ARTICLE` on the owner never saw a word: do not deploy an
older build of this branch without 108. Re-running is a no-op
(`if not exists`, `create or replace`, drop-then-create for the trigger).

Post-flight (expect `t`, `f`, `t`):

```sql
select exists (select 1 from information_schema.columns where table_name = 'articles' and column_name = 'body_progress'),
       has_column_privilege('authenticated', 'public.articles', 'body_progress', 'SELECT'),
       pg_get_functiondef('public.articles_body_stream_server_only'::regproc) like '%body_progress%';
```

Rollback, only after the code is reverted. **Trigger first, then the
column**: 108's trigger fires on `update of body_stream, body_progress`, so
Postgres records that it depends on `body_progress` and refuses to drop the
column while it exists (`cannot drop column body_progress ... trigger
articles_body_stream_server_only depends on column body_progress`). Do not
reach for `CASCADE`: it drops the `body_stream` guard with it. In one
transaction (`psql -1`):

```sql
-- 1. 107's guard back: re-run, from 107_fast_first_look.sql, its
--    `create or replace function public.articles_body_stream_server_only()`,
--    its `revoke execute`, and its
--    `drop trigger if exists articles_body_stream_server_only on public.articles;`
--    `create trigger articles_body_stream_server_only before insert or update of body_stream ...`
-- 2. only then:
alter table public.articles drop column if exists body_progress;
```

Tests: `lib/onboarding/__tests__/first-look-gate.db.test.ts` (db tier: the
owner gets counts and none of the text, another account and a non-owner are
refused, a client token can neither read nor write the column) and
`app/api/onboard/__tests__/first-article-progress-route.test.ts`. Applied on
the local stack 2026-10-12.

## 109 — an approval is written by the server

`109_approval_written_by_server.sql`, two triggers: `articles_guard_approval`,
`before insert or update` on `articles`, and `workspaces_guard_auto_approve`,
`before update` on `workspaces`. The publish gate
(`lib/publishing/core.ts`) ships an article that is `approved` or `scheduled`
with `approved_by` set, and every member could write those columns over
PostgREST (053's policy is FOR ALL; 097 left INSERT and UPDATE granted), so
a member could schedule a draft under a colleague's name and the cron would
publish it without the approve action's checks. For a signed-in user
(`auth.uid()` set) the trigger:

- refuses making an article `approved`, `scheduled` or `live`, and setting
  `approved_by`, `approved_at`, `approval_kind` or `scheduled_at` to a value,
  on UPDATE and on INSERT (42501);
- refuses setting `found_on_site_at` or `found_on_site_prior` (the nightly
  check's record of the state before a find, which "Not my article" restores
  with the service role: a client that could write it could restore any live
  article to `approved` after editing its text);
- lets the same client clear them, and clears all four itself whenever the
  client changes the status (Request changes, Cancel schedule, Unpublish,
  Change status), so no approval rides along on a draft;
- sends an approved or scheduled article (or a failed publish still holding
  its approval) back to `review`, approval cleared and held by the editor,
  when the client changes its text (content, title, slug, meta description,
  featured image) or moves it to another site (`workspace_id`). A live
  article's text edits leave it live;
- on `workspaces`, refuses setting `auto_approve_set_by` to anyone but the
  caller, and records the caller as `auto_approve_set_by` whenever they turn
  the rule on or change its hold or floors. The publish cron writes that
  column as `approved_by` on every automatic approval, so before this a
  member could turn the rule on in a colleague's name.

It passes the service role and the database's own cascades
(`pg_trigger_depth() > 1`), like 099-102.

**Apply AFTER its code is live**, like 097 and 099. Code from before it
approves, schedules, retries and marks published through the person's own
client; with 109 applied those writes are refused, so Approve, Publish, Schedule,
Add to queue, Retry and Mark as published fail until the new code is
deployed. The new code makes those writes with the service role after its
checks (`app/actions/publish.ts`, `app/actions/schedule.ts`,
`lib/publishing/retry.ts`, `lib/publishing/core.ts`, the found-on-site undo)
and works with or without 109. Re-running is a no-op (`create or replace`,
drop-then-create of each trigger). Depends on 002, 003, 005, 013, 079 and 094.

Test: `supabase/tests/109_approval_written_by_server.rls.sql` (self-contained,
rolls back; run it on an isolated copy). Green 2026-10-14 on a throwaway
Postgres 15 holding a stub of the tables it touches (`auth.users`,
`accounts`, `workspaces`, `account_members`, `articles`, with membership
policies), with 109 applied twice: the ten forging writes (approval
columns, found-on-site record, auto-approve in a colleague's name) are
42501; editing a draft, inserting a draft, cancelling a schedule,
requesting changes and turning auto-approve on in one's own name still
work; an edit to an approved article's text, or a move to another site,
sends it back to review with the approval cleared; an edit to a live one
leaves it live; a member who lowers a colleague's auto-approve floor
becomes the one it is recorded under; and the service role still approves
and schedules. With either trigger dropped, its first case fails. Not yet
run on a copy built from 001-109.

Post-flight (expect `2`):

```sql
select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where (t.tgname, c.relname) in (('articles_guard_approval', 'articles'),
                                 ('workspaces_guard_auto_approve', 'workspaces'));
```

Rollback:

```sql
drop trigger if exists articles_guard_approval on public.articles;
drop function if exists public.articles_guard_approval();
drop trigger if exists workspaces_guard_auto_approve on public.workspaces;
drop function if exists public.workspaces_guard_auto_approve();
```

## 111 — a member limited to some sites acts within them

`111_member_scope_guards.sql`. `account_members.workspace_ids` limits a member
to some sites (NULL is every site); five writes let such a member reach past
that, and the database now refuses them as the app does
(`apps/web/lib/team/access.ts`):

- `account_members_guard_roles` (102's, replaced): for a signed-in member
  whose own `workspace_ids` is a list, whatever their role, an UPDATE that
  sets another member's sites to NULL or to an empty list, adds a site the
  actor does not hold, removes a site the actor does not hold, or touches the
  sites of a member who has every site is 42501; so is a role change for, or
  the removal of, a member whose sites reach past the actor's. 102's rules
  (nobody edits themselves; owners are touched only by owners) are unchanged.
- `invites_guard_scope` (102's, replaced, now also `before delete`): the
  "within your own sites" rule now applies to an owner limited to some sites
  as well, an invite names at least one site, and changing or revoking an
  invite is held to the same reach as making it (the invite as it was, on its
  own account, and as it becomes).
- `api_keys_creator_sees_every_site`, `before insert` on `api_keys`: a key
  whose `created_by` is limited to some sites on that account is refused. It
  binds every writer, the service role included: a key acts for the whole
  account (the agent API and hosted MCP resolve it to an account, not to
  sites), and createApiKey and the OAuth exchange both write with the
  service role.
- `account_integrations`: SELECT on the table is revoked from `anon` and
  `authenticated` and granted back on every column except `tokens`. Members
  still see that a Google connection exists; the consent's ciphertext is read
  by the server only.
- `workspace_integrations_google_server_written`, `before insert or update`
  on `workspace_integrations`: a signed-in user inserting a `gsc` or `ga4`
  row, changing such a row's `tokens`, `config` or `integration_id`, or
  turning another row into one, is 42501. Marking a row for reconnect
  (`needs_reconnect`, `last_sync_error`) and deleting it still work; other
  integrations (CMS, Bing) are untouched.
- `workspaces_domain_needs_every_site`, `before update of domain` on
  `workspaces`: a signed-in member limited to some sites changing a site's
  domain (other than its case) is 42501. A site's Search Console, Analytics
  and Bing connections are matched to its domain with credentials that see
  the account's other sites. `updateWorkspace` refuses it as well.

The member guards, the domain guard and the Google guard pass the service role and the
database's own cascades (`pg_trigger_depth() > 1`), like 099-109.

**Apply AFTER its code is live.** Code from before it reads
`account_integrations.tokens` through the person's own client (the
/connect/google picker) and writes a site's Search Console and Analytics rows
through it (the OAuth callback, Connect on the picker, URL inspection's token
refresh); with 111 applied those reads and writes are refused. The new code
does them with the service role after its checks
(`app/actions/google-properties.ts`, `app/api/auth/google/callback/route.ts`,
`app/actions/indexing.ts`) and works with or without 111; the membership
and key rules are enforced in the app as well (`app/actions/team.ts`,
`app/actions/api-keys.ts`, `app/oauth/authorize/actions.ts`,
`lib/oauth/codes.ts`, and `app/actions/workspaces.ts` for the domain). Re-running is a no-op (`create or replace`,
drop-then-create of each trigger, grants re-stated). Depends on 033, 051,
053, 085, 099 and 102.

Keys created before this by members limited to some sites keep working;
the guard refuses new ones only. List them for review (nothing here revokes
them):

```sql
select k.id, k.account_id, k.name, k.prefix, k.created_at,
       k.oauth_client_id is not null as connector, m.role, m.workspace_ids
  from api_keys k
  join account_members m on m.account_id = k.account_id and m.user_id = k.created_by
 where k.revoked_at is null
   and (k.expires_at is null or k.expires_at > now())
   and m.workspace_ids is not null;
```

Test: `supabase/tests/111_member_scope_guards.rls.sql` (self-contained,
rolls back; run it on an isolated copy). Green 2026-10-15 on a throwaway
Postgres 15 holding a stub of the tables it touches (`auth.users`,
`accounts`, `workspaces`, `account_members`, `invites`, `api_keys`,
`account_integrations`, `workspace_integrations`) with 102 applied and
then 111 applied twice: the twenty-three writes a limited admin should not
make (every site, a site they lack, removing a site they lack, narrowing a
member with every site, two role changes, their own sites, two invites,
reading the consent, four Google-row writes, removing a member with more
sites or with every site, an empty site list on a member or an invite, a
list with an unknown entry, revoking, narrowing or moving to another account
an invite to every site, moving a site's domain), a limited owner's invite
to every site and an owner's client-side Google-row write are 42501, as is a
key created by a limited member; promoting a member inside the actor's
sites, changing the actor's part of a member's sites, inviting to the
actor's own site and revoking that invite, removing a member inside the
actor's sites, re-sending a domain in another case, seeing that a
connection exists, marking a row for reconnect, editing a non-Google row,
the owner's wide grants, domain change and revoke, a key created by a member
with every site, and the server's Search Console writes all work. With 102
alone, the first case fails; with the first draft of 111 (no removal,
revoke or domain rule), "remove a member with more sites" fails. Not yet run
on a copy built from 001-111.

Post-flight (expect `t`, `t`, `t`, `f`, `t`):

```sql
select exists (select 1 from pg_trigger where tgname = 'api_keys_creator_sees_every_site'),
       exists (select 1 from pg_trigger where tgname = 'workspace_integrations_google_server_written'),
       exists (select 1 from pg_trigger where tgname = 'workspaces_domain_needs_every_site'),
       has_column_privilege('authenticated', 'public.account_integrations', 'tokens', 'SELECT'),
       pg_get_functiondef('public.account_members_guard_roles'::regproc) like '%actor_sites%';
```

Rollback (then re-apply `102_rows_stay_put.sql` to restore 102's two member
guards):

```sql
drop trigger if exists api_keys_creator_sees_every_site on public.api_keys;
drop function if exists public.api_keys_creator_sees_every_site();
drop trigger if exists workspace_integrations_google_server_written on public.workspace_integrations;
drop function if exists public.workspace_integrations_google_server_written();
drop trigger if exists workspaces_domain_needs_every_site on public.workspaces;
drop function if exists public.workspaces_domain_needs_every_site();
grant select on table public.account_integrations to authenticated;
```

## 112 — article images are served by path, not listed

`112_article_images_private.sql` drops 045's `"Article images are readable by
anyone"` SELECT policy on `storage.objects`. The bucket stays public, so every
image keeps loading from its public URL (published posts, CMS drafts, the
editor): a public bucket serves `/object/public/...` with no policy. The
policy, with no role named, also answered the storage API's list and
authenticated read, which nothing needs through an API role. Every write and
listing the app makes uses the service role
(`lib/storage/images.ts`, `app/actions/editor-ai.ts`,
`lib/storage/purge.ts`), which bypasses RLS.

**Apply any time, before or after its code is deployed.** No code, old or
new, lists or reads this bucket through a person's client. The code in the
same change removes report PDFs and draft-only images when a site or a
never-published article is deleted; it uses the service role and does not
depend on 112. Re-running is a no-op (`drop policy if exists`). Depends on
045.

Test: `supabase/tests/112_article_images_private.rls.sql` (self-contained,
rolls back). Green 2026-10-15 on the same throwaway Postgres 15 as 111, with
a stub `storage` schema carrying 045's policy: before 112, `anon` sees the
seeded objects (the first case fails); after 112 applied twice, `anon` and
`authenticated` see none, the service role sees both, and the bucket is
still public. Not yet run against the real storage schema.

Post-flight (expect `f`, `t`):

```sql
select exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                and policyname = 'Article images are readable by anyone'),
       (select public from storage.buckets where id = 'article-images');
```

Rollback:

```sql
create policy "Article images are readable by anyone" on storage.objects
  for select using (bucket_id = 'article-images');
```

## 113 — who pushed a reviewed rewrite, written by the server

`113_push_record.sql` adds `refresh_executions.pushed_by` (uuid, references
`auth.users`, `on delete set null`) and a trigger,
`refresh_executions_guard_push`, `before insert or update` on
`refresh_executions`. "Push to site" on Improvements now runs the gates of a
publish (plan, trial gate, figure check, an unchanged page) and records the
pusher as the approval of the new text on the article (`approved_by`,
`approved_at`, written by the server; see 109). `pushed_by` keeps the same
record on the execution, so each push says who made it after the article's
approval has moved on. For a signed-in user (`auth.uid()` set) the trigger
refuses (42501):

- an INSERT that starts `pushed` or carries `pushed_at`, `pushed_by` or
  `published_url` (executions are written by the refresh cron);
- moving an execution to `pushed`, or out of it;
- any change to `pushed_at`, `pushed_by` or `published_url`.

Saving decisions and Reject still work. It passes the service role and the
database's own cascades (`pg_trigger_depth() > 1`), like 109.

**Apply AFTER its code is live.** Code from before it marks an execution
pushed through the person's own client; with 113 applied that write is
refused, so the execution stays `awaiting_review` after a push that reached
the site. The new code writes the push record with the service role
(`lib/refresh/push.ts`), and writes `pushed_by` in its own update, so it works
with or without 113 (without it, the push is recorded and only `pushed_by` is
missing, with a warning in the log). Re-running is a no-op (`add column if
not exists`, `create or replace`, drop-then-create of the trigger). Depends on
052 and `auth.users`.

Test: `supabase/tests/113_push_record.rls.sql` (self-contained, rolls back).
Green 2026-10-15 on a throwaway Postgres 17 (supabase/postgres image) holding
a stub of the tables it touches (`accounts`, `workspaces`,
`account_members`, `user_workspace_ids()`, 052's three refresh tables with
062's policies), with 113 applied twice: the eight forging writes (mark
pushed, record or rewrite or clear who pushed, move the date, put a pushed
execution back to review, change where it went, insert one already pushed)
are 42501; saving decisions and rejecting still work; the service role still
records a push. With the trigger dropped, the first case fails. Not yet run
on a copy built from 001-113.

Post-flight (expect `t`, `1`):

```sql
select exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'refresh_executions' and column_name = 'pushed_by'),
       (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
         where t.tgname = 'refresh_executions_guard_push' and c.relname = 'refresh_executions');
```

Rollback (the code keeps working; it logs that `pushed_by` was not recorded):

```sql
drop trigger if exists refresh_executions_guard_push on public.refresh_executions;
drop function if exists public.refresh_executions_guard_push();
alter table public.refresh_executions drop column if exists pushed_by;
## 110 — Shopify App Store installations

policies, like 080):

- `shopify_installations`: one row per store (`shop_domain`, unique), holding
  the app's expiring offline access token and its rotating refresh token,
  both encrypted with `lib/crypto.ts`, plus a `refreshing_until` lease so two
  publishers never refresh one store at once, and `needs_reauth_at` for a
  store whose refresh token Shopify refused. A connection made by installing
  the app stores only `installationId` in `workspace_integrations.config`.
- `shopify_webhook_events`: a delivery's `X-Shopify-Webhook-Id`, claimed
  before the webhook route acts, so a redelivery is a no-op.

**Apply BEFORE its code is deployed.** Nothing writes these tables until the
Shopify app is configured (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`) and a
store installs it, and the webhook route needs the claim table from its first
delivery. Re-running is a no-op (`if not exists` throughout). Depends on 001
and 085.

Post-flight (expect `2`):

```sql
select count(*) from information_schema.tables
 where table_schema = 'public' and table_name in ('shopify_installations', 'shopify_webhook_events');
```

Rollback (every installed store loses its tokens and has to reopen the app):

```sql
drop table if exists shopify_webhook_events;
drop table if exists shopify_installations;
```

## 114 — blog keys read one site's published articles, nothing else

`114_blog_keys.sql` adds `api_keys.workspace_id` (`references workspaces on
delete cascade`) and makes a second kind of key possible. A **blog key** has
`scopes = {blog}` and a site in `workspace_id`; it is what Settings → API keys
now makes for `@altorank/next-blog`, whose key lives in a customer site's
environment. The blog API (`lib/blog-api/auth.ts`) answers a blog key for its
own site only (any other `workspace_id` is a 403), and the agent API and the
hosted MCP refuse it (`lib/agent/auth.ts`). `blog` is not an OAuth scope
(`lib/oauth/codes.ts` parses against the agent scopes only).

- `api_keys_blog_key_shape` (check): a key with a site has exactly `{blog}`,
  and a key with `blog` has a site. Every existing key has neither, so it
  holds for them unchanged.
- `api_keys_site_in_account`, `before insert or update of workspace_id,
  account_id`: the site must belong to the key's account (42501 otherwise).
  It binds every writer; createApiKey checks the same with the service role
  first.
- Grants: 099's are re-stated (a client token updates `revoked_at` only), so
  `workspace_id` is server-written.

Deleting a site deletes its blog keys. Agent keys and the legacy
`accounts.api_key` still read the blog API as before, so no site stops
building; owners should move each site to a blog key and revoke the agent key
it used (the PR body says how).

**Apply AFTER its code is live.** The new code reads `workspace_id` when it is
there and reads again without it on 42703/PGRST204 (`lib/blog-api/auth.ts`,
`lib/queries/api-keys.ts`); before 114 every key is an agent key and creating
a blog key answers "needs a database update". Code from before 114 never
selects the column, so applying first is harmless too, but a blog key made
afterwards would then be read by old code as an agent key with no `read`
scope (refused by the agent API's scope check, refused by the old blog API's
`read` check) - so deploy first. Re-running is a no-op (`if not exists`,
drop-then-add of the constraint and trigger, `create or replace`, grants
re-stated). Depends on 051, 085 and 099.

Test: `supabase/tests/114_blog_keys.rls.sql` (self-contained, rolls back).
Green 2026-10-15 on a throwaway Postgres 15 holding a stub of `accounts`,
`workspaces` and `api_keys` (051's columns, 099's grants, one existing
three-scope key), with 114 applied twice: an agent key with no site and a
blog key for its own account's site are written; a blog key with no site, a
key with a site and agent scopes, a blog key with an extra scope and widening
one are 23514; a blog key for, or moved to, another account's site is 42501;
revoking works; a client token can update `revoked_at` and not
`workspace_id`; deleting the site removes its blog key and keeps the agent
key. The rollback below was run on the same database and 114 re-applied.
Not yet run on a copy built from 001-114.

Post-flight (expect `t`, `t`, `t`, `f`):

```sql
select exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'api_keys' and column_name = 'workspace_id'),
       exists (select 1 from pg_constraint where conname = 'api_keys_blog_key_shape'),
       exists (select 1 from pg_trigger where tgname = 'api_keys_site_in_account'),
       has_column_privilege('authenticated', 'public.api_keys', 'workspace_id', 'UPDATE');
```

Rollback (blog keys are revoked first: without their site they would mean
nothing, and the code refuses a blog key with no site anyway):

```sql
drop trigger if exists api_keys_site_in_account on public.api_keys;
drop function if exists public.api_keys_site_in_account();
alter table public.api_keys drop constraint if exists api_keys_blog_key_shape;
update public.api_keys set revoked_at = now() where 'blog' = any (scopes) and revoked_at is null;
drop index if exists public.api_keys_workspace;
alter table public.api_keys drop column if exists workspace_id;
```

## 115 — a Search Console connection records what its syncs answered

`115_gsc_sync_outcome.sql` adds three nullable columns to
`workspace_integrations`: `last_synced_at`, `synced_from` and
`synced_through`. The sync (`lib/google/sync.ts`) writes them on a site's
`gsc` row after each completed Search Console day: the range grows to cover
every day Google answered with rows, or answered empty once the day is past
`SYNC_LAG_DAYS`. It is one unbroken run: after days that were never synced
(the cron did not run, or a refused token was reconnected weeks later) it
starts again at the new day. Readers (`lib/gsc/queries.ts` `syncHealthFrom`, the
dashboard, the agent API) use the range for two things: a window inside it
with no rows is a measured zero rather than "not synced yet", and a
"vs the previous N days" figure is shown only when both windows lie inside
it.

**Apply AFTER its code is live.** The code selects the new columns in a
query of their own and writes them only when the row it read has them, so
without 115 it falls back to the stored rows (earliest and latest day) and
behaves as before apart from that. Once applied, the range starts filling
on the next nightly run; until a connection's first sync after 115, its
columns are null and the stored rows still answer. Re-running is a no-op
(`add column if not exists`). Depends on 001 and 070.

No data is backfilled by the migration. A connection's first recorded range
starts from its stored rows when they reach to within a few days of the day
synced, so history stored before 115 still counts; from then on the recorded
start is what readers use.

Post-flight (expect `3`):

```sql
select count(*) from information_schema.columns
 where table_schema = 'public' and table_name = 'workspace_integrations'
   and column_name in ('last_synced_at', 'synced_from', 'synced_through');
```

Then, the morning after the first nightly run, at least one connected site
has a range:

```sql
select count(*) from workspace_integrations
 where integration_id = 'gsc' and synced_through is not null;
```

Rollback (the code keeps working without the columns):

```sql
alter table public.workspace_integrations
  drop column if exists last_synced_at,
  drop column if exists synced_from,
  drop column if exists synced_through;
```

## 116 — how often a paid door may be pressed, the Operations totals, and last sign-in across "View as"

`116_spend_doors.sql` adds three things, all written and read by the server
only.

- `spend_door_uses` and `take_spend_door(account, workspace, door, limits)`.
  A few paid doors are pressed by a person and cost a model call or a crawl
  each time: the editor's whole-article rewrite and its quick rewrites, and
  the setup wizard's site read, rival lookup and typed-rival lookup. Each
  press is counted here against the limits the app passes (per account, per
  site, in a window or for the account's whole life; the numbers live in
  `apps/web/lib/billing/spend-doors.ts`). The function counts and inserts
  under one advisory lock per account and door, so two presses at once
  cannot both get under a limit, and a refused press writes nothing. The
  wizard's reads keep what they bought on the row (`cache_key`, `result`), so
  a reload of the wizard is handed the read it already paid for. A row
  outlives its site (`on delete set null`), so deleting a site and adding it
  again does not hand the count back. RLS on with no policies, no client
  grants, and the function checks the request's role before anything else.
- `provider_spend.job`: which work bought the row - the cron's own name
  (`cron.generate`, `cron.refresh`, ...; written for every call a cron run
  makes, `lib/observability/cron.ts`), `onboarding` for setup, `editor` for
  the editor's rewrites. The schedule's "Actual" files each row under the job
  that spent it (`jobForSpend`, `lib/billing/forecast.ts`); before, every
  model call was filed under the nightly writer. Null for older rows, which
  are filed the old way, by endpoint.
- `provider_spend_summary(since)`: every provider_spend row summed in the
  groups the Operations page reports by (provider, operation, site, stage,
  job, whether an article was bought for, before or after `since`), plus the total
  call count, the first row's date and the number of distinct articles priced
  model calls were bought for. The page read the newest 2,000 rows, and
  PostgREST answers at most 1,000, so its totals covered the newest thousand
  calls. Service role only, same role check.
- `admin_impersonations.target_last_sign_in_at`: the customer's own last
  sign-in, read before "View as" signs in as them. The Users page shows it
  instead of the sign-in "View as" made.

**Apply AFTER its code is live.** Nothing from before 116 names any of these.
The code that ships with it works without it: presses are counted in the
instance's memory (`lib/billing/spend-doors.ts` falls back on any error from
the function), a spend row the database refuses for its `job` is written
again without it (`lib/billing/spend.ts`, as for 106's `stage`), the
Operations page pages through provider_spend
(`lib/admin/spend-summary.ts`), and "View as" writes its log row again
without the new column when the insert is refused for it. Applying first is
harmless too, but the order keeps the rule simple. Re-running is a no-op (`if
not exists`, `create or replace`, grants and revokes re-stated). Depends on
025 (and 106's `stage`), 030 and 085.

Test: `supabase/tests/116_spend_doors.rls.sql` (self-contained, rolls back).
Green 2026-10-16 on a throwaway Postgres 17 (supabase/postgres 17.11 image)
holding a stub of `accounts`, `workspaces`, `articles`, `provider_spend`
(025's columns plus 106's `stage`) and `admin_impersonations` (030), with 116
applied twice: two presses per site and three per account in a day, the third
on one site refused on the site limit and the fourth on the account limit; a
refused press is not counted; doors are counted apart; a press older than the
window frees the count while a lifetime limit still holds; deleting a site
keeps its uses on the account; the summary sums 1,500 rows of $0.001 to
$1.50 and groups them by job; a client token is refused the two functions and the table (42501).
Also checked by hand on the same database: with EXECUTE granted to
`authenticated` on purpose, the function's own role check still refuses a
client token, and the service role is answered. The rollback below was run
on the same database, 116 re-applied, and the post-flight read as expected.
Not yet run on a copy built from 001-116. (The supabase/postgres 17.6.1.106 image crashed on any
permission-denied function call, ours or not, so use 17.11 or later for the
throwaway.)

Post-flight (expect `t`, `t`, `t`, `t`, `t`, `f`, `f`):

```sql
select to_regclass('public.spend_door_uses') is not null,
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'provider_spend' and column_name = 'job'),
       to_regprocedure('public.take_spend_door(uuid,uuid,text,jsonb)') is not null,
       to_regprocedure('public.provider_spend_summary(timestamptz)') is not null,
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'admin_impersonations' and column_name = 'target_last_sign_in_at'),
       has_function_privilege('authenticated', 'public.take_spend_door(uuid,uuid,text,jsonb)', 'EXECUTE'),
       has_table_privilege('authenticated', 'public.spend_door_uses', 'SELECT');
```

Rollback (the code keeps working: it counts in memory, pages through
provider_spend, and writes spend rows and the log row without the columns):

```sql
drop function if exists public.provider_spend_summary(timestamptz);
alter table public.provider_spend drop column if exists job;
drop function if exists public.take_spend_door(uuid, uuid, text, jsonb);
drop table if exists public.spend_door_uses;
alter table public.admin_impersonations drop column if exists target_last_sign_in_at;

## 117 — refresh engine bookkeeping

`117_refresh_engine.sql` adds two nullable timestamptz columns:

- `refresh_tasks.started_at`: when cron/refresh claimed a task and set it
  `running`. A rewrite runs inside one cron invocation (300 s); a task still
  `running` fifteen minutes after it started was cut off before it could
  record an outcome. The cron marks those `failed` with a sentence saying so
  at the start of each run, and cancel, reschedule and dismiss on
  Improvements treat them as open (`lib/refresh/tasks.ts`). The claim is
  conditional on `status = 'scheduled'`, so two invocations cannot both run
  one task.
- `refresh_candidates.resolved_at`: set together with `dismissed_at` when an
  analysis pass retires an open candidate whose numbers no longer fire
  (`lib/refresh/detect.ts`), and its open task is cancelled. `dismissed_at`
  alone stays a person's dismissal. Closing through `dismissed_at` keeps
  052's one-open-candidate index as it is and lets a later pass raise the
  page again.

**Apply AFTER its code is live.** The new code writes and reads both columns
when they are there and, on 42703/PGRST204, works without them: a running
task is judged by its `created_at` (never later than the start), and a pass
retires a candidate with `dismissed_at` alone. Code from before 117 never
names either column, so applying first is harmless too. Re-running is a
no-op (`add column if not exists`). Depends on 052.

Test: `lib/refresh/__tests__/tasks.test.ts` and
`lib/refresh/__tests__/analyze-retire.test.ts` cover both sides of each
column. No database test: the file adds two nullable columns and no policy.

Post-flight (expect `t`, `t`):

```sql
select exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'refresh_tasks' and column_name = 'started_at'),
       exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'refresh_candidates' and column_name = 'resolved_at');
```

Rollback (the code keeps working without both; retired candidates stay
closed and read as dismissed):

```sql
alter table public.refresh_tasks drop column if exists started_at;
alter table public.refresh_candidates drop column if exists resolved_at;
```

## 110 — Shopify App Store installations

`110_shopify_installations.sql`, two service-role-only tables (RLS on, no
policies, like 080):

- `shopify_installations`: one row per store (`shop_domain`, unique), holding
  the app's expiring offline access token and its rotating refresh token,
  both encrypted with `lib/crypto.ts`, plus a `refreshing_until` lease so two
  publishers never refresh one store at once, and `needs_reauth_at` for a
  store whose refresh token Shopify refused. A connection made by installing
  the app stores only `installationId` in `workspace_integrations.config`.
- `shopify_webhook_events`: a delivery's `X-Shopify-Webhook-Id`, claimed
  before the webhook route acts, so a redelivery is a no-op.

**Apply BEFORE its code is deployed.** Nothing writes these tables until the
Shopify app is configured (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`) and a
store installs it, and the webhook route needs the claim table from its first
delivery. Re-running is a no-op (`if not exists` throughout). Depends on 001
and 085.

Post-flight (expect `2`):

```sql
select count(*) from information_schema.tables
 where table_schema = 'public' and table_name in ('shopify_installations', 'shopify_webhook_events');
```

Rollback (every installed store loses its tokens and has to reopen the app):

```sql
drop table if exists shopify_webhook_events;
drop table if exists shopify_installations;
```

## 114 — an account billed through Shopify


- `accounts.billing_provider` (`'stripe'` | `'shopify'`, default `'stripe'`, so
  every existing account reads as it is). A store installed from the Shopify
  App Store pays through Shopify App Pricing; `lib/shopify/billing.ts` reads its
  subscription from the Partner API and writes the same plan columns the Stripe
  webhook writes, so quota and the trial gate read one model.
- `shopify_installations.shop_gid`, `plan_handle`, `plan_checked_at`: what the
  Partner API needs and what it last said.
- `accounts_guard_billing_provider`: a signed-in user cannot change who bills
  an account (42501). Its own trigger, like 101's, because 099 replaces
  `accounts_guard_privileged_columns` whole.

**Apply BEFORE its code is deployed, after 110.** Depends on 110 and 085.
Re-running is a no-op (`if not exists`, guarded constraint, drop-then-create
trigger).

Post-flight (expect `t`):

```sql
select exists (select 1 from information_schema.columns where table_name = 'accounts' and column_name = 'billing_provider')
   and exists (select 1 from pg_trigger where tgname = 'accounts_guard_billing_provider');
```

Rollback (Shopify-billed accounts would then read as Stripe-billed):

```sql
drop trigger if exists accounts_guard_billing_provider on public.accounts;
drop function if exists public.accounts_guard_billing_provider();
alter table shopify_installations drop column if exists plan_checked_at, drop column if exists plan_handle, drop column if exists shop_gid;
alter table accounts drop constraint if exists accounts_billing_provider_check;
alter table accounts drop column if exists billing_provider;
```

## 118 — an account billed through Shopify

`118_shopify_billing.sql` (110 is the installations table; 111-117 are main's):

- `accounts.billing_provider` (`'stripe'` | `'shopify'`, default `'stripe'`, so
  every existing account reads as it is). A store installed from the Shopify
  App Store pays through Shopify App Pricing; `lib/shopify/billing.ts` reads its
  subscription from the Partner API and writes the same plan columns the Stripe
  webhook writes, so quota and the trial gate read one model.
- `shopify_installations.shop_gid`, `plan_handle`, `plan_checked_at`: what the
  Partner API needs and what it last said.
- `accounts_guard_billing_provider`: a signed-in user cannot change who bills
  an account (42501). Its own trigger, like 101's, because 099 replaces
  `accounts_guard_privileged_columns` whole.

**Apply BEFORE its code is deployed, after 110.** Depends on 110 and 085.
Re-running is a no-op (`if not exists`, guarded constraint, drop-then-create
trigger).

Post-flight (expect `t`):

```sql
select exists (select 1 from information_schema.columns where table_name = 'accounts' and column_name = 'billing_provider')
   and exists (select 1 from pg_trigger where tgname = 'accounts_guard_billing_provider');
```

Rollback (Shopify-billed accounts would then read as Stripe-billed):

```sql
drop trigger if exists accounts_guard_billing_provider on public.accounts;
drop function if exists public.accounts_guard_billing_provider();
alter table shopify_installations drop column if exists plan_checked_at, drop column if exists plan_handle, drop column if exists shop_gid;
alter table accounts drop constraint if exists accounts_billing_provider_check;
alter table accounts drop column if exists billing_provider;
```

## 121 — pre-trial gate visits

`121_gate_visits.sql`:

- `gate_visits` (workspace, account, UTC day, first time seen that day), one
  row per site per day the pre-trial gate was shown. The onboarding page
  greets a return ("Welcome back. Your article is saved.") when the site has a
  row from 12 hours ago or more, and the rows measure return conversion: the
  `onboarding.step` events are kept once per site and cannot.
- Server-only: RLS on, no policy, nothing granted to `anon` or `authenticated`.
- Backfilled from each site's `gate_shown` events, so the owners who came
  before it shipped are greeted on their next visit.

**Apply BEFORE its code is deployed.** The code tolerates its absence (no
visit is recorded and nobody is greeted as returning), but every visit before
the apply is lost. Re-running is a no-op (`if not exists`, `on conflict do
nothing`).

Post-flight (expect `t`):

```sql
select to_regclass('public.gate_visits') is not null
   and (select relrowsecurity from pg_class where oid = 'public.gate_visits'::regclass);
```

Rollback (nobody is greeted as returning until visits are recorded again):

```sql
drop table if exists public.gate_visits;
```

## 122 — AI-visibility sweeps as sampled runs

`122_geo_sampling.sql`:

- `geo_runs`: one row per sweep of one workspace, with what it planned,
  captured and failed, its cost, and the settings it ran with (surfaces,
  samples, prompts, locale, brand). Server-written; members read their own
  sites' runs (`user_workspace_ids()`), nothing else is granted.
- `geo_results` gains `run_id`, `sample`, `surface` (`app` for the consumer
  product, `api` for the legacy vendor-API rows), `status`
  (`pending`/`ok`/`failed`), `task_id` (the queued DataForSEO task), `answer`
  (the answer text) and `brands` (brands it named). The `engine` check gains
  `google_ai_mode`.
- `workspaces.geo_samples` (default 5, 1-30): answers per prompt per surface in
  each weekly sweep.

**Apply BEFORE its code is deployed.** The new cron writes `geo_runs` and the
new columns; without them every sweep fails at its first insert (nothing is
bought: the row is written before the task is posted). Re-running is a no-op
(`if not exists`, constraints dropped before they are added). No workspace has
`geo_tracking` on in production, so nothing runs until one is switched on.

Post-flight (expect `t`):

```sql
select to_regclass('public.geo_runs') is not null
   and (select relrowsecurity from pg_class where oid = 'public.geo_runs'::regclass)
   and exists (select 1 from information_schema.columns where table_name = 'geo_results' and column_name = 'status')
   and exists (select 1 from information_schema.columns where table_name = 'workspaces' and column_name = 'geo_samples');
```

Rollback (loses every sweep's plan and counts and every stored answer):

```sql
alter table public.workspaces drop constraint if exists workspaces_geo_samples_check;
alter table public.workspaces drop column if exists geo_samples;
delete from public.geo_results where engine = 'google_ai_mode';
alter table public.geo_results drop constraint if exists geo_results_engine_check;
alter table public.geo_results add constraint geo_results_engine_check check (engine in ('chat_gpt', 'claude', 'gemini', 'perplexity'));
alter table public.geo_results drop constraint if exists geo_results_status_check;
alter table public.geo_results drop constraint if exists geo_results_surface_check;
alter table public.geo_results
  drop column if exists brands, drop column if exists answer, drop column if exists task_id,
  drop column if exists status, drop column if exists surface, drop column if exists sample,
  drop column if exists run_id;
drop table if exists public.geo_runs;
```

## 123 — what a first look read, kept for replay

`123_first_look_replays.sql`:

- `first_look_replays`, one row per onboarding run: the topics each of the
  planner's asks returned (`asked`), and every results page it read (`pages`:
  the search, the page-type reading, the judged results with their kinds),
  with the market it read them in and how the plan ended (`outcome`, `rung`).
  With it a first look that planned nothing can be replayed without buying
  its pages again (`apps/web/lib/onboarding/first-look-replay.ts`).
- Server-only: RLS on, no policy, nothing granted to `anon` or `authenticated`.
  Rows go with their run and their site (`on delete cascade`).

**Apply BEFORE its code is deployed.** The code tolerates its absence (the
write is best effort and logs `could not keep the run's results pages`), but
every run before the apply is not kept. Re-running is a no-op (`if not
exists`).

Post-flight (expect `t`):

```sql
select to_regclass('public.first_look_replays') is not null
   and (select relrowsecurity from pg_class where oid = 'public.first_look_replays'::regclass);
```

Rollback (no run can be replayed until runs are kept again):

```sql
drop table if exists public.first_look_replays;
```

## 124 — the one win-back offer per account

`124_retention_offers.sql`:

- `retention_offers`, one row per account (primary key `account_id`): which
  offer the cancel dialog made (`trial_extension` or `discount`), whether it
  was `accepted` or `declined`, the coupon or the trial's before/after dates,
  and who decided. The primary key is the "once per account, ever".
- Server-only, like the billing columns on `accounts`: RLS on, no policy,
  nothing granted to `anon` or `authenticated`. Written by
  `apps/web/app/actions/retention.ts` through the service role after the owner
  check. Rows go with their account (`on delete cascade`).

**Apply BEFORE its code is deployed.** Without the table the eligibility read
fails, the offer step is skipped and cancel works as before - so the order
only decides whether the offer appears. Re-running is a no-op (`if not
exists`).

Post-flight (expect `t`):

```sql
select to_regclass('public.retention_offers') is not null
   and (select relrowsecurity from pg_class where oid = 'public.retention_offers'::regclass)
   and not has_table_privilege('authenticated', 'public.retention_offers', 'insert');
```

Rollback (every account can be offered again; deploy the code without the
offer first, or it skips the step on its own):

```sql
drop table if exists public.retention_offers;
```

## 125 — shared setup budget for preview accounts

Apply `125_preview_setup_budget.sql` and `126_preview_limits.sql` before setting `FREE_PREVIEW_ENABLED=1`.
Service-role only. Each setup claim checks both its run and the account's
cumulative commitments. Settlements use the existing ledger. No backfill.
To roll back, turn off the flag, drain in-flight jobs, then drop
`public.preview_budget_claim(uuid,text,numeric,numeric)` and
`public.preview_budget_room(uuid,text)`, in that order. Keep the ledger.

## 126 — preview limits and manual CMS delivery

Apply both preview migrations before enabling the server flag. Run
`psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/126_preview_limits.rls.sql`
on an isolated database. The test rolls back. Check a verified owner with
`FREE_PREVIEW_ENABLED=1 npm run e2e -- e2e/free-preview.spec.ts`.
Use a fresh local server. The browser test uses a loopback CMS receiver.

The wizard can reserve $0.25 per account. A UTC day's global default is
$10 of gross provider authorizations across the wizard and setup. Check
`preview_daily_spend` and the `billing.preview` warning and error events in
Admin → Events. An operator can set today's ceiling to zero to stop new
reservations. Changing a day's ceiling does not reset its counters. Charged
costs can differ from reserved estimates. Setup retains its per-run and
account limits. Review the daily ceiling against observed volume before rollout.

The owner must have a confirmed email. An allowance is tied to one normalized
site. For 30 days one owner email can open one allowance, and one site can
have at most two new owners. The hashed identity and site survive account
deletion for this check. New CMS connections remain request-only.
An existing CMS can receive one explicit delivery, including a draft-mode
transfer. For a pending or uncertain result compare `preview_publications`,
`publish_log` and the actual CMS before intervening. Do not retry blindly.
Turning off the flag restores the old gate. Drain existing work and retain
the ledgers so a later rollout cannot repeat a delivery.

## 128 — limits for the dashboard that is open without a card

Three things, all server-only: a monthly count of the free tools' runs for
accounts without a plan (`tool_runs_monthly`, `reserve_tool_run`), a monthly
ceiling over the free setups beside 126's daily one (`preview_monthly_limits`,
and a new body for `preview_spend_claim`), and the day each account was last
opened (`account_visits`).

**Either side of its deploy.** Without it the free tools keep 127's daily
limits, setups keep the daily ceiling, and no account counts as idle. Applying
it starts every existing account's 30 days from that moment. The other limits
that ship with it (invites, reports, link scans, checks, audits) use 116's
`take_spend_door` and need nothing here.

Check it on an isolated database; the test rolls back:

```bash
psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/128_free_dashboard_limits.rls.sql
```

To change the setups' ceiling for the current month, or for every month after:

```sql
insert into public.preview_monthly_limits (month, ceiling)
  values (date_trunc('month', now() at time zone 'utc')::date, 50)
on conflict (month) do update set ceiling = excluded.ceiling, warned = false, stopped = false;
alter table public.preview_monthly_limits alter column ceiling set default 50;
```

At 80% and at the ceiling one `billing.preview` event is written (Admin → Events).
The free tools' monthly numbers are in `apps/web/lib/public-tools/spend.ts`.

Rollback: run section 3 of `126_preview_limits.sql` again first (it puts back
the `preview_spend_claim` that does not read the month), then:

```sql
drop function if exists public.reserve_tool_run(uuid,uuid,text,text,numeric,numeric,integer,integer);
drop table if exists public.tool_runs_monthly, public.preview_monthly_limits, public.account_visits;
```

## 129 — the Solo plan

`accounts.plan` accepts `solo` beside `starter` (sold as Managed), `growth`
(Agency) and `scale`. Nothing else changes: the caps Solo has are in the app
(`apps/web/lib/billing/plan-volumes.ts`), and the monthly ones are counted by
116's `take_spend_door`.

**Order:** this file, then the two Stripe prices and their variables
(`STRIPE_PRICE_SOLO`, `STRIPE_PRICE_SOLO_YEARLY`), then the pricing page. The
app may be deployed at any point: it offers Solo only while both variables are
set. With the variables set and this file missing, someone who takes Solo has
a subscription their account cannot record; Stripe retries the webhook, and
applying the file fixes it.

Check it on an isolated database; the test rolls back:

```bash
psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/129_solo_plan.rls.sql
```

Rollback: unset the two variables first, so nobody new takes the plan. The
constraint can only go back once no account is on it:

```sql
select id, plan_status from public.accounts where plan = 'solo';   -- must return nothing
alter table public.accounts drop constraint accounts_plan_check;
alter table public.accounts add constraint accounts_plan_check check (plan in ('starter', 'growth', 'scale'));
```
