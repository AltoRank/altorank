"use server";

import { revalidatePath } from "next/cache";
import { requireAuth } from "@/lib/auth/require-auth";
import { createClient } from "@/lib/supabase/server";
import type Stripe from "stripe";
import {
  billingEnabled,
  getStripe,
  winbackCouponId,
  intervalForSubscription,
  planChargeLabel,
  PLAN_LABELS,
  type PlanTier,
} from "@/lib/stripe";
import { isPauseMonths, pausedUntil, resumesAtUnix } from "@/lib/billing/pause";
import { endStripePauseEarly, resumePausedWorkspaces } from "@/lib/billing/resume";
import { validateCancellation } from "@/lib/billing/cancellation";
import { billingFailure, type BillingOutcome } from "@/lib/billing/failure";
import { createServiceClient } from "@/lib/supabase/server";
import { notifyAccountPaused, notifyTrialExtended, notifyWinbackDiscount } from "@/lib/email/lifecycle";
import { describeCoupon, extendedTrialEnd, WINBACK_TRIAL_DAYS, type WinbackKind, type WinbackOffer } from "@/lib/billing/winback";
import { invoicePendingCharges } from "@/lib/billing/invoice-pending";
import { recordEvent } from "@/lib/observability/record";

// `accounts.cancels_at` is a billing column. Migration 072 guards it with a
// trigger that raises 42501 for any signed-in user - owner included - because
// the only thing that legitimately sets it is the subscription state at
// Stripe. These two actions have just told Stripe, so the write is made as
// AltoRank (service role), after the owner check above has already passed.
// Through the cookie client it is refused, and Cancel plan / Keep plan fail
// with "could not be saved" every time.

// Pause, resume, cancel, keep. Owner only, like checkout and the portal:
// these change what the account pays. Each one writes our own rows first and
// tells Stripe second, so a Stripe failure leaves a visible, resumable state
// rather than a silent disagreement.
//
// All four return a result rather than throwing: Next.js digests a thrown
// server-action message in production, so a refused pause or cancellation
// reached the person as a hex string. See lib/billing/failure.ts.

async function ownerAccount() {
  const { accountId, user } = await requireAuth(["owner"]);
  const supabase = await createClient();
  const { data: account } = await supabase
    .from("accounts")
    .select("id, name, plan, plan_status, stripe_customer_id, stripe_subscription_id, current_period_end, trial_ends_at")
    .eq("id", accountId)
    .single();
  if (!account) throw new Error("No account found.");
  return { supabase, account, user };
}

/** Why a trial has no pause. Shown on the card too (retention-card.tsx). */
const TRIAL_PAUSE_MESSAGE =
  "A trial cannot be paused: nothing has been charged yet. Cancel the trial before it ends and nothing will be.";

/**
 * Pause for 1, 2 or 3 months. Every workspace on the account goes to
 * `paused` with the same end date, which stops the generate, analyze and
 * site-pages crons. With a subscription, Stripe stops collecting until the
 * same date (`pause_collection`, invoices voided rather than accumulated).
 */
