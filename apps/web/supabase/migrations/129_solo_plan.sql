-- 129: the Solo plan
-- Depends on: 085 (accounts).
-- Safe on either side of the deploy: code from before it never writes 'solo',
-- and the code that ships with it only offers Solo once its two Stripe prices
-- are set. Apply it BEFORE setting them: a checkout for Solo that lands first
-- fails to write the account's plan, and Stripe retries the webhook.
--
-- accounts.plan gains one value. The others keep their names: `starter` is
-- sold as Managed and `growth` as Agency.
-- Rollback in RUNBOOK.md.

alter table public.accounts drop constraint if exists accounts_plan_check;
alter table public.accounts add constraint accounts_plan_check
  check (plan in ('solo', 'starter', 'growth', 'scale'));
