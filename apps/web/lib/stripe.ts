import Stripe from "stripe";
import { PLAN_AI_EDITS, PLAN_GEO_QUESTIONS, PLAN_RESEARCH_RUNS, PLAN_TRACKED_KEYWORDS } from "@/lib/billing/plan-volumes";

/**
 * Stripe client + plan config.
 *
 * Self-serve plans map to Stripe price IDs set in env; 'scale' is sales-led
 * (no self-serve checkout). Env used:
 *   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_STARTER, STRIPE_PRICE_GROWTH,
 *   and STRIPE_PRICE_SOLO with STRIPE_PRICE_SOLO_YEARLY, which put Solo on sale (soloOnSale)
 * (apiVersion is intentionally omitted so the account's pinned version is used.)
 *
 * Constructed lazily on purpose. `new Stripe("")` throws "Neither apiKey nor
 * config.authenticator provided" at module load, which meant `next build` could
 * not collect page data for the webhook route without a Stripe key. That made
 * the whole app unbuildable for a self-hoster who has no billing at all, and it
 * breaks the pivot plan's rule: never throw on a missing optional key at import
 * time. Failing on first *call* is the correct shape.
 */
let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error(
        "STRIPE_SECRET_KEY is not set. Billing is disabled in this deployment; " +
          "the rest of the app runs without it.",
      );
    }
    client = new Stripe(key);
  }
  return client;
}

/** True when billing is configured, so callers can hide it rather than crash. */
export const billingEnabled = Boolean(process.env.STRIPE_SECRET_KEY);

/**
 * Whether Checkout asks Stripe to compute and add VAT.
 *
 * Off by default, and off is load-bearing: `automatic_tax: { enabled: true }`
 * is rejected by Stripe unless Stripe Tax is activated on the account with a
 * head-office address and the Prices carry a tax code - so with it on and the
 * account not set up, `checkout.sessions.create` throws and nobody can pay.
 * That was the state on 2026-09-06 for a few hours.
 *
 * SUPALABS registered for Italian VAT on 2026-09-06 (domestic only, having
 * elected the EU micro-business threshold, so EU consumers are charged the
 * Italian rate). The flag stays off until the account finishes the two settings
 * that make automatic_tax safe: a preset product category, and "Include tax in
 * prices" = No. The default there is Automatic, which treats every non-USD/CAD
 * price as tax-INCLUSIVE - on euro prices that quietly carves the VAT out of
 * revenue instead of adding it. docs/deploy.md, "Stripe", has the order.
 */
export const stripeTaxEnabled = process.env.STRIPE_TAX_ENABLED === "true";

/**
 * The coupon a paid account is offered once, in the cancel dialog
 * (lib/billing/winback.ts). Only its id lives here: what it is worth -
 * percent or amount, once, for some months or forever - is read from the
 * coupon Stripe returns, so the offer changes in Stripe, not in code. Unset,
 * or a coupon Stripe cannot find or no longer accepts, and the paid offer is
 * skipped: cancelling works as it did without it.
 *
 * Read at call time rather than at import, so a test can set it.
 */
export function winbackCouponId(): string | null {
  const id = process.env.STRIPE_WINBACK_COUPON?.trim();
  return id ? id : null;
}

/** Every plan, smallest first. The order is the ladder: what is an upgrade, and what is the next plan up. */
export const PLAN_RUNGS = ["solo", "starter", "growth", "scale"] as const;
export type PlanTier = (typeof PLAN_RUNGS)[number];
export type SelfServePlan = Exclude<PlanTier, "scale">;

export type BillingInterval = "month" | "year";

// price id per plan and interval, for checkout and for the webhook to resolve
// which tier a subscription is on. Yearly is two months free, the same deal
// pricing.ts states on the marketing site.
export const PLAN_PRICE_IDS: Record<
  SelfServePlan,
  Record<BillingInterval, string | undefined>
> = {
  solo: {
    month: process.env.STRIPE_PRICE_SOLO,
    year: process.env.STRIPE_PRICE_SOLO_YEARLY,
  },
  starter: {
    month: process.env.STRIPE_PRICE_STARTER,
    year: process.env.STRIPE_PRICE_STARTER_YEARLY,
  },
  growth: {
    month: process.env.STRIPE_PRICE_GROWTH,
    year: process.env.STRIPE_PRICE_GROWTH_YEARLY,
  },
};

/**
 * Whether this deployment sells Solo: both of its Stripe prices are set.
 * Until they are, no page, offer or suggestion names it. Both, because every
 * place that sells a plan offers it monthly and yearly.
 *
 * Server only: the ids are not in the browser's bundle, so a client component
 * is told by the page that renders it. Read at call time, like the price ids
 * the webhook compares.
 */
export function soloOnSale(): boolean {
  return Boolean(process.env.STRIPE_PRICE_SOLO?.trim() && process.env.STRIPE_PRICE_SOLO_YEARLY?.trim());
}

