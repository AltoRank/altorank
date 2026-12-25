// ---------------------------------------------------------------------------
// When the setup screen may offer to run setup again
// ---------------------------------------------------------------------------
//
// A retry is the whole setup again: the site read, the keyword research, the
// plan and a draft, about $0.22 of provider calls. The gate screen used to
// offer it whenever the latest run's own record listed no draft - which is
// not the same thing as the site having no article. On a later visit the
// page said "draft not ready" while the email had already said it was, and
// "Try again" paid for a second setup to replace an article that existed.
//
// So the rule is two facts, both required:
//
//   no first article   a fact about the workspace (an article row exists),
//                      read by lib/onboarding/first-article.ts, and no article
//                      being written right now either
//   the run fell short it ended in error, stopped responding, produced
//                      nothing, or its draft step failed. A run that decided
//                      not to write (no keyword clear enough, the allowance
//                      spent) did its job; running it again buys the same
//                      answer.
//
// Pure and client-safe: the wizard reads it on the live run, the page on the
// stored one.

import { recoveryStage } from "./recovery";
import { isTerminal, onboardingOutcome, providerDown, stateFromRun, type OnboardingRunSnapshot, type OnboardingState } from "./events";

/** The stored run as the state the screen renders, or null when there has never been one. */
export function runStateOf(snapshot: OnboardingRunSnapshot | null | undefined): OnboardingState | null {
  if (!snapshot?.run) return null;
  return stateFromRun(snapshot.run, snapshot.article, { stale: snapshot.stale });
}

/** The run is over and did not do what setup is for. */
export function setupFellShort(state: OnboardingState): boolean {
  if (!isTerminal(state)) return false;
  const outcome = onboardingOutcome(state);
  if (outcome.tone === "error") return true;
  if (outcome.tone === "partial" && !outcome.produced) return true;
  return state.steps.some((s) => s.phase === "drafting" && s.status === "failed");
}

/**
 * What the server knows about setup before the trial, for the gate screen.
 * Read on the page (app/(setup)/onboarding/page.tsx); the screen only renders
 * it.
 *
 *   setupAllowed    the spend gate would let this account start setup again
 *                   (canSpend with action "setup" - the same question
 *                   /api/onboard/start asks before it starts one)
 *   firstAttempted  the one pre-trial article has been claimed: attempted,
 *                   whether or not it was written (claimPreTrialDraft)
 *   hasTopics       the site has saved keywords a trial could plan from
 */
export type PreTrialSetup = { setupAllowed: boolean; firstAttempted: boolean; hasTopics: boolean };

/** Nothing about the trial stands in the way: self-host, a plan, an operator. */
export const OPEN_SETUP: PreTrialSetup = { setupAllowed: true, firstAttempted: false, hasTopics: false };

/**
 * Whether to offer running setup again.
 *
 * `run` null means setup never ran for this site (it was skipped), and then
 * the offer is the first run rather than a second one.
 *
 * Never when the spend gate would refuse it. A first draft that failed after
 * its research was bought keeps its claim, so setup cannot run again before
 * the trial - and the screen offered "Run setup again" anyway, a button the
 * server refused every time, with a sentence about a first article that did
 * not exist (round-5 review). The screen asks the gate's answer, not its own.
 */
export function offerSetupRetry(
  run: OnboardingState | null,
  fact: { hasArticle: boolean; writing: boolean; setupAllowed: boolean },
): boolean {
  if (fact.hasArticle || fact.writing) return false;
  if (!fact.setupAllowed) return false;
  if (!run) return true;
  return setupFellShort(run);
}

/**
 * The first article was attempted and there is none: its run failed after
 * the research was bought. Offer support when a retry is unavailable.
 */
export function firstArticleFailed(fact: { hasArticle: boolean; writing: boolean; firstAttempted: boolean }): boolean {
  return !fact.hasArticle && !fact.writing && fact.firstAttempted;
}

