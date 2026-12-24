// ---------------------------------------------------------------------------
// One gate: may this account spend money right now?
// ---------------------------------------------------------------------------
//
// Until 2026-09-07 exactly two things were gated: writing a draft (against the
// article quota) and shipping one (`needsPlanToShip`). Everything else that
// costs us money was open to any signed-in free account, forever:
//
//   keyword research Generate, Chat and the Playbooks   model calls, 15 sites
//   adding a keyword by hand, and rescoring it          DataForSEO
//   the site audit's re-crawl                           DataForSEO + PageSpeed
//   brand-voice training                                model
//   SERP and backlink lookups                           DataForSEO
//   refresh candidates, briefs, improvements            model + DataForSEO
//   recommendation rescores                             DataForSEO
//   the GEO probes' on-demand path                      model, per probe
//   cron/generate, cron/site-pages, cron/serp-collect   nightly, unattended
//
// The rule this file enforces, in the owner's words: "The 7 a month is only on
// their first month. After that the subscription should be enforced for any
// new generation. People can still enter their accounts but any kind of
// action should be paid, all keyword searches etc should be gated."
//
// So: reading is free forever. Signing in, the dashboard, existing keywords,
// articles, audits and reports are never gated by this file. Anything that
// makes a provider call is.
//
// ---------------------------------------------------------------------------
// Why here and not in quota.ts or spend.ts
// ---------------------------------------------------------------------------
//
// `spend.ts` is taken, and by the opposite concern: it *records* what a call
// cost, after the fact, best-effort, and must never throw. This decides
// whether a call may happen at all and exists to refuse. Putting a gate that
// throws in the file whose contract is "bookkeeping never breaks the work it
// is measuring" would be a trap for the next reader.
//
// `quota.ts` answers a narrower question - how many articles are included, how
// many are used - and three things already read it for exactly that (the usage
// bar, the overage line, the forecast). The gate needs the quota plus the
// workspace pause plus the dunning state, and it answers with a reason and a
// sentence rather than a number. It is one level up, so it lives one file up
// and delegates: `getQuota` stays the single place that resolves plan,
// operator, self-host and dunning, and this file never re-derives any of them.
//
// There is deliberately no `assertCanSpend` that throws. Next.js replaces a
// thrown server-action message with an opaque digest in production
// (lib/billing/failure.ts), and a paywall whose reason arrives as a hex string
// is worse than no paywall: the person cannot even tell what happened. Every
// caller returns the decision as data, and the two route handlers answer 402
// with `message` in the body.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getQuota,
  quotaExceededMessage,
  freeAllowanceUsedMessage,
  freeAllowanceRuleChangeNote,
  FREE_DRAFTS,
  type Quota,
} from "@/lib/billing/quota";
import { accountPausedMessage } from "@/lib/billing/pause";
import { formatGraceDate } from "@/lib/billing/dunning";
import { currentSpendScope } from "./spend-scope";
import { freePreviewEnabled } from "./free-preview";
import { siteNotCovered } from "@/lib/billing/covered-sites";
import { trialGateApplies } from "@/lib/billing/trial";
import { PRE_TRIAL_DRAFTS, PRE_TRIAL_SETUP_RUNS, setupRunsStarted, trialCancelledReason } from "@/lib/billing/trial-hold";
import { beforeSetupRefusal, previewRefusal, trialRefusal } from "@/lib/billing/trial-refusal";

/**
 * What kind of spending is being asked for.
 *
 * `draft` is the only one the free allowance is counted in: the allowance is
 * seven drafts, and research or a re-crawl does not consume one. Everything
 * else asks the same question - is this account entitled to spend at all - and
 * differs only in the noun the refusal uses.
 */
export type SpendAction =
  | "draft"
  | "wizard-read"
  | "keyword-research"
  | "keyword-scoring"
  | "site-audit"
  | "voice-training"
  | "serp-lookup"
  | "backlink-lookup"
  | "refresh"
  | "recommendations"
  | "geo-probe"
  | "scheduled-work"
  | "setup";

/** The actions that write or rewrite an article: what a cancelled trial stops. */
const DRAFTING_ACTIONS: ReadonlySet<SpendAction> = new Set<SpendAction>(["draft", "scheduled-work", "refresh"]);

