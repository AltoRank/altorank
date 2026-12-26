// ---------------------------------------------------------------------------
// Cancelling: the survey, and what the confirmation has to say
// ---------------------------------------------------------------------------
//
// Three screens at most, in this order: why, one offer, then what happens.
// The survey is required because the answer is the one thing a cancellation
// teaches us. The offer (lib/billing/winback.ts) is made once per account,
// ever - more trial days for a trial, the configured coupon for a paid plan -
// in one sentence with one button each way, and declining goes straight on.
// The confirmation names the consequence in plain terms rather than warning.
// No countdown, no "are you sure" with a sad face.

export const CANCEL_REASONS = [
  { id: "quality", label: "Article quality doesn't meet my standards" },
  { id: "no_results", label: "Not seeing results" },
  { id: "price", label: "Too expensive for what I get" },
  { id: "switched", label: "Switched to another tool" },
  { id: "no_need", label: "Don't need it anymore" },
  { id: "other", label: "Other" },
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number]["id"];

export interface CancellationAnswers {
  reason: string | null | undefined;
  detail?: string | null;
}

export type CancellationValidation =
  | { ok: true; reason: CancelReason; detail: string | null }
  | { ok: false; error: string };

/** A reason is required; "Other" needs a few words so the row means something. */
export function validateCancellation(a: CancellationAnswers): CancellationValidation {
  const reason = CANCEL_REASONS.find((r) => r.id === a.reason)?.id;
  if (!reason) return { ok: false, error: "Pick the reason that fits best." };
  const detail = (a.detail ?? "").trim().slice(0, 2000) || null;
  if (reason === "other" && (!detail || detail.length < 3)) {
    return { ok: false, error: "Say a few words about why, so the answer is useful." };
  }
  return { ok: true, reason, detail };
}

/**
 * The confirmation sentence. It names the date when there is one; when the
 * period end is unknown it says "the end of the current billing period"
 * rather than inventing a day.
 */
export function cancellationSummary(
  periodEnd: string | null | undefined,
  opts: { trial?: boolean; pastDue?: boolean } = {},
): string {
  // A failing renewal ends at once (app/actions/retention.ts, cancelPlan), so
  // the failed invoice is not retried into a charge after a cancel.
  if (opts.pastDue) {
    return "The plan ends now and the failed payment is not retried. Your articles stay readable and exportable.";
  }
  const when = periodEnd
    ? new Date(periodEnd).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
    : "the end of the current billing period";
  // A trial cancelled before its first charge stops drafting at once
  // (lib/billing/trial-hold.ts, trialCancelledReason); reading and exporting
  // carry on, past the date too: an account that has had its trial is not
  // gated (lib/billing/trial.ts). "You keep access" alone would promise the
  // week's drafts.
  if (opts.trial) {
    return `Nothing is charged, and nothing new is drafted from now on. Your trial ends on ${when}. The drafts already written stay yours to read and export.`;
  }
  return `You keep access until ${when}. Your articles stay readable and exportable afterwards.`;
}

/** The cancel button's label: what the click does, and when. */
export function cancelButtonLabel(
  periodEnd: string | null | undefined,
  opts: { trial?: boolean; pastDue?: boolean } = {},
): string {
  if (opts.pastDue) return "Cancel plan — ends now";
  if (opts.trial) return "Cancel trial — drafting stops now";
  return periodEnd
    ? `Cancel plan — writing stops ${new Date(periodEnd).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`
    : "Cancel plan — writing stops at the period end";
}
