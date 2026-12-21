// ---------------------------------------------------------------------------
// A trial that was not delivered is not charged
// ---------------------------------------------------------------------------
//
// The offer says what the trial week holds (./trial-offer.ts) and a week
// that came up short was a warning in the operations log: nothing stood
// between it and the first charge. A trial could write nothing for seven days
// and the card was charged all the same.
//
// Now the first charge waits for the articles. While a trial has fewer new
// articles than TRIAL_GUARANTEE_ARTICLES, its end moves by a week, and the
// person is told why. Asked twice:
//
//   three days out   Stripe's `trial_will_end`, in the webhook, before the
//                    "your card is charged" reminder goes out. An extended
//                    trial gets the reminder again before its new end.
//   every day        /api/cron/trial-guarantee, for the event that never
//                    arrived or an extension Stripe refused
//
// Counted from the articles the trial wrote, not from the calendar: an entry
// that was planned and never drafted is not an article. The one written
// before the trial does not count either: it was free without a card.
//
// The owner's own choices are not our shortfall. A site whose automatic
// writing is off, which is paused, or whose pace is 0 is promised nothing,
// and a lower pace lowers the number. A cancelled trial is about to end
// without a charge and is left alone.
//
// No table: the state is Stripe's. The trial's end is what moves, the
// extensions are counted in the subscription's metadata, and the idempotency
// key is the end being moved, so the webhook and the job asking at the same
// moment extend once. Shopify runs its own trials (accounts.billing_provider)
// and they cannot be moved from here.

import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GUARANTEE_EXTENSION_DAYS, TRIAL_GUARANTEE_ARTICLES } from "@/lib/content/pace";
import { notifyTrialGuaranteeExtended } from "@/lib/email/lifecycle";
import { recordEvent } from "@/lib/observability/record";
import { describe as describeError } from "@/lib/observability/event";
import { getStripe, intervalForSubscription, planChargeLabel, planForPriceId, PLAN_LABELS, type PlanTier } from "@/lib/stripe";

const DAY_MS = 86_400_000;

/** How close to its end a trial is looked at: when Stripe's reminder comes. */
export const GUARANTEE_WINDOW_DAYS = 3;

/** An article with text a person can read, whatever happened to it since. */
const WRITTEN_STATUSES = ["review", "approved", "scheduled", "live"];

export interface GuaranteeSite {
  id: string;
  auto_generate?: boolean | null;
  status?: string | null;
  auto_generate_weekly_limit?: number | null;
}

/** What one site is promised: 0 when its owner has stopped the writing. */
function promisedTo(site: GuaranteeSite): number {
  if (site.auto_generate === false || site.status === "paused") return 0;
  const pace = site.auto_generate_weekly_limit;
  if (pace === null || pace === undefined) return TRIAL_GUARANTEE_ARTICLES;
  return Math.max(0, Math.min(TRIAL_GUARANTEE_ARTICLES, Math.floor(pace)));
}

/**
 * The articles the trial must hold before its first charge. The offer is made
 * about a site, so an account with several is held to its most promising one,
 * not to the sum: a site added on the last day is not a broken promise.
 */
export function guaranteedArticles(sites: readonly GuaranteeSite[]): number {
  return sites.reduce((most, site) => Math.max(most, promisedTo(site)), 0);
}

export type GuaranteeOutcome =
  | { extended: false; reason: "not-trialing" | "ending-anyway" | "not-due" | "nothing-promised" | "delivered"; written?: number; wants?: number }
  | { extended: true; written: number; wants: number; endsAt: string; extensions: number };

/** A trial set to end at or before its first charge. */
function endsBeforeCharge(sub: Stripe.Subscription): boolean {
  return Boolean(sub.cancel_at_period_end || (sub.cancel_at != null && sub.trial_end != null && sub.cancel_at <= sub.trial_end));
}

/**
 * Move this trial's first charge when it is due soon and the articles are not
 * there. Throws when it cannot tell or cannot act, so the webhook answers 500
 * and Stripe asks again: a charge must not go ahead on a failed read.
 */
