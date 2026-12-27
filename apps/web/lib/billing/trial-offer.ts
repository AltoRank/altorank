// ---------------------------------------------------------------------------
// What the trial offer says: what it includes, what it costs, how to stop it
// ---------------------------------------------------------------------------
//
// The price box under the first article sold nothing and frightened people
// (UX audit 2026-10-12, #6): no plan name, no list of what the trial opens,
// no "€0 today", a Monthly tile that looked more like the button than the
// button did, and "Cancel from Billing before the trial ends to avoid the
// renewal charge" - the first charge is not a renewal, and Billing is inside
// the dashboard the gate blocked.
//
// Every sentence here is checked against the code that makes it true:
//
//   the price            PLAN_PRICES / PLAN_YEARLY_PRICES (lib/stripe.ts);
//                        yearly's saving is computed from the two, not typed
//   €0 today             checkout adds TRIAL_DAYS of trial to an account that
//                        never had one (app/actions/billing.ts, trialEligible),
//                        and the gate is shown only to those accounts
//   the date             the trial ends TRIAL_DAYS after checkout
//   the reminder         Stripe's customer.subscription.trial_will_end, three
//                        days out, relayed by the webhook as the `trial_ending`
//                        email in the `billing` category, which cannot be
//                        unsubscribed from (lib/email/categories.ts)
//   the guarantee        lib/billing/trial-guarantee.ts, asked by the webhook
//                        and by a daily job before every first charge
//   cancel from where    Settings > Billing, open during a trial: a trialing
//                        account is past the gate (lib/billing/trial.ts) and
//                        the Billing page offers cancelling to any subscription
//   VAT                  added at checkout only with STRIPE_TAX_ENABLED
//   card required        checkout always takes a card (app/actions/billing.ts)
//   what it includes     PLAN_ARTICLE_LIMITS and the publish gate
//                        (lib/publishing/core.ts refuses anything without an
//                        approval; auto-approve is off unless the owner turns it
//                        on, migration 079)
//
// Pure and client-safe: the gate renders it, the tests read it.

import { PLAN_ARTICLE_LIMITS, PLAN_LABELS, PLAN_PRICES, PLAN_YEARLY_PRICES, TRIAL_DAYS, type BillingInterval, type SelfServePlan } from "@/lib/stripe";
import { GUARANTEE_EXTENSION_DAYS, monthlyFromPace, paceOnActivation, PLAN_DEFAULT_PACE, TRIAL_GUARANTEE_ARTICLES, TRIAL_WEEK_FLOOR } from "@/lib/content/pace";
import { PLAN_WORKSPACE_LIMITS } from "./plan-sites";
import { formatTrialDate } from "./trial";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the server knows about the offer that the screen cannot work out alone. */
export interface TrialOfferFacts {
  /** When a trial started now would end: ISO, from the server's clock. */
  endsAt: string;
  /** Checkout adds VAT (STRIPE_TAX_ENABLED). */
  taxAdded: boolean;
  /** The site's pace today (workspaces.auto_generate_weekly_limit), which the plan may raise when the trial starts. */
  weeklyPace?: number | null;
  /** Solo is on sale here (lib/stripe.ts soloOnSale), so the offer may name it. */
  solo?: boolean;
}

/** The facts for a trial started at `now`. */
export function trialOfferFacts(now: Date, taxAdded: boolean, weeklyPace?: number | null, solo = false): TrialOfferFacts {
  return { endsAt: new Date(now.getTime() + TRIAL_DAYS * DAY_MS).toISOString(), taxAdded, ...(weeklyPace === undefined ? {} : { weeklyPace }), ...(solo ? { solo } : {}) };
}

/**
 * The pace a site writes at once the trial has started: what activation
 * raises it to (lib/billing/activate-checkout.ts, `paceOnActivation`), or the
 * number its owner already set. 0 is a site its owner paused.
 */
export function paceInTrial(weeklyPace: number | null | undefined, plan: SelfServePlan = "starter"): number {
  return Math.max(0, Math.floor(paceOnActivation(weeklyPace, plan) ?? weeklyPace ?? 0));
}

/**
 * How many articles the trial writes, in the box that asks for the card.
 *
 * The offer named two topics and "Up to 100 articles a month" under a fold,
 * and never said what the week being bought holds (2026-12-11). The week's
 * number is the one the trial start is held to (TRIAL_WEEK_FLOOR, checked
 * after checkout); "up to", because each article still needs a search worth
 * writing for. Null for a site whose pace is 0.
 */
export function trialWeekLine(weeklyPace: number | null | undefined, plan: SelfServePlan = "starter"): string | null {
  const after = paceInTrial(weeklyPace, plan);
  if (after <= 0) return null;
  const week = Math.min(TRIAL_WEEK_FLOOR, after);
  const first = `In your trial week: up to ${week} ${week === 1 ? "article" : "articles"}${week === TRIAL_WEEK_FLOOR ? ", one a day" : ""}.`;
  return `${first} After that, up to ${after} a week, or the pace you set.`;
}