/** What the refusal calls the thing, so one sentence serves all of them. */
const ACTION_NOUN: Record<SpendAction, string> = {
  draft: "Writing a draft",
  "wizard-read": "Reading your site during setup",
  "keyword-research": "Keyword research",
  "keyword-scoring": "Looking up a keyword's volume and difficulty",
  "site-audit": "Re-crawling the site",
  "voice-training": "Learning your site's writing style",
  "serp-lookup": "Checking the search results",
  "backlink-lookup": "Checking backlinks",
  refresh: "Rewriting and improving existing pages",
  recommendations: "Rescoring the keyword queue",
  "geo-probe": "Asking the AI engines about this brand",
  "scheduled-work": "Scheduled work",
  setup: "Setting up a site",
};

export type SpendAllowedReason =
  /** No STRIPE_SECRET_KEY: this install pays its own provider bills. */
  | "self-host"
  /** Our own account, so dogfooding does not eat a customer-shaped quota. */
  | "operator"
  /** An active subscription. */
  | "plan"
  /** Past due, inside the grace window: still the paid tier (PR #129). */
  | "grace"
  /** No plan yet, and some of the one-time free drafts are left. */
  | "free-allowance";

export type SpendBlockedReason =
  /** The requested action needs an active trial or plan. */
  | "trial-required"
  /** The trial was cancelled before its first charge: nothing new is drafted. */
  | "trial-cancelled"
  /** No plan, and the one-time seven have been written. */
  | "free-allowance-spent"
  /** Past due and the grace window has run out. */
  | "past-due"
  /** The subscription was cancelled, or never started. */
  | "no-plan"
  /** The plan covers fewer sites than the account has, and not this one. */
  | "site-not-covered"
  /** The account is paused from the Billing page. */
  | "paused";

export type SpendDecision =
  | { allowed: true; reason: SpendAllowedReason; quota: Quota; message: null }
  | { allowed: false; reason: SpendBlockedReason; quota: Quota; message: string };

export interface SpendGateOptions {
  /**
   * The caller's address. Same three-state contract as `getQuota`: omitted
   * means "look it up", `null` means "there is no session here" (the crons'
   * signal), an address means that person.
   */
  userEmail?: string | null;
  /**
   * The site the action is for. When given, the gate answers for the account
   * that OWNS this site, whatever `accountId` the caller passed, and reads the
   * account pause, which is stored per workspace (`workspaces.paused_until`).
   * Omit only for an account-level action.
   */
  workspaceId?: string;
  /** What is being asked for; picks the noun the refusal uses. */
  action?: SpendAction;
}

/**
 * May this account spend on this workspace right now, and if not, why.
 *
 * Every branch carries a sentence the UI can print verbatim: what is locked,
 * why, and the way out. Never a code, never a digest, never a silent no-op.
 */