export async function pauseAccount(months: unknown): Promise<BillingOutcome<{ pausedUntil: string }>> {
  if (!isPauseMonths(months)) return { ok: false, error: "Choose 1, 2 or 3 months." };
  const { supabase, account } = await ownerAccount();
  // Nothing has been charged during a trial, so there is no billing to pause,
  // and what Stripe does with the trial's first invoice under a voiding pause
  // is not something to find out on a customer. Cancelling the trial is the
  // way to stop before the first charge.
  if (account.plan_status === "trialing") return { ok: false, error: TRIAL_PAUSE_MESSAGE };
  const until = pausedUntil(new Date(), months);

  // The month's overage, billed before the pause: it waits for the next
  // renewal invoice, which the pause voids, so it used to be voided with the
  // fee. First, so a refusal here has changed nothing.
  if (billingEnabled && account.stripe_subscription_id && account.stripe_customer_id) {
    try {
      await invoicePendingCharges(getStripe(), account.stripe_customer_id as string, {
        subscriptionId: account.stripe_subscription_id as string,
      });
    } catch (err) {
      return billingFailure(err, "The pause could not be started");
    }
  }

  const { data: paused, error } = await supabase
    .from("workspaces")
    .update({ status: "paused", paused_until: until })
    .eq("account_id", account.id)
    .neq("status", "paused")
    .select("id");
  if (error) return billingFailure(error, "The workspaces could not be paused");

  if (billingEnabled && account.stripe_subscription_id) {
    try {
      await getStripe().subscriptions.update(account.stripe_subscription_id, {
        pause_collection: { behavior: "void", resumes_at: resumesAtUnix(until) },
      });
    } catch (err) {
      // The rows are already paused, so writing stopped; only the billing half
      // failed, and saying "paused" would be a claim about money we did not
      // make. Named as the half that did not happen, with the state that did.
      console.error("[billing] pause: Stripe refused", err);
      return {
        ok: false,
        error:
          "Writing is paused for every workspace, but billing could not be paused with it — you may still be charged for the next renewal. Try again in a moment, or email hello@altorank.co.",
      };
    }
  }

  // Confirm it, in writing, with the date. A pause is the one retention
  // choice that ends by itself - here and at Stripe - so the customer needs
  // the date somewhere they will still have it in two months. The reminder
  // before that date comes from the generate cron.
  //
  // Never fatal: the pause is already written on both sides.
  try {
    await notifyAccountPaused(createServiceClient(), account.id, {
      accountName: (account.name as string | null) ?? null,
      pausedUntil: until,
      workspaceCount: (paused ?? []).length,
    });
  } catch (err) {
    console.error(`[pause] confirmation email: ${err instanceof Error ? err.message : err}`);
  }

  revalidatePath("/settings/billing");
  revalidatePath("/dashboard");
  return { ok: true, pausedUntil: until };
}

/**
 * Resume. Only workspaces this pause set are touched: a row paused by hand
 * (`paused_until` null) stays as its owner left it. Resumed sites go back to
 * publishing; a site that was still in setup would also have been in setup
 * when it was paused, and `on` is what activation would set.
 *
 * The same write the generate cron makes on its own once `paused_until` has
 * passed, and the webhook makes when Stripe reports the pause lifted
 * (lib/billing/resume.ts). This button is for ending the pause early.
 */
export async function resumeAccount(): Promise<BillingOutcome> {
  const { supabase, account } = await ownerAccount();

  try {
    await resumePausedWorkspaces(supabase, account.id);
  } catch (err) {
    return billingFailure(err, "The workspaces could not be resumed");
  }

  if (billingEnabled && account.stripe_subscription_id) {
    try {
      // Bills the renewal the pause voided, when one fell inside it: resuming
      // early must not keep a period free that the pause only covered in part.
      await endStripePauseEarly(getStripe(), account.stripe_subscription_id);
    } catch (err) {
      // Writing is back either way; Stripe resumes on `resumes_at` by itself,
      // and the generate cron lifts the rows again if it has to
      // (lib/billing/resume.ts). Worth saying, not worth undoing.
      console.error("[billing] resume: Stripe refused", err);
      return {
        ok: false,
        error:
          "Writing has resumed for every workspace, but billing could not be restarted with it. It restarts on its own at the end of the pause; email hello@altorank.co if the plan still looks paused tomorrow.",
      };
    }
  }

  revalidatePath("/settings/billing");
  revalidatePath("/dashboard");
  return { ok: true };
}

/**
 * Cancel at period end, after the survey - or at once for an account whose
 * renewal is failing (see below). The feedback row is written first
 * and stays even if Stripe refuses; the subscription is then told to stop
 * renewing and `accounts.cancels_at` records the date the page has to state.
 * Nothing about the workspaces changes: access continues to that date, and
 * the articles stay readable and exportable afterwards.
 */