/**
 * What happens when the week is not written: the first charge moves
 * (lib/billing/trial-guarantee.ts, asked three days before every charge). The
 * number is the one that check uses, a lower pace included; without a pace to
 * read, the exception is said instead.
 */
export function trialGuaranteeLine(weeklyPace?: number | null, plan: SelfServePlan = "starter"): string {
  const pace = weeklyPace === undefined ? null : paceInTrial(weeklyPace, plan);
  const number = Math.min(TRIAL_GUARANTEE_ARTICLES, pace === null || pace <= 0 ? PLAN_DEFAULT_PACE[plan] : pace);
  const slower = pace === null ? " (or your own weekly number, if you set it lower)" : "";
  return `If we write fewer than ${number} new ${number === 1 ? "article" : "articles"} in your trial${slower}, we add ${GUARANTEE_EXTENSION_DAYS} more free days before any charge.`;
}

/** That the trial's topics are already checked, when they are: counted, never rounded up. Null for too few to say. */
export function readyTopicsLine(ready: number): string | null {
  return ready > NEXT_ARTICLES_SHOWN ? `${ready} topics are checked and ready to write.` : null;
}

/**
 * What is said to "It costs too much", in place of a thank-you: what the
 * price buys at this site's pace, per article, and the cheaper way to pay.
 * Every number is computed from the plan's own (PLAN_PRICES,
 * PLAN_ARTICLE_LIMITS) and the pace above; nothing is discounted here.
 */
export function priceAnswerLines(weeklyPace: number | null | undefined, plan: SelfServePlan = "starter"): string[] {
  const after = paceInTrial(weeklyPace, plan);
  const monthly = Math.min(PLAN_ARTICLE_LIMITS[plan] ?? Infinity, monthlyFromPace(after));
  const each = monthly > 0 ? euros(PLAN_PRICES[plan]) / monthly : null;
  const perArticle = each === null ? "" : `, about €${each.toFixed(2)} an article`;
  return [
    monthly > 0
      ? `${PLAN_PRICES[plan]} a month is about ${monthly} articles at ${after} a week${perArticle}: each one researched and written for your site, ready for your review.`
      : `${PLAN_PRICES[plan]} a month covers up to ${PLAN_ARTICLE_LIMITS[plan]} articles, each one researched and written for your site, ready for your review.`,
    `Paying yearly is ${PLAN_YEARLY_PRICES[plan]}: two months free (save €${yearlySaving(plan).toLocaleString("en")}).`,
    `Either way it is €0 today. ${CANCEL_LINE}`,
  ];
}

/** "€69" to 69. */
function euros(price: string): number {
  return Number(price.replace(/[^\d.]/g, ""));
}

/** What a year on yearly saves against twelve months on monthly, in euros: €138 for Managed. */
export function yearlySaving(plan: SelfServePlan = "starter"): number {
  return euros(PLAN_PRICES[plan]) * 12 - euros(PLAN_YEARLY_PRICES[plan]);
}

/**
 * A year on yearly, per month, in whole euros: €58 for Managed, €166 for
 * Agency. The pricing page quotes yearly this way ("€58/mo billed yearly"),
 * so the offer inside the app says the same number.
 */
export function yearlyPerMonth(plan: SelfServePlan = "starter"): string {
  return `€${Math.round(euros(PLAN_YEARLY_PRICES[plan]) / 12).toLocaleString("en")}`;
}

/** "€29/month" or "€290/year" (Solo), "€69/month" or "€690/year" (Managed), "€199/month" or "€1,990/year" (Agency). */
export function priceLabel(interval: BillingInterval, plan: SelfServePlan = "starter"): string {
  return interval === "month" ? `${PLAN_PRICES[plan]}/month` : `${PLAN_YEARLY_PRICES[plan]}/year`;
}

/**
 * How to stop the trial, worded once and used everywhere it is said: the box,
 * the checkout sheet and the trial offer outside the gate. Three wordings
 * ("Cancel any time before then from Settings, Billing", "Cancel any time.",
 * "Cancel from Billing before the trial ends") read like three policies (UX
 * clarity audit 2026-10-18, #4).
 */
export const CANCEL_LINE = "Cancel in Settings › Billing before the trial ends and nothing is charged.";

/** The plan the gate offers first, by name: Managed. Solo and Agency are the quiet other choices. */
export const TRIAL_PLAN = PLAN_LABELS.starter;

/** The heading over the topics the trial would write next. */
export const NEXT_ARTICLES_HEADING = "Your next articles";

/** How many of them the offer names: enough to be real, few enough for a phone's first screen. */
export const NEXT_ARTICLES_SHOWN = 3;