export async function canSpend(
  supabase: SupabaseClient,
  accountId: string | null,
  options: SpendGateOptions = {},
): Promise<SpendDecision> {
  const action = options.action ?? "draft";
  // The site's own account, read through the caller's client, so RLS decides
  // whether they may act on it at all. Callers used to pass whichever account
  // `requireAuth` settled on, and for a person in a paying account and a
  // never-trialed one that was often not the account whose site they were
  // working on: the editor, scoring, keyword research, voice, refresh and
  // audit refused the paying account's own work with "start your trial"
  // (round-4 review). One read gives both answers this gate needs.
  const site = options.workspaceId ? await siteFor(supabase, options.workspaceId) : null;
  const account = site?.accountId ?? accountId;
  if (!account) throw new Error("spend gate: no account or site to answer for");
  const quota = await getQuota(supabase, account, options.userEmail);

  // Self-host and operator first, and before the pause: an install with no
  // Stripe key has no billing to pause, and the operator bypass exists so our
  // own account is never the one a gate is tested on.
  if (quota.reason === "self-host") return { allowed: true, reason: "self-host", quota, message: null };
  if (quota.reason === "operator") return { allowed: true, reason: "operator", quota, message: null };

  // The pause is a promise in both directions - "Billing and article
  // generation pause" - so it outranks an active plan. A paused account is
  // paying nothing and must therefore cost nothing.
  if (site) {
    const paused = site.pausedUntil;
    if (paused) {
      return { allowed: false, reason: "paused", quota, message: accountPausedMessage(paused) };
    }
  }

  if (quota.reason === "plan") {
    // A trial cancelled before its first charge is still `trialing`, so still
    // a plan here, until its last day. Its drafting stops at the cancel
    // (lib/billing/trial-hold.ts, trialCancelledReason): the week's burst and
    // the scheduled writer ask here as `scheduled-work`, the editor's
    // rewrites as `draft`, the scheduled rewrites as `refresh`. Reading and
    // the rest of the paid tools stay open to the trial's end, as the
    // cancellation promised.
    if (DRAFTING_ACTIONS.has(action)) {
      const cancelled = trialCancelledReason(quota);
      if (cancelled) return { allowed: false, reason: "trial-cancelled", quota, message: cancelled };
    }
    // An account that came down to a one-site plan keeps its other sites to
    // read; new work is bought for the covered one only.
    if (options.workspaceId) {
      const outside = await siteNotCovered(supabase, quota, { accountId: account, workspaceId: options.workspaceId });
      if (outside) return { allowed: false, reason: "site-not-covered", quota, message: outside };
    }
    // `getQuota` has already folded the grace window into `plan` (dunning.ts),
    // so a card failing at renewal keeps working here. The distinction is kept
    // in the result because the UI says so out loud, and because "why did this
    // work" is a question worth being able to answer from one value.
    return {
      allowed: true,
      reason: quota.dunning?.state === "grace" ? "grace" : "plan",
      quota,
      message: null,
    };
  }

  // From here the account has no entitled plan.
  //
  // A trial-gated account (lib/billing/trial.ts) spends on setup and nothing
  // after it: the site read, the keyword research and the first article are
  // what the gate screen shows, and the trial opens everything else. The
  // free allowance below used to answer first, and for these accounts it
  // still read "seven drafts, one used", so every paid door outside the
  // drafting ones stayed open before the trial: the editor's whole-article
  // rewrite, keyword suggestions over the agent API, a re-crawl, setup run
  // again. `used` is the count the hold reads (lib/billing/trial-hold.ts),
  // floored by `free_drafts_used`, which only the server writes (migration
  // 099) and which moves when the first draft is ATTEMPTED
  // (claimPreTrialDraft), so neither deleting an article, nor failing one on
  // purpose, nor flipping it to `error` from a client token walks it back.
  // The same line the hold draws, for every door that asks here.
  //
  // A setup run is also bounded on its own: a setup that ends without
  // attempting a draft (nothing worth writing, a refused site, an unreadable
  // crawl) leaves `used` at zero, and the site read and the research were
  // bought again each time the previous run finished (round-4 review).
  //
  // The wizard's own reads before a run (the site read, the rival lookup, a
  // typed rival) ask here as "wizard-read" and pass while `used` is
  // zero; they are bounded by their callers instead, which count each press
  // and keep what it bought (app/actions/onboarding-wizard.ts,
  // lib/billing/spend-doors.ts).
  if (trialGateApplies(quota)) {
    // The full dashboard is visible even before the first article. Never
    // use an unspent draft as credit for manual tools or recurring jobs.
    // The setup planner uses the same keyword qualification as the manual
    // tools. Only its server-side, site-bound budget may fund that lookup.
    //
    // Whether or not the preview is on. These lines used to run only with it
    // on, so switching it off - the thing to reach for when spending looks
    // wrong - closed the pages and opened every paid action to a script.
    const scope = action === "keyword-research" ? currentSpendScope() : undefined;
    const planning = scope?.job === "onboarding" && scope.workspaceId === options.workspaceId
      && Boolean(scope.runId && scope.budget?.runId === scope.runId);
    // With it off, the one pre-trial draft may still be asked for here: the
    // draft counter claims it once per account, whoever asks.
    const preview = freePreviewEnabled();
    const setupWork = action === "setup" || action === "wizard-read" || planning || (action === "draft" && !preview);
    if (!setupWork && (preview || quota.used < PRE_TRIAL_DRAFTS)) {
      return {
        allowed: false,
        reason: "trial-required",
        quota,
        message: preview ? previewRefusal(ACTION_NOUN[action]) : beforeSetupRefusal(ACTION_NOUN[action]),
      };
    }
    if (quota.used >= PRE_TRIAL_DRAFTS) {
      // Setup gets its own sentence: the draft was attempted, which is not
      // the same as written - a first draft that failed still used the one
      // the account had - and "setup has already run" is true either way.
      return {
        allowed: false,
        reason: "trial-required",
        quota,
        message: trialRefusal(action === "draft" ? "draft" : action === "setup" ? "setup" : "spend"),
      };
    }
    if (action === "setup" && (await setupRunsStarted(supabase, account)) >= PRE_TRIAL_SETUP_RUNS) {
      return { allowed: false, reason: "trial-required", quota, message: trialRefusal("setup") };
    }
  }

  // The free allowance is checked before the lapsed card, and the order is the
  // product's own promise: the dunning banner says "your plan is on hold and
  // the account is on the free tier until the card is updated", so an account
  // that still has free drafts really does keep them. In practice this changes
  // nothing for a real customer - somebody who was paying has written hundreds
  // of articles and their one-time seven went long ago - but the alternative
  // is a banner that says "free tier" over a product that refuses everything.
  const remaining = quota.remaining ?? 0;
  if (remaining > 0) {
    return { allowed: true, reason: "free-allowance", quota, message: null };
  }

  // Out of allowance, and the reason there is no plan matters: a failed card
  // is not the same news as never having subscribed, and offering Checkout to
  // somebody who already has a subscription is how an account ends up paying
  // twice (2026-09-06).
  if (quota.dunning?.state === "lapsed") {
    return {
      allowed: false,
      reason: "past-due",
      quota,
      message: pastDueMessage(action, quota),
    };
  }

  // An account that has had its trial has no free drafts (getQuota,
  // `trialEnded`): the refusal says the plan is gone rather than counting an
  // allowance it never had.
  if (quota.trialEnded) {
    return {
      allowed: false,
      reason: "no-plan",
      quota,
      message:
        action === "draft"
          ? quotaExceededMessage(quota)
          : `${ACTION_NOUN[action]} needs a plan, and there is none on this account any more. Reading everything already on the account stays free — your keywords, articles, audits and reports are all still there. Choose a plan on the Billing page to start again, or self-host AltoRank free.`,
    };
  }

  return {
    allowed: false,
    reason: quota.used > 0 ? "free-allowance-spent" : "no-plan",
    quota,
    message:
      action === "draft"
        ? quotaExceededMessage(quota)
        : `${ACTION_NOUN[action]} needs a plan. ${freeAllowanceUsedMessage(quota.limit ?? FREE_DRAFTS)} Reading everything already on the account stays free — your keywords, articles, audits and reports are all still there. Choose a plan on the Billing page to start spending again, or self-host AltoRank free.${freeAllowanceRuleChangeNote(quota)}`,
  };
}

