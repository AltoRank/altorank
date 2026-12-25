"use client";

// ---------------------------------------------------------------------------
// The ask at the end of setup, or the honest note in its place
// ---------------------------------------------------------------------------
//
// Both screens that end setup before the trial - the run screen and the gate a
// returning account lands on - render this in the slot where the card is
// asked, so the decision (`asksForCard`, lib/onboarding/setup-retry.ts) is
// made once. On 2026-09-28 both real signups' first looks planned nothing and
// were asked for a card over an empty calendar, under a heading that said
// setup had finished. Nothing was broken; nothing cleared the bar. The screen
// now says that and asks for nothing. Since 2026-10-25 a first look ranks its
// topics instead of filtering them (lib/onboarding/first-look-plan.ts), so a
// new run no longer ends here; a run recorded before that still renders it.

import { TrialOffer, TrialPriceBox } from "@/components/billing/trial-offer";
import { TRIAL_DAYS, type BillingInterval, type SelfServePlan } from "@/lib/stripe";
import type { TrialOfferFacts } from "@/lib/billing/trial-offer";
import { asksForCard, type SetupEnding } from "@/lib/onboarding/setup-retry";
import { judgedRows, type EmptyPool } from "@/lib/onboarding/events";
import { trackStep } from "@/lib/onboarding/track-step";
import { currentViewport } from "@/lib/onboarding/step-props";
import { TrackStep } from "./track-step";

export const NOTHING_PLANNED_HEADING = "We did not find a clear first topic yet";

/**
 * The lede under that heading. The count is the searches a judge actually
 * decided (`judgedRows`), not every row in the pool: rows never reached were
 * not "checked", and a pool nobody could judge is never shown this at all
 * (`poolWasJudged`). The stage and the causes are for the operator, not for
 * a person deciding whether to trust us. No reply is promised: nobody is
 * waiting to write one.
 */
export function nothingPlannedLede(domain: string, pool: EmptyPool | null): string {
  const site = domain || "your site";
  const judged = pool ? judgedRows(pool) : 0;
  const checked =
    judged > 0
      ? `We read ${site} and checked ${judged.toLocaleString("en-US")} ${judged === 1 ? "search" : "searches"} your buyers make, and none was clear enough to build a first article on yet.`
      : `We read ${site} and did not find a search clear enough to build a first article on yet.`;
  return `${checked} Nothing has been charged.`;
}

export function NothingPlannedNote() {
  return (
    <div className="rounded-lg border border-line bg-bg p-4" data-testid="nothing-planned-note">
      <p className="m-0 text-sm font-medium text-ink">What happens next</p>
      <p className="m-0 mt-1.5 text-[13px] leading-[1.6] text-ink-2">
        There is nothing to pay and nothing you need to do.
      </p>
    </div>
  );
}

/** The gate's offer: the plan and interval it shares with the sticky bar, and the facts the server read. */
export interface GateOffer {
  interval: BillingInterval;
  onInterval: (next: BillingInterval) => void;
  plan?: SelfServePlan;
  onPlan?: (next: SelfServePlan) => void;
  facts: TrialOfferFacts;
  /** The site's next topics by name, for "Your next articles". */
  nextArticles?: string[];
  /** How many topics are checked and held for the trial. */
  readyTopics?: number;
}

/**
 * The trial after a setup that failed, folded shut under the free way on
 * (setup-retry.ts `offersTrialQuietly`). It is not the gate: no `gate_shown` and no sticky
 * bar, and `offer_seen` only once somebody opens it. Only for the owner, who
 * is the one person who can start it.
 */
function QuietTrial({ ending, offer, returnTo, onSeen }: { ending: SetupEnding; offer: GateOffer; returnTo: string; onSeen: () => void }) {
  return (
    <details className="mt-3" data-testid="quiet-trial">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center text-[13px] text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink [&::-webkit-details-marker]:hidden">
        Or start a {TRIAL_DAYS}-day trial
      </summary>
      <p className="m-0 mb-3 mt-1 text-[13px] leading-[1.6] text-ink-2">
        {ending === "retry"
          ? "Setup is free to run, so try that first. A trial plans articles from the topics saved for your site and starts writing them."
          : "A trial plans articles from the topics saved for your site and starts writing them. You do not need one to get help with the missing draft."}
      </p>
      <TrialPriceBox
        canBuy
        interval={offer.interval}
        onInterval={offer.onInterval}
        plan={offer.plan}
        onPlan={offer.onPlan}
        facts={offer.facts}
        nextArticles={offer.nextArticles}
        readyTopics={offer.readyTopics}
        returnTo={returnTo}
        surface="quiet_box"
        onSeen={onSeen}
      />
    </details>
  );
}