export async function cancelPlan(answers: {
  reason: string;
  detail?: string;
}): Promise<BillingOutcome<{ cancelsAt: string | null; endedNow?: boolean }>> {
  const v = validateCancellation(answers);
  if (!v.ok) return { ok: false, error: v.error };
  const { supabase, account, user } = await ownerAccount();

  if (!account.stripe_subscription_id) {
    return { ok: false, error: "There is no active subscription to cancel." };
  }

  // The reason is written before Stripe is told, so the one thing a
  // cancellation teaches us survives a Stripe refusal. `completed_at` records
  // whether the cancellation the reason belongs to actually went through, so
  // a retry does not read as two people leaving.
  const { data: feedback, error: fbError } = await supabase
    .from("cancellation_feedback")
    .insert({
      account_id: account.id,
      user_id: user.id,
      reason: v.reason,
      detail: v.detail,
      plan: account.plan,
    })
    .select("id")
    .single();
  if (fbError) return billingFailure(fbError, "The cancellation could not be recorded");
  // For the operator's log as well as the feedback table: a trial that
  // cancels is the moment to ask why, and nothing surfaced it.
  await recordEvent({
    level: "warn",
    source: "billing.cancel",
    message: `${account.plan_status === "trialing" ? "A trial" : "A plan"} was cancelled: ${v.reason}.`,
    accountId: account.id,
    context: { planStatus: account.plan_status ?? null, plan: account.plan ?? null },
  });

  // A renewal that is failing (the Billing page shows the dunning card): the
  // plan ends now rather than at the period end. Ending it at the period end
  // would leave Stripe retrying the failed invoice meanwhile, so "cancel"
  // could still end in a charge; cancelling the subscription stops automatic
  // collection of its open invoices. No offer is made to an account in this
  // state (winbackEligibility).
  if (endsNow(account.plan_status)) {
    if (billingEnabled) {
      try {
        await getStripe().subscriptions.cancel(account.stripe_subscription_id as string);
      } catch (err) {
        console.error(`[billing] cancel (past due): Stripe refused (feedback ${feedback?.id})`, err);
        return {
          ok: false,
          error:
            "Your plan has not been cancelled — the payment provider did not accept the change. Try again in a moment, or email hello@altorank.co.",
        };
      }
    }
    // What `customer.subscription.deleted` writes, written now so the page
    // the person is looking at stops asking for a card. The webhook writes
    // the same values when it arrives.
    const { error } = await createServiceClient()
      .from("accounts")
      .update({ plan_status: "canceled", cancels_at: null, payment_failed_at: null })
      .eq("id", account.id);
    if (error) console.error(`[billing] cancel (past due): row not updated, the webhook will (${error.message})`);
    revalidatePath("/settings/billing");
    revalidatePath("/dashboard");
    return { ok: true, cancelsAt: null, endedNow: true };
  }

  let cancelsAt: string | null = account.current_period_end ?? null;
  if (billingEnabled) {
    try {
      const sub = await getStripe().subscriptions.update(account.stripe_subscription_id, {
        cancel_at_period_end: true,
      });
      if (sub.cancel_at) cancelsAt = new Date(sub.cancel_at * 1000).toISOString();
    } catch (err) {
      // Nothing has changed: the subscription still renews. The survey row
      // stays - the answer is worth keeping - but it is not a cancellation,
      // and the page must not say it was.
      console.error(`[billing] cancel: Stripe refused (feedback ${feedback?.id})`, err);
      return {
        ok: false,
        error:
          "Your plan has not been cancelled — the payment provider did not accept the change, and it will renew as before. Nothing else is affected. Try again in a moment, or email hello@altorank.co.",
      };
    }
  }

  const { error } = await createServiceClient().from("accounts").update({ cancels_at: cancelsAt }).eq("id", account.id);
  if (error) return billingFailure(error, "The cancellation date could not be saved");

  revalidatePath("/settings/billing");
  return { ok: true, cancelsAt };
}

/** Undo a pending cancellation. The plan renews as before. */
export async function keepPlan(): Promise<BillingOutcome> {
  const { account } = await ownerAccount();
  if (billingEnabled && account.stripe_subscription_id) {
    try {
      await getStripe().subscriptions.update(account.stripe_subscription_id, { cancel_at_period_end: false });
    } catch (err) {
      // Stripe still holds the cancellation, so clearing `cancels_at` here
      // would hide a plan that really is ending.
      return billingFailure(err, "The cancellation could not be undone");
    }
  }
  const { error } = await createServiceClient().from("accounts").update({ cancels_at: null }).eq("id", account.id);
  if (error) return billingFailure(error, "The cancellation could not be undone");
  revalidatePath("/settings/billing");
  return { ok: true };
}