/**
 * `canSpend` for a site, answered for the account that owns it. For code that
 * holds a site and no account: the paid work itself (topic qualification),
 * which must refuse on its own so that no caller can forget to ask.
 */
export function canSpendOnSite(
  supabase: SupabaseClient,
  workspaceId: string,
  options: Omit<SpendGateOptions, "workspaceId"> = {},
): Promise<SpendDecision> {
  return canSpend(supabase, null, { ...options, workspaceId });
}

/** Thrown by paid work the spend gate refused; `message` is the gate's sentence. */
export class SpendRefusedError extends Error {
  constructor(readonly decision: Extract<SpendDecision, { allowed: false }>) {
    super(decision.message);
    this.name = "SpendRefusedError";
  }
}

/**
 * A card that failed and a grace window that has run out. Named as the card it
 * is, not as "choose a plan": the account has a plan, and offering Checkout
 * here is how someone ends up paying for two subscriptions (2026-09-06).
 */
function pastDueMessage(action: SpendAction, quota: Quota): string {
  // The trial's first charge has no grace window (lib/billing/dunning.ts):
  // nothing was ever paid, so there was no renewal and no period to end.
  if (quota.dunning?.firstCharge) {
    return `${ACTION_NOUN[action]} is paused: the first payment after the trial did not go through. Update the card on the Billing page and everything starts again — nothing has been cancelled and nothing has been deleted.`;
  }
  const ended = quota.dunning?.graceEndsAt ? ` The grace period ended on ${formatGraceDate(quota.dunning.graceEndsAt)}.` : "";
  return `${ACTION_NOUN[action]} is paused: the last renewal payment did not go through.${ended} Update the card on the Billing page and everything starts again — nothing has been cancelled and nothing has been deleted.`;
}

/**
 * The account that owns a site, and its account pause date (null when it is
 * not paused). A site the caller cannot read throws: an unknown owner is not
 * an account to answer for, and the old fallback - the caller's own account -
 * is exactly the mismatch this read exists to remove.
 */
async function siteFor(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<{ accountId: string; pausedUntil: string | null }> {
  const { data, error } = await supabase
    .from("workspaces")
    .select("account_id, status, paused_until")
    .eq("id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(`spend gate: could not read the site (${error.message})`);
  if (!data?.account_id) throw new Error("spend gate: that site was not found");
  // Both, the same pairing `generate.ts` uses: `paused_until` alone is a site
  // paused by hand, which keeps its own settings and is not this gate's
  // business.
  const pausedUntil = data.paused_until && data.status === "paused" ? (data.paused_until as string) : null;
  return { accountId: data.account_id as string, pausedUntil };
}
