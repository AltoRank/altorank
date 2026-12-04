-- 124: the one win-back offer an account gets when it cancels.
--
-- The cancel dialog (app/(dashboard)/settings/billing/retention-card.tsx)
-- puts one offer between the reason and the confirmation: seven more trial
-- days for a trialing account, or the coupon named by STRIPE_WINBACK_COUPON
-- for a paid one. Once per account, ever, whether it was taken or not. This
-- table is that record: the primary key on `account_id` is the "once", so two
-- tabs accepting at the same moment cannot both win.
--
-- Server only, like the billing columns on `accounts` (072/086), which a
-- signed-in user cannot write: an offer extends a trial or lowers a price, so
-- a row a member could delete would be an offer they could take again. Written
-- by app/actions/retention.ts through the service role after the owner check.
-- RLS is on with no policy, and nothing is granted to anon or authenticated.
--
-- Apply BEFORE its code is deployed. Without the table the offer step is
-- skipped (the eligibility read fails and cancel works as before), so the
-- order decides only whether the offer appears.

create table if not exists public.retention_offers (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  kind text not null check (kind in ('trial_extension', 'discount')),
  outcome text not null check (outcome in ('accepted', 'declined')),
  -- The Stripe coupon applied, for a discount; null for a trial extension.
  coupon_id text,
  subscription_id text,
  -- A trial extension's before and after, for reading the record back.
  trial_ends_before timestamptz,
  trial_ends_after timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint retention_offers_discount_has_coupon check (kind <> 'discount' or outcome <> 'accepted' or coupon_id is not null)
);

comment on table public.retention_offers is
  'The one win-back offer per account shown in the cancel dialog, and whether it was taken. Server-written only (migration 124).';

alter table public.retention_offers enable row level security;
revoke all on table public.retention_offers from anon, authenticated;
grant select, insert, update, delete on table public.retention_offers to service_role;