/**
 * How setup ended, as the screen before the trial has to say it. One answer,
 * read by the gate screen and the run screen alike, so neither can ask for a
 * card the other would not.
 *
 *   article          the first article exists: show its shape, ask for the card
 *   writing          it is being written right now
 *   provider-down    the run fell short because a provider did not answer:
 *                    our side, not the site. No retry button (it would buy
 *                    the same outage) and no card; the server tries again
 *                    tonight when it may (lib/onboarding/provider-retry.ts)
 *   retry            the run fell short and setup may run again
 *   first-failed     the one pre-trial article was attempted and failed on our
 *                    side; offer support
 *   nothing-planned  the run finished without failing and nothing on the site
 *                    cleared the bar (runStatusFrom). No card ask: there is
 *                    nothing behind it, and a person follows up by email
 *   no-article       anything else that ended without an article
 *   proposal         the run found a topic it could not check against a
 *                    published article, so it started nothing by itself: the
 *                    topic is shown with why, and "Write this" writes it
 *                    (lib/onboarding/first-look-plan.ts `needs_owner_input`)
 *   owner-question   nothing says what the site sells (too little text, no
 *                    profile): the owner is asked, and the run goes again
 *                    from their answer
 *
 * `nothing-planned` exists because both real signups ended there on
 * 2026-09-28 and were shown "Setup finished without writing an article. The
 * trial opens the calendar" beside a card form, over an empty calendar.
 */
export type SetupEnding = "article" | "writing" | "provider-down" | "recovering" | "retry" | "first-failed" | "nothing-planned" | "no-article" | "proposal" | "owner-question";

export function setupEnding(
  run: OnboardingState | null,
  fact: {
    hasArticle: boolean;
    writing: boolean;
    setupAllowed: boolean;
    firstAttempted: boolean;
    /**
     * The overnight sweep will still pick this run up (provider-retry-gate.ts
     * `providerRetryWindowOpen`). Unknown counts as open: a run the screen
     * just watched end is inside it.
     */
    providerRetryOpen?: boolean;
  },
): SetupEnding {
  if (fact.hasArticle) return "article";
  if (fact.writing) return "writing";
  // What the run asked of its owner comes before any retry: a retry buys the
  // same question again, and the answer is one click or one sentence.
  const planning = run && isTerminal(run) && !run.error ? run.steps.find((s) => s.phase === "planning") : undefined;
  if (planning?.cause === "needs_owner_input" && planning.proposal && !fact.firstAttempted) return "proposal";
  if (planning?.cause === "needs_business" && fact.setupAllowed) return "owner-question";
  // Only when the promise behind it is kept: the spend gate would let the
  // sweep start the run, and the run is not too old for the sweep. Outside
  // that, the ordinary endings below, with a retry button where the gate
  // allows one, instead of a dead end promising a retry that never comes
  // (review, 2026-10-12).
  if (run && isTerminal(run) && fact.setupAllowed && !fact.firstAttempted && fact.providerRetryOpen !== false && recoveryStage(run)) {
    return providerDown(run) ? "provider-down" : "recovering";
  }
  if (offerSetupRetry(run, fact)) return "retry";
  if (firstArticleFailed(fact)) return "first-failed";
  if (run && isTerminal(run) && onboardingOutcome(run).tone === "nothing_planned") return "nothing-planned";
  return "no-article";
}

/**
 * Whether the screen asks for a card. Never over a run that planned nothing,
 * and never beside "Run setup again": a retry is free, nothing was written,
 * and on 2026-10-12 a first-time owner whose setup failed on our side (a
 * provider's 402) was shown "Setup did not finish / Nothing was written" with
 * the full card ask directly under the retry button.
 */
export function asksForCard(ending: SetupEnding): boolean {
  return ending === "article" || ending === "writing";
}

/** The sticky bar and the offer must share the same eligibility. */
export const asksWithOffer = asksForCard;

/**
 * Whether the trial is offered folded shut, under the free way on, where the
 * screen does not ask for a card. Setup that failed left nobody a way to buy:
 * the trial was not on the screen at all (2026-12-24).
 *
 * Only where a trial has something to write from. A trial start runs no setup:
 * it plans the month from the keywords already saved and drafts the week
 * (lib/plan/resume-week.ts), so a site with none saved would hand over a card
 * for an empty calendar. And never after an outage of ours, whatever ending it
 * has aged into: trial days would be spent on it, and the free overnight retry
 * runs only before the trial (provider-retry-gate.ts).
 *
 *   retry, first-failed, no-article   offered. The free way on (run it again,
 *                                     or write to us) is said first
 *   provider-down, recovering         not: the free retry is due tonight
 *   nothing-planned                   not: nothing cleared the bar
 *   proposal, owner-question          not: one free click or answer is next
 */
export function offersTrialQuietly(ending: SetupEnding, run: OnboardingState | null, hasTopics: boolean): boolean {
  if (!hasTopics || (run && providerDown(run))) return false;
  return ending === "retry" || ending === "first-failed" || ending === "no-article";
}