/**
 * Which tier a Stripe price id sells, or undefined for one we do not recognise.
 *
 * The inverse of PLAN_PRICE_IDS and the only trustworthy answer to "what did
 * this customer buy": the price on the subscription is what Stripe charges,
 * whereas anything in metadata is a hint we wrote earlier and could have got
 * wrong. The webhook resolves the tier through here before it writes
 * `accounts.plan`, because that column drives PLAN_ARTICLE_LIMITS - getting it
 * wrong meters an Agency customer at Managed's 100 (2026-09-06).
 *
 * Env is read on every call rather than captured at import so a price id
 * rotated in the environment takes effect on the next event, and so tests can
 * set the variables they need.
 */
export function planForPriceId(priceId: string | null | undefined): SelfServePlan | undefined {
  if (!priceId) return undefined;
  if (priceId === process.env.STRIPE_PRICE_SOLO || priceId === process.env.STRIPE_PRICE_SOLO_YEARLY) return "solo";
  if (
    priceId === process.env.STRIPE_PRICE_STARTER ||
    priceId === process.env.STRIPE_PRICE_STARTER_YEARLY
  )
    return "starter";
  if (
    priceId === process.env.STRIPE_PRICE_GROWTH ||
    priceId === process.env.STRIPE_PRICE_GROWTH_YEARLY
  )
    return "growth";
  return undefined;
}

/** True when `plan` is a tier we sell self-serve, for narrowing untrusted strings. */
export function isSelfServePlan(plan: unknown): plan is SelfServePlan {
  return plan === "solo" || plan === "starter" || plan === "growth";
}

/**
 * Included articles per calendar month, by tier. Restates the pricing page's
 * feature list (src/data/pricing.ts in AltoRank/altorank-marketing) - change
 * them together; nothing across the two repositories enforces it.
 * `scale` is sales-led: null means no metered ceiling here.
 */
export const PLAN_ARTICLE_LIMITS: Record<PlanTier, number | null> = {
  solo: 10,
  starter: 100,
  growth: 400,
  scale: null,
};

// The `starter`/`growth` keys are persisted on subscriptions, so they stay as
// they are; renaming them would need a migration. Only the display labels track
// the ladder. `starter` was called Solo until 2026-08-15 and is Managed since;
// today's Solo is a plan of its own with its own key, `solo` (migration 129).
/**
 * Days of the card trial on a hosted plan. Set per checkout session rather
 * than on the Stripe Price, so a price with no trial configured in the
 * dashboard still trials, and a plan switch on an existing subscription
 * (which never goes through checkout) never re-trials.
 *
 * The trial is offered after onboarding, once setup has written the account's
 * first article and shown its shape (title, outline, length, sources); the
 * text opens with the trial. See lib/billing/trial.ts for who is eligible and
 * what it unlocks.
 */
export const TRIAL_DAYS = 7;

export const PLAN_LABELS: Record<PlanTier, string> = {
  solo: "Solo",
  starter: "Managed",
  growth: "Agency",
  scale: "Custom",
};

export const PLAN_PRICES: Record<PlanTier, string> = {
  solo: "€29",
  starter: "€69",
  growth: "€199",
  scale: "Let's talk",
};

/**
 * Yearly price, as displayed. Ten months for twelve - the same "2 months free"
 * deal the pricing page states, not a percentage, because the discount should
 * be quoted in the unit the buyer thinks in.
 */
export const PLAN_YEARLY_PRICES: Record<PlanTier, string> = {
  solo: "€290",
  starter: "€690",
  growth: "€1,990",
  scale: "Let's talk",
};

/** The slice of a Stripe subscription that says how often it bills. */
type IntervalSource = {
  items?: { data?: Array<{ price?: { id?: string | null; recurring?: { interval?: string | null } | null } | null }> } | null;
  metadata?: Record<string, string> | null;
};

/**
 * How often a subscription bills, read off the subscription itself.
 *
 * The price's own `recurring.interval` first: it is what Stripe charges. Then
 * the price id against the yearly ids this deployment sells, then the
 * `interval` our checkout writes into the metadata. A subscription that says
 * nothing is monthly, the interval every plan is sold at by default.
 *
 * The trial emails used to quote `PLAN_PRICES` whatever was bought, so a
 * yearly trialist was told the first charge was EUR 69 when the card was
 * about to be charged EUR 690.
 */
export function intervalForSubscription(sub: IntervalSource | null | undefined): BillingInterval {
  const price = sub?.items?.data?.[0]?.price;
  const recurring = price?.recurring?.interval;
  if (recurring === "year" || recurring === "month") return recurring;
  const id = price?.id;
  const yearly = [process.env.STRIPE_PRICE_SOLO_YEARLY, process.env.STRIPE_PRICE_STARTER_YEARLY, process.env.STRIPE_PRICE_GROWTH_YEARLY];
  if (id && yearly.includes(id)) return "year";
  return sub?.metadata?.interval === "year" ? "year" : "month";
}

/**
 * The amount a plan charges per period, as the billing emails quote it:
 * "€69" for a month, "€690 for the year" for a year. The yearly figure says
 * which period it pays for, because "€690" alone reads as a monthly price to
 * somebody who last saw "€69".
 */