export async function honourTrialGuarantee(
  supabase: SupabaseClient,
  input: { accountId: string; sub: Stripe.Subscription; plan?: string | null; now?: Date },
): Promise<GuaranteeOutcome> {
  const { accountId, sub } = input;
  const now = input.now ?? new Date();
  if (sub.status !== "trialing" || !sub.trial_end || sub.trial_end * 1000 <= now.getTime()) return { extended: false, reason: "not-trialing" };
  if (endsBeforeCharge(sub)) return { extended: false, reason: "ending-anyway" };
  // An hour's slack: the event is raised three days out, give or take.
  if (sub.trial_end * 1000 - now.getTime() > GUARANTEE_WINDOW_DAYS * DAY_MS + 3_600_000) return { extended: false, reason: "not-due" };

  const { data: sites, error: sitesError } = await supabase
    .from("workspaces")
    .select("id, auto_generate, status, auto_generate_weekly_limit")
    .eq("account_id", accountId);
  if (sitesError) throw new Error(`trial guarantee: could not read the account's sites (${sitesError.message})`);
  const rows = (sites ?? []) as GuaranteeSite[];
  const wants = guaranteedArticles(rows);
  if (wants === 0) return { extended: false, reason: "nothing-promised" };

  const startedAt = new Date((sub.trial_start ?? sub.start_date) * 1000).toISOString();
  const { data: articles, error: articlesError } = await supabase
    .from("articles")
    .select("id")
    .in("workspace_id", rows.map((r) => r.id))
    .in("status", WRITTEN_STATUSES)
    .gt("word_count", 0)
    .gte("created_at", startedAt)
    .limit(wants);
  if (articlesError) throw new Error(`trial guarantee: could not count the trial's articles (${articlesError.message})`);
  const written = (articles ?? []).length;
  if (written >= wants) return { extended: false, reason: "delivered", written, wants };

  const newEnd = sub.trial_end + (GUARANTEE_EXTENSION_DAYS * DAY_MS) / 1000;
  const endsAt = new Date(newEnd * 1000).toISOString();
  const extensions = (Number(sub.metadata?.guarantee_extensions) || 0) + 1;
  await getStripe().subscriptions.update(
    sub.id,
    { trial_end: newEnd, proration_behavior: "none", metadata: { guarantee_extensions: String(extensions) } },
    { idempotencyKey: `trial-guarantee:${sub.id}:${sub.trial_end}` },
  );

  // Stripe has moved the charge; everything below is telling people. The
  // webhook writes the same date from Stripe's own event.
  const { error: rowError } = await supabase.from("accounts").update({ trial_ends_at: endsAt }).eq("id", accountId);
  if (rowError) console.error(`[trial guarantee] account row not updated, the webhook will: ${rowError.message}`);

  await recordEvent(
    {
      // Once is a slow week. Twice is a site we cannot write for.
      level: extensions > 1 ? "error" : "warn",
      source: "billing.trial-guarantee",
      message: `Trial wrote ${written} of the ${wants} articles it guarantees; the first charge moved to ${endsAt.slice(0, 10)} (extension ${extensions}). Someone should look at why this site is not being written for.`,
      accountId,
      workspaceId: rows.length === 1 ? rows[0].id : null,
      context: { written, wants, extensions, endsAt },
    },
    supabase,
  );

  const plan = (planForPriceId(sub.items?.data?.[0]?.price?.id) ?? input.plan ?? "starter") as PlanTier;
  try {
    await notifyTrialGuaranteeExtended(
      supabase,
      accountId,
      { planLabel: PLAN_LABELS[plan] ?? plan, planPrice: planChargeLabel(plan, intervalForSubscription(sub)), endsAt, days: GUARANTEE_EXTENSION_DAYS, written, wants },
      sub.id,
    );
  } catch (err) {
    console.error(`[trial guarantee] email: ${describeError(err)}`);
  }
  return { extended: true, written, wants, endsAt, extensions };
}

export interface GuaranteeSweep {
  checked: number;
  extended: number;
  results: Array<{ accountId: string; status: "ok" | "error"; error?: string }>;
}

/** Every Stripe trial about to be charged, one by one: one failure does not stop the rest. */
export async function sweepTrialGuarantee(supabase: SupabaseClient, now: Date = new Date()): Promise<GuaranteeSweep> {
  const { data, error } = await supabase
    .from("accounts")
    .select("id, plan, stripe_subscription_id, billing_provider")
    .eq("plan_status", "trialing")
    .not("stripe_subscription_id", "is", null)
    .lte("trial_ends_at", new Date(now.getTime() + GUARANTEE_WINDOW_DAYS * DAY_MS).toISOString())
    .order("trial_ends_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(`could not list the trials about to end (${error.message})`);

  const sweep: GuaranteeSweep = { checked: 0, extended: 0, results: [] };
  for (const row of (data ?? []) as Array<{ id: string; plan: string | null; stripe_subscription_id: string; billing_provider: string | null }>) {
    if (row.billing_provider === "shopify") continue;
    sweep.checked++;
    try {
      const sub = await getStripe().subscriptions.retrieve(row.stripe_subscription_id);
      const out = await honourTrialGuarantee(supabase, { accountId: row.id, sub, plan: row.plan, now });
      if (out.extended) sweep.extended++;
      sweep.results.push({ accountId: row.id, status: "ok" });
    } catch (err) {
      sweep.results.push({ accountId: row.id, status: "error", error: describeError(err) });
    }
  }
  return sweep;
}