/** A failing renewal: cancel ends the plan now, and no offer is made. */
function endsNow(status: unknown): boolean {
  return status === "past_due" || status === "unpaid";
}

// ---------------------------------------------------------------------------
// The win-back offer (lib/billing/winback.ts)
// ---------------------------------------------------------------------------
//
// Asked for when the dialog leaves the reason step, so Stripe is read only
// when someone is actually cancelling, and decided again on accept from
// Stripe's state, never from what the browser sends. The record
// (`retention_offers`, migration 124) is server-only, written through the
// service role after the owner check, like the billing columns.
//
// Every failure here is a skipped offer, never a blocked cancel: no table, no
// coupon, Stripe down - the dialog goes straight to the confirmation.

const UNIQUE_VIOLATION = "23505";

type OwnerAccount = Awaited<ReturnType<typeof ownerAccount>>["account"];

/** The offer this account may still be made, with the subscription it was read from. */
async function winbackEligibility(
  account: OwnerAccount,
): Promise<{ offer: WinbackOffer; sub: Stripe.Subscription } | null> {
  if (!billingEnabled || !account.stripe_subscription_id) return null;
  if (account.plan_status !== "trialing" && account.plan_status !== "active") return null;

  const { data: prior, error } = await createServiceClient()
    .from("retention_offers")
    .select("account_id")
    .eq("account_id", account.id)
    .maybeSingle();
  // Unreadable is treated as used: an offer that may already have been taken
  // is not made again on a guess.
  if (error) {
    console.error(`[winback] could not read the offer record: ${error.message}`);
    return null;
  }
  if (prior) return null;

  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(account.stripe_subscription_id as string);

  if (sub.status === "trialing") {
    if (!sub.trial_end || sub.trial_end * 1000 <= Date.now()) return null;
    const ends = new Date(sub.trial_end * 1000);
    return {
      sub,
      offer: {
        kind: "trial_extension",
        days: WINBACK_TRIAL_DAYS,
        trialEndsAt: ends.toISOString(),
        newTrialEndsAt: extendedTrialEnd(ends).toISOString(),
      },
    };
  }

  if (sub.status !== "active") return null;
  // A paused subscription has its own way back (Resume), and one that already
  // carries a discount would lose it: `discounts` replaces, it does not add.
  if (sub.pause_collection) return null;
  const existing = (sub as unknown as { discounts?: unknown[]; discount?: unknown }).discounts ?? [];
  if (existing.length > 0 || (sub as unknown as { discount?: unknown }).discount) return null;

  const couponId = winbackCouponId();
  if (!couponId) return null;
  const coupon = await stripe.coupons.retrieve(couponId);
  // An amount coupon in another currency would be refused on apply.
  if (coupon.amount_off && coupon.currency && sub.currency && coupon.currency !== sub.currency) return null;
  const description = describeCoupon(coupon);
  if (!description) return null;
  return { sub, offer: { kind: "discount", couponId: coupon.id, description } };
}

/**
 * The offer for the cancel dialog's middle step, or null to go straight to
 * the confirmation. Never fails: a failure is a skipped offer.
 */