/**
 * What the trial is for, under the topics it names. Four generic benefits
 * ("Nothing publishes until you approve it", "No extra costs") sold nothing
 * (Codex review of the gate, 2026-10-28); what owners have done with the
 * first article is copy it onto their own site, so the offer
 * names the next ones and says that. Without a topic to name, the same
 * sentence about articles for the site.
 */
export function nextArticlesLine(named: boolean): string {
  return named
    ? "Start your trial to have these written. Review each article, then copy it to your website. CMS setup is available on request."
    : "Start your trial to have articles written for your site. Review each article, then copy it to your website. CMS setup is available on request.";
}

/** The plan's terms, folded under "Plan details": true in code (see the header). */
export function planDetails(plan: SelfServePlan = "starter"): string[] {
  return [
    `Up to ${PLAN_ARTICLE_LIMITS[plan]} articles a month, written at the pace you set`,
    ...(plan === "solo" ? ["One site, with every feature in smaller amounts"] : []),
    "Nothing publishes until you approve it",
    "Writing and topic research included",
  ];
}

/**
 * The line directly above every trial button: that a card is asked for,
 * what today costs, and the first charge with its date. The card is the
 * surprise this used to leave for Stripe's form (UX clarity audit
 * 2026-10-18; Codex review 2026-10-28: no price in the phone's first screen).
 */
export function priceLine(interval: BillingInterval, facts: { endsAt?: string; taxAdded: boolean }, plan: SelfServePlan = "starter"): string {
  const price = `${priceLabel(interval, plan)}${facts.taxAdded ? " (plus VAT where it applies)" : ""}`;
  const when = facts.endsAt ? `from ${formatTrialDate(facts.endsAt)}` : `after ${TRIAL_DAYS} days`;
  return `Card required. €0 today. Then ${price} ${when} unless you cancel.`;
}

/** The plans an offer lists, smallest first. Solo only where it is on sale. */
export function offeredPlans(solo: boolean): SelfServePlan[] {
  return solo ? ["solo", "starter", "growth"] : ["starter", "growth"];
}

/** What tells one plan from another at a glance: how many articles, how many sites. */
export function planSize(plan: SelfServePlan): string {
  const sites = PLAN_WORKSPACE_LIMITS[plan];
  const covers = sites === null ? "unlimited sites" : sites === 1 ? "1 site" : `up to ${sites} sites`;
  return `Up to ${PLAN_ARTICLE_LIMITS[plan]} articles a month · ${covers}`;
}

/** The price beside a plan's name: per month, and on yearly what the year costs. */
export function planPrice(interval: BillingInterval, plan: SelfServePlan): string {
  return interval === "month" ? `${PLAN_PRICES[plan]} a month` : `${yearlyPerMonth(plan)} a month, billed ${PLAN_YEARLY_PRICES[plan]} a year`;
}

/** The reminder and the way out, both true in code (see the header). */
export function reassuranceLine(): string {
  return `We email you 3 days before the trial ends. ${CANCEL_LINE}`;
}

/** The quiet second option: yearly, with its real saving; or the way back to monthly. */
export function otherIntervalLine(interval: BillingInterval, plan: SelfServePlan = "starter"): string {
  return interval === "month"
    ? `Or pay yearly: ${priceLabel("year", plan)}, two months free (save €${yearlySaving(plan).toLocaleString("en")})`
    : `Switch back to monthly: ${priceLabel("month", plan)}`;
}

/**
 * The quiet plan switch (#280 put Agency on the trial screen: the pricing page
 * sells "7-day free trial, then €199" on the Agency card). Managed stays the
 * plan the box leads with; Agency is one line under it, for agencies.
 */
export function otherPlanLine(plan: SelfServePlan, interval: BillingInterval): string {
  return plan === "starter"
    ? `Running sites for clients? Try ${PLAN_LABELS.growth} instead: ${priceLabel(interval, "growth")}`
    : `Back to ${PLAN_LABELS.starter}: ${priceLabel(interval, "starter")}`;
}

/**
 * The second line under the offer, where Solo is on sale: the smaller plan
 * for someone with one site, or the way back from it. Managed stays the plan
 * the offer opens on.
 */
export function soloLine(plan: SelfServePlan, interval: BillingInterval): string {
  return plan === "solo"
    ? `More than one site, or more articles? ${PLAN_LABELS.starter} is ${priceLabel(interval, "starter")}`
    : `Only one site? ${PLAN_LABELS.solo} is ${priceLabel(interval, "solo")}`;
}

/** The sticky bar's sentence: the same price as the box, for the same button. How to cancel is the box's to say. */
export function stickyOfferLine(interval: BillingInterval, plan: SelfServePlan = "starter"): string {
  return `${TRIAL_DAYS} days free, then ${priceLabel(interval, plan)}.`;
}
