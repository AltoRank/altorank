// ---------------------------------------------------------------------------
// The one win-back offer, between the cancel reason and the confirmation
// ---------------------------------------------------------------------------
//
// One offer per account, ever (migration 124, `retention_offers`), whether it
// was taken or not:
//
//   trialing   seven more trial days, free: the trial's end moves, nothing
//              is charged until the new date
//   active     the Stripe coupon named by STRIPE_WINBACK_COUPON, applied to
//              the subscription. What it is worth is read from the coupon
//              Stripe returns, never from a number written here, so changing
//              the offer is a change in Stripe and not a deploy.
//
// One plain sentence and one button each way. Declining goes straight on to
// the confirmation, so cancelling is never more than one extra click. No
// countdown, no "are you sure": the offer is stated once, and either answer
// is fine.
//
// Pure: no Stripe, no database. The actions live in app/actions/retention.ts.

export const WINBACK_TRIAL_DAYS = 7;

export type WinbackKind = "trial_extension" | "discount";

/** What the dialog shows. Everything it says comes from here. */
export type WinbackOffer =
  | { kind: "trial_extension"; days: number; trialEndsAt: string; newTrialEndsAt: string }
  | { kind: "discount"; couponId: string; description: string };

/** The slice of a Stripe coupon the description reads. */
export type CouponLike = {
  valid?: boolean | null;
  percent_off?: number | null;
  amount_off?: number | null;
  currency?: string | null;
  duration?: "once" | "repeating" | "forever" | string | null;
  duration_in_months?: number | null;
};

/** The new trial end: the current one plus the offered days. */
export function extendedTrialEnd(trialEndsAt: string | Date, days: number = WINBACK_TRIAL_DAYS): Date {
  const from = typeof trialEndsAt === "string" ? new Date(trialEndsAt) : trialEndsAt;
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}

function money(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}

/**
 * "30% off your next 3 invoices", "€20 off your next invoice", "25% off for
 * as long as you keep the plan". Null for a coupon that cannot be described
 * honestly - not valid any more, or worth nothing - so the offer is skipped
 * rather than shown with a guess.
 */
export function describeCoupon(c: CouponLike | null | undefined): string | null {
  if (!c || c.valid === false) return null;
  let off: string;
  if (typeof c.percent_off === "number" && c.percent_off > 0) {
    off = `${Number.isInteger(c.percent_off) ? c.percent_off : c.percent_off.toFixed(1)}% off`;
  } else if (typeof c.amount_off === "number" && c.amount_off > 0 && c.currency) {
    off = `${money(c.amount_off, c.currency)} off`;
  } else {
    return null;
  }
  switch (c.duration) {
    case "once":
      return `${off} your next invoice`;
    case "repeating": {
      const n = c.duration_in_months;
      if (!n || n < 1) return null;
      return n === 1 ? `${off} your next month` : `${off} for the next ${n} months`;
    }
    case "forever":
      return `${off} for as long as you keep the plan`;
    default:
      return null;
  }
}

function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/** The one sentence the offer step says. */
export function offerSentence(offer: WinbackOffer): string {
  if (offer.kind === "trial_extension") {
    return `Want ${offer.days} more days to try it? Your trial would end on ${longDate(offer.newTrialEndsAt)} instead, and nothing is charged before then.`;
  }
  return `Stay, and get ${offer.description}.`;
}

/** The accept button: what the click does. */
export function acceptLabel(offer: WinbackOffer): string {
  return offer.kind === "trial_extension" ? `Add ${offer.days} days to my trial` : "Keep my plan with the discount";
}

/** The other button. It goes to the existing confirmation, nothing else. */
export const DECLINE_LABEL = "No thanks, continue cancelling";