export async function getWinbackOffer(): Promise<WinbackOffer | null> {
  try {
    const { account } = await ownerAccount();
    return (await winbackEligibility(account))?.offer ?? null;
  } catch (err) {
    console.error(`[winback] offer skipped: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

function isWinbackKind(k: unknown): k is WinbackKind {
  return k === "trial_extension" || k === "discount";
}

/** Clears a scheduled end, whichever way it was set. */
function clearScheduledCancel(sub: Stripe.Subscription): Stripe.SubscriptionUpdateParams {
  if (sub.cancel_at_period_end) return { cancel_at_period_end: false };
  if (sub.cancel_at) return { cancel_at: "" };
  return {};
}

/**
 * Take the offer. The record is claimed first - its primary key is the
 * "once" - then Stripe is told; if Stripe refuses, the claim is removed so
 * the offer is still there to take, and nothing has changed.
 */
export async function acceptWinbackOffer(
  kind: unknown,
): Promise<BillingOutcome<{ kind: WinbackKind; trialEndsAt?: string; description?: string }>> {
  if (!isWinbackKind(kind)) return { ok: false, error: "That offer does not exist." };
  const { account, user } = await ownerAccount();

  let eligible: Awaited<ReturnType<typeof winbackEligibility>>;
  try {
    eligible = await winbackEligibility(account);
  } catch (err) {
    return billingFailure(err, "The offer could not be applied");
  }
  if (!eligible || eligible.offer.kind !== kind) {
    return { ok: false, error: "This offer is no longer available. Nothing has changed." };
  }
  const { offer, sub } = eligible;
  const db = createServiceClient();

  const { error: claimError } = await db.from("retention_offers").insert({
    account_id: account.id,
    kind: offer.kind,
    outcome: "accepted",
    coupon_id: offer.kind === "discount" ? offer.couponId : null,
    subscription_id: sub.id,
    trial_ends_before: offer.kind === "trial_extension" ? offer.trialEndsAt : null,
    trial_ends_after: offer.kind === "trial_extension" ? offer.newTrialEndsAt : null,
    decided_by: user.id,
  });
  if (claimError) {
    if (claimError.code === UNIQUE_VIOLATION) {
      return { ok: false, error: "This offer has already been used on this account. Nothing has changed." };
    }
    return billingFailure(claimError, "The offer could not be applied");
  }

  try {
    if (offer.kind === "trial_extension") {
      await getStripe().subscriptions.update(sub.id, {
        trial_end: Math.floor(Date.parse(offer.newTrialEndsAt) / 1000),
        proration_behavior: "none",
        ...clearScheduledCancel(sub),
      });
    } else {
      await getStripe().subscriptions.update(sub.id, {
        discounts: [{ coupon: offer.couponId }],
        ...clearScheduledCancel(sub),
      });
    }
  } catch (err) {
    const { error: undoError } = await db
      .from("retention_offers")
      .delete()
      .eq("account_id", account.id)
      .eq("outcome", "accepted");
    if (undoError) console.error(`[winback] claim not released after a Stripe refusal: ${undoError.message}`);
    return billingFailure(err, "The offer could not be applied");
  }

  // The webhook writes the same values from Stripe's event; written here too
  // so the page that reloads now shows the new date and no scheduled end.
  const { error: rowError } = await db
    .from("accounts")
    .update({
      cancels_at: null,
      ...(offer.kind === "trial_extension" ? { trial_ends_at: offer.newTrialEndsAt } : {}),
    })
    .eq("id", account.id);
  if (rowError) console.error(`[winback] account row not updated, the webhook will: ${rowError.message}`);

  const tier = ((account.plan as PlanTier | null) ?? "starter") as PlanTier;
  const planLabel = PLAN_LABELS[tier] ?? tier;
  try {
    if (offer.kind === "trial_extension") {
      await notifyTrialExtended(db, account.id, {
        planLabel,
        planPrice: planChargeLabel(tier, intervalForSubscription(sub)),
        endsAt: offer.newTrialEndsAt,
        days: offer.days,
      });
    } else {
      await notifyWinbackDiscount(db, account.id, { planLabel, description: offer.description });
    }
  } catch (err) {
    console.error(`[winback] confirmation email: ${err instanceof Error ? err.message : err}`);
  }

  revalidatePath("/settings/billing");
  revalidatePath("/dashboard");
  return offer.kind === "trial_extension"
    ? { ok: true, kind: offer.kind, trialEndsAt: offer.newTrialEndsAt }
    : { ok: true, kind: offer.kind, description: offer.description };
}

/**
 * Turn the offer down. Recorded so it is not made again; the dialog goes on
 * to the confirmation whatever happens here, so this never fails the cancel.
 */
export async function declineWinbackOffer(kind: unknown): Promise<BillingOutcome> {
  if (!isWinbackKind(kind)) return { ok: true };
  try {
    const { account, user } = await ownerAccount();
    const { error } = await createServiceClient().from("retention_offers").insert({
      account_id: account.id,
      kind,
      outcome: "declined",
      subscription_id: account.stripe_subscription_id ?? null,
      decided_by: user.id,
    });
    if (error && error.code !== UNIQUE_VIOLATION) console.error(`[winback] decline not recorded: ${error.message}`);
  } catch (err) {
    console.error(`[winback] decline not recorded: ${err instanceof Error ? err.message : err}`);
  }
  return { ok: true };
}
