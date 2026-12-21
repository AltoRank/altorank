// ---------------------------------------------------------------------------
// Plans, cancellations and failed charges, for the operator's Billing page
// ---------------------------------------------------------------------------
//
// Counts of rows the product already writes:
//
//   accounts               the plan and status Stripe's webhook mirrored, when
//                          a trial ends, when a plan is set to end, and when a
//                          charge last failed
//   cancellation_feedback  the reason picked in the cancel dialog, written
//                          before Stripe is asked (app/actions/retention.ts)
//   retention_offers       the one win-back offer per account, and its answer
//   system_events          `billing.payment_failed`, and the `first_payment`
//                          step
//
// No amounts: what was charged is Stripe's to say, and nothing here stores
// it. Pure: the page reads the rows, this counts them.

import { CANCEL_REASONS, type CancelReason } from "@/lib/billing/cancellation";
import { PLAN_LABELS, type PlanTier } from "@/lib/stripe";

export interface BillingAccount {
  id: string;
  name: string | null;
  plan: string | null;
  plan_status: string | null;
  trial_ends_at: string | null;
  cancels_at: string | null;
  payment_failed_at: string | null;
}

export const PLAN_TIERS = Object.keys(PLAN_LABELS) as PlanTier[];
const isTier = (plan: string | null): plan is PlanTier => (PLAN_TIERS as string[]).includes(plan ?? "");

/** Where an account stands with us. Anything Stripe never mirrored a live plan onto is "none". */
export const STANDINGS = ["trialing", "active", "past_due", "none"] as const;
export type Standing = (typeof STANDINGS)[number];
export const STANDING_LABEL: Record<Standing, string> = {
  trialing: "In the 7-day trial",
  active: "Paying",
  past_due: "Charge failing",
  none: "No plan",
};

export function standing(account: Pick<BillingAccount, "plan" | "plan_status">): Standing {
  const status = account.plan_status;
  if (!isTier(account.plan)) return "none";
  return status === "trialing" || status === "active" || status === "past_due" ? status : "none";
}

/** Accounts per standing and plan. Every standing is a row, at 0 too, and the rows add up to the accounts. */
export function planRows(accounts: BillingAccount[]) {
  return STANDINGS.map((s) => {
    const group = accounts.filter((a) => standing(a) === s);
    const byPlan = Object.fromEntries(PLAN_TIERS.map((tier) => [tier, s === "none" ? 0 : group.filter((a) => a.plan === tier).length])) as Record<PlanTier, number>;
    return { standing: s, label: STANDING_LABEL[s], total: group.length, byPlan };
  });
}

/** Trials still running, soonest to end first, with whether the account already asked to leave. */
export function trialsEnding(accounts: BillingAccount[], now: Date) {
  return accounts
    .filter((a) => standing(a) === "trialing" && a.trial_ends_at && Date.parse(a.trial_ends_at) >= now.getTime())
    .sort((a, b) => (a.trial_ends_at as string).localeCompare(b.trial_ends_at as string))
    .map((a) => ({
      id: a.id,
      name: a.name,
      plan: a.plan as PlanTier,
      endsAt: a.trial_ends_at as string,
      daysLeft: Math.ceil((Date.parse(a.trial_ends_at as string) - now.getTime()) / 86_400_000),
      leaving: Boolean(a.cancels_at),
    }));
}

export interface CancellationRow {
  account_id: string;
  reason: string;
  detail: string | null;
  plan: string | null;
  created_at: string;
}

/**
 * How often each reason was picked, in the dialog's own order; every reason
 * is listed, at 0 too. A reason is written before Stripe is asked, so an
 * account that tried twice is counted once, under its latest pick.
 */
export function cancellationReasonRows(rows: CancellationRow[]) {
  const latest = new Map<string, CancellationRow>();
  for (const row of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))) latest.set(row.account_id, row);
  const picks = [...latest.values()];
  return CANCEL_REASONS.map(({ id, label }) => ({
    reason: id as CancelReason,
    label,
    accounts: picks.filter((p) => p.reason === id).length,
    share: picks.length ? picks.filter((p) => p.reason === id).length / picks.length : null,
  }));
}

export interface OfferRow {
  kind: string;
  outcome: string;
}

export const OFFER_KINDS = ["trial_extension", "discount"] as const;
export const OFFER_LABEL: Record<(typeof OFFER_KINDS)[number], string> = {
  trial_extension: "A longer trial",
  discount: "A discount",
};

/** The win-back offer in the cancel dialog: shown, taken, and the share taken. Both kinds are listed. */
export function offerRows(rows: OfferRow[]) {
  return OFFER_KINDS.map((kind) => {
    const shown = rows.filter((r) => r.kind === kind);
    const accepted = shown.filter((r) => r.outcome === "accepted").length;
    return { kind, label: OFFER_LABEL[kind], shown: shown.length, accepted, share: shown.length ? accepted / shown.length : null };
  });
}

/** How many of these happened at or after `since` (an ISO time); all of them when `since` is null. */
export function countSince(times: string[], since: string | null): number {
  return since ? times.filter((t) => t >= since).length : times.length;
}

export const planName = (plan: string | null): string => (isTier(plan) ? PLAN_LABELS[plan] : "—");