/** The card ask, or, when setup did not deliver, what is said in its place. */
export function SetupAsk({
  ending,
  canBuy,
  returnTo = "/dashboard",
  offer,
  below,
  workspaceId,
  quietTrial = false,
}: {
  ending: SetupEnding;
  canBuy: boolean;
  returnTo?: string;
  /** The gate's price box; without it, the plain offer. */
  offer?: GateOffer;
  /** Under the ask: the soft exits (email me this article). */
  below?: React.ReactNode;
  /** The site setup ran for; without it, the one in scope. */
  workspaceId?: string;
  /** Offer the trial folded shut beside an ending that does not ask for a card. */
  quietTrial?: boolean;
}) {
  // Which ending was on screen, every branch: the funnel's denominator for
  // the card ask is the endings that asked (onboarding.step).
  const shown = <TrackStep step="setup_ending_shown" workspaceId={workspaceId} props={{ ending }} />;
  // Rendered is not seen: below lg the box sits under the article, and the
  // quiet one is folded shut.
  const onSeen = () => trackStep("offer_seen", { ...(workspaceId ? { workspaceId } : {}), props: { viewport: currentViewport() } });
  const quiet = quietTrial && canBuy && offer ? <QuietTrial ending={ending} offer={offer} returnTo={returnTo} onSeen={onSeen} /> : null;
  // A retry: the button is above, it is free, and it comes first.
  if (ending === "retry")
    return (
      <>
        {shown}
        <p className="m-0 text-[12.5px] text-ink-2">Nothing has been charged, and running setup again costs nothing.</p>
        {quiet}
      </>
    );
  // The run asked something of its owner: the box above is the way on.
  if (ending === "proposal" || ending === "owner-question")
    return (
      <>
        {shown}
        <p className="m-0 text-[12.5px] text-ink-2">Nothing has been charged, and nothing is written until you say so.</p>
      </>
    );
  // The free attempt may already be spent. Never offer an ineligible retry,
  // and never make a subscription the remedy for a missing first article: the
  // way to get help is said first, and the trial is folded under it.
  if (ending === "first-failed" || ending === "no-article" || ending === "recovering" || ending === "provider-down") {
    return (
      <>
        {shown}
        <div className="rounded-[10px] border border-line bg-panel p-5" data-testid="setup-recovery">
          <p className="m-0 text-sm font-medium">Nothing has been charged.</p>
          <p className="mt-2 text-sm text-ink-2">
            Email us with your website address so we can look into the missing draft.
          </p>
          <a className="inline-flex min-h-11 items-center text-sm text-accent-ink underline underline-offset-4"
            href="mailto:hello@altorank.co?subject=Help%20with%20my%20first%20draft">hello@altorank.co</a>
        </div>
        {quiet}
      </>
    );
  }
  if (!asksForCard(ending))
    return (
      <>
        {shown}
        <NothingPlannedNote />
      </>
    );
  // The gate is the card ask: shown is when this renders it (onboarding.step).
  return (
    <>
      {shown}
      <TrackStep step="gate_shown" />
      {offer ? (
        <TrialPriceBox
          canBuy={canBuy}
          interval={offer.interval}
          onInterval={offer.onInterval}
          plan={offer.plan}
          onPlan={offer.onPlan}
          facts={offer.facts}
          nextArticles={offer.nextArticles}
          readyTopics={offer.readyTopics}
          returnTo={returnTo}
          onSeen={onSeen}
        />
      ) : (
        <TrialOffer canBuy={canBuy} returnTo={returnTo} surface="price_box" />
      )}
      {below}
    </>
  );
}