export function planChargeLabel(tier: PlanTier, interval: BillingInterval): string {
  return interval === "year" ? `${PLAN_YEARLY_PRICES[tier]} for the year` : PLAN_PRICES[tier];
}

/** One line on who each rung is for. Mirrors `desc` in the pricing data. */
export const PLAN_TAGLINES: Record<PlanTier, string> = {
  solo:
    "For one site and a couple of articles a week. Everything in Managed, in smaller amounts.",
  starter:
    "No API keys to manage, because model and data costs are included. For an article or more a day, on up to three sites.",
  growth:
    "For agencies running content across a full client roster. Everything metered on output, not seats or workspaces.",
  scale:
    "Volume beyond the Agency tier, or terms your procurement team needs in writing.",
};

/**
 * What each rung includes, in the buyer's words.
 *
 * A deliberate second copy of the `features` arrays in
 * src/data/pricing.ts in AltoRank/altorank-marketing, for the same reason
 * PLAN_ARTICLE_LIMITS and PLAN_PRICES are: they are separate repositories and
 * neither can import the other. Change them together. The billing page is the
 * screen where a wrong figure becomes a chargeback, so it quotes the ladder
 * rather than paraphrasing it.
 *
 * Nothing here is a capability the free self-host tier lacks - under AGPL there
 * are no feature gates. The paid rungs sell hosting, included model and data
 * costs, volume and support: the things self-hosting makes you provide
 * yourself. Listing multi-tenant as a paid differentiator would contradict the
 * open-source promise, which is why it does not appear.
 *
 * The one line that reads like a gate and is not: "Articles publish without the
 * AltoRank line". Self-hosters have never carried that line and still do not -
 * it applies to the hosted free tier, where we are paying the model and data
 * bills for someone publishing at no cost. Buying a plan is one of two ways to
 * remove it; running your own instance is the other, and it is free
 * (2026-09-02, see lib/publishing/attribution.ts).
 */
export const PLAN_FEATURES: Record<PlanTier, string[]> = {
  solo: [
    "10 articles / month included, at the pace you set",
    "1 site",
    "€2 per additional article",
    `${PLAN_TRACKED_KEYWORDS.solo} keywords ranked every night`,
    `${PLAN_GEO_QUESTIONS.solo} AI visibility questions, asked every week`,
    `${PLAN_RESEARCH_RUNS.solo} keyword research runs and ${PLAN_AI_EDITS.solo} AI edits / month`,
    "No API keys needed, costs included",
    "Voice profile, CMS connections, Claude and ChatGPT: every feature",
    "Email support",
  ],
  starter: [
    "100 articles / month included, at the pace you set per site",
    "Articles publish without the AltoRank line",
    "Up to 3 workspaces (sites or clients)",
    "€0.60 per additional article",
    "No API keys needed, costs included",
    "Voice profile training",
    `Keyword research, ${PLAN_RESEARCH_RUNS.starter} runs / month`,
    `${PLAN_TRACKED_KEYWORDS.starter} keywords ranked every night and ${PLAN_GEO_QUESTIONS.starter} AI visibility questions, per site`,
    `${PLAN_AI_EDITS.starter} AI edits / month`,
    "Works from Claude and ChatGPT: connect your account",
    "CMS connection set up with you (10 platforms, git, webhook)",
    "Email support",
  ],
  growth: [
    "Everything in Managed",
    "400 articles / month included, at the pace you set per site",
    "Unlimited workspaces: a site or a client each",
    "€0.45 per additional article",
    `${PLAN_RESEARCH_RUNS.growth} keyword research runs and ${PLAN_AI_EDITS.growth?.toLocaleString("en-US")} AI edits / month`,
    "Priority support, same-day",
    "Onboarding call and migration help",
  ],
  scale: [
    "Everything in Agency",
    "Volume priced to your output",
    "Invoicing and procurement terms",
    "A named contact",
  ],
};

/**
 * Every event the webhook at /api/webhooks/stripe needs the Stripe endpoint to
 * be subscribed to. The endpoint's event list is dashboard configuration that
 * nothing in this repository can set, so this is the checklist - and a test
 * asserts the route handles each one, so the list cannot drift from the code.
 * Another test checks the table in docs/deploy.md ("Stripe") against it.
 *
 * What breaks when one is missing:
 *   checkout.session.expired        no expiration signal for checkout attempts
 *   checkout.session.completed      plan_status never goes active after checkout
 *   customer.subscription.trial_will_end
 *                                   no reminder email three days before a card
 *                                   trial's first charge (the only trigger)
 *   customer.subscription.created   a subscription started outside our checkout
 *                                   is never mapped to an account
 *   customer.subscription.updated   plan changes, cancel-at-period-end and the
 *                                   period end are never recorded
 *   customer.subscription.deleted   cancellations never land; access never ends
 *   invoice.payment_failed          the past-due grace window and dunning banner
 *                                   never start (migration 071)
 *   invoice.paid                    a recovered payment never clears them
 */
export const REQUIRED_STRIPE_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "customer.subscription.trial_will_end",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
  "invoice.paid",
] as const;
