// ---------------------------------------------------------------------------
// What a trial-gated account is told, in one place
// ---------------------------------------------------------------------------
//
// An account that has not started its trial is refused three different
// things, and each has one sentence:
//
//   draft  asking for another article (session /api/generate for a new
//          keyword, Write now, the agent API and MCP generate, the crons):
//          the hold's sentence (lib/billing/trial-hold.ts)
//   body   asking to read or edit an article's text (the editor, its AI
//          actions, the agent API's content read, /api/generate into an
//          open draft, regenerating the first article): the body lock's
//          sentence (lib/billing/trial.ts, draftBodyLocked)
//   spend  anything else that costs a provider call once setup has written
//          the first article (keyword research, an audit, a rewrite, setup
//          run again): the spend gate's sentence (lib/billing/spend-gate.ts)
//
// The two were written by two tracks on the same day and lived in the files
// that enforce them. On the combined tree the session /api/generate answered
// a request for a NEW draft with the body lock's sentence while the agent API
// answered the same request with the hold's, so the same account read two
// reasons for one refusal depending on the door. Both sentences now live here
// and nowhere else (a guard test checks that no other file spells them out),
// so a door picks which question it is refusing and cannot word it its own way.

import { TRIAL_DAYS } from "@/lib/stripe";
import { formatTrialDate } from "@/lib/billing/trial";

/**
 * The sentence every drafting door gives a held account, word for word.
 *
 * It says the one pre-trial article is USED, not that it is written: the
 * hold counts the attempt (claimPreTrialDraft), and a first draft that failed
 * after its research was bought holds the account exactly as a written one
 * does. "Your first article is written" was false for that account, on a
 * screen offering nothing else (round-5 review).
 */
export const TRIAL_HOLD_MESSAGE =
  `Waiting for your trial to start. Setup has used the one article an account gets before the trial; nothing more is drafted until the ${TRIAL_DAYS}-day trial begins, ` +
  `and then the articles planned for this week are written straight away.`;

/** The sentence every surface that holds an article's text gives a gated account. */
export const BODY_LOCKED_MESSAGE =
  `The article text opens when the ${TRIAL_DAYS}-day trial starts. Start it from the setup screen to read, approve and publish this draft.`;

/**
 * The sentence every paid door but drafting gives a gated account once setup
 * has attempted its first article. Setup itself spends before the trial (the
 * site read, the keyword research, the first draft); after it, nothing does.
 */
export const TRIAL_SPEND_MESSAGE =
  `Nothing more runs until the ${TRIAL_DAYS}-day trial starts. Setup has used the one article an account gets before the trial; ` +
  `start the trial from the setup screen to open research, audits and more drafts.`;

/**
 * The sentence a gated account gets when it asks for setup again after the
 * setup runs it has before the trial (PRE_TRIAL_SETUP_RUNS). Says nothing
 * about an article: these runs may have ended without one. Nor does it
 * promise "the rest of this week's plan" to an account that may have nothing
 * planned (review, 2026-10-12): what the trial does is plan the month again
 * (lib/plan/resume-week.ts) and write what lands in this week.
 */
export const TRIAL_SETUP_MESSAGE =
  `Setup has already run for this account. When the ${TRIAL_DAYS}-day trial starts, we plan your month again ` +
  `and write the articles planned for this week straight away. Start it from the setup screen.`;

/** What the gated account asked for: another article, an existing article's text, setup again, or other paid work. */
export type TrialRefusalAsk = "draft" | "body" | "setup" | "spend";

export function trialRefusal(ask: TrialRefusalAsk): string {
  if (ask === "draft") return TRIAL_HOLD_MESSAGE;
  if (ask === "body") return BODY_LOCKED_MESSAGE;
  if (ask === "setup") return TRIAL_SETUP_MESSAGE;
  return TRIAL_SPEND_MESSAGE;
}

/**
 * The sentence every drafting door gives an account whose trial was cancelled
 * before its first charge (lib/billing/trial-hold.ts, trialCancelledReason).
 *
 * The cancellation keeps `plan_status = trialing` until the trial's last day,
 * and every drafting door read that as a paid plan: a person who cancelled on
 * day two was drafted the rest of the week, at the paid pace, for nothing
 * (assessment 2026-09-29). What they already have stays readable, after the
 * trial too; nothing new is written, and "Keep my plan" undoes it.
 */
export function trialCancelledMessage(endsAt: string): string {
  return (
    `Your trial is cancelled, so nothing new is drafted. The drafts already written stay yours to read and export. The trial ends on ${formatTrialDate(endsAt)}, and nothing is charged. ` +
    `To keep writing, choose Keep my plan on the Billing page.`
  );
}

/** The preview stays usable when a paid action is declined. */
export function previewRefusal(action: string): string {
  return `${action} requires a trial. See Billing for the ${TRIAL_DAYS}-day trial with a card, or keep exploring for free.`;
}

/**
 * The same refusal with the preview off, for an account whose setup has not
 * written its article yet: there is nothing to explore for free, and "setup
 * has used the one article" is not true of it.
 */
export function beforeSetupRefusal(action: string): string {
  return `${action} opens with the ${TRIAL_DAYS}-day trial. Finish setup first: it writes your first article, and the trial starts from there.`;
}
