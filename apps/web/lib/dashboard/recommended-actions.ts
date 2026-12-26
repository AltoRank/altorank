// ---------------------------------------------------------------------------
// What to do next, and what it costs not to
// ---------------------------------------------------------------------------
//
// The dashboard's empty states used to be instructions ("Connect Search
// Console"). An instruction with no consequence is easy to ignore, and the
// consequences here are real: an approved article with no CMS is a draft
// forever, a plan with nothing on it means the cron writes nothing. Each card
// names the state, the consequence, and the one action that changes it.
//
// Derived from state the page already has. Nothing is fetched to decide what
// to recommend, and nothing is recommended on a guess.

import { TRIAL_DAYS } from "@/lib/stripe";

export interface DashboardState {
  cmsConnected: boolean;
  gscConnected: boolean;
  pendingReviews: number;
  /** Planned entries with no article yet. */
  scheduledCount: number;
  /**
   * Keywords on the workspace, of any status.
   *
   * Without this the empty-plan card offered "Plan" to a workspace with nothing
   * to plan: the action ran, scheduled nothing, and reported "no keyword
   * qualifies or the plan is full" - a button that cannot work, failing quietly
   * after the click. An empty plan has two different causes and they need
   * different actions.
   */
  keywordCount: number;
  /**
   * Drafts already written and not yet published (in review or approved).
   * With the calendar's open entries all written, `scheduledCount` is 0 and
   * the plan is not empty: it is used up. The card said "Nothing is
   * scheduled. An empty plan..." beside eight fresh drafts.
   */
  draftsWritten?: number;
  /**
   * The wizard was opened for this site and never finished or skipped.
   *
   * The layout only bounces to /onboarding while the workspace has no
   * `business_profile`, and step 1's Continue writes one - so anybody who left
   * from step 2 onwards is never sent back, and nothing in the app links to
   * /onboarding. The plan and the first draft are written by the wizard's last
   * screen, so that account sits on a dashboard of dashes with no way back to
   * the thing that would fill it. This card is the way back.
   */
  setupUnfinished: boolean;
  /**
   * The oldest draft in review for this site, when there is one.
   *
   * With setup unfinished this is the draft the generate cron wrote while
   * nobody was looking (the crons do not wait for the wizard), and the card
   * says so: the person who left at the CMS step is the one who can approve
   * it, and nothing in "finish setup" tells them it exists.
   */
  reviewDraftId?: string | null;
  /**
   * A checkout's follow-up is owed to this site and has not finished
   * (`workspaces.trial_resume_key` set, `trial_resumed_at` not yet): the
   * month is being topped up and the week's drafts started
   * (lib/plan/resume-week.ts). The calendar is empty for those minutes, and
   * the page said "Nothing is scheduled ... Plan" to somebody who had just
   * entered a card and been emailed that their week was being written.
   */
  trialPlanning?: boolean;
  /**
   * The free preview: what a trial would write next (lib/onboarding/
   * ready-topics.ts). Null outside it, where the plan can be filled for real.
   */
  ready?: { count: number; names: string[] } | null;
}

/** "“a”, “b” and “c”". */
function quoted(names: string[]): string {
  const q = names.map((n) => `“${n}”`);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}

export interface RecommendedAction {
  id: "finish-setup" | "connect-cms" | "connect-gsc" | "review-drafts" | "plan-month" | "research-keywords" | "trial-planning" | "ready-topics";
  title: string;
  /** What happens if this is left undone, in one sentence. */
  consequence: string;
  cta: string;
  /** Where the action lives, when it is a page. */
  href?: string;
  /** In-place action, when it is not. Handled by the strip's client component. */
  run?: "plan" | "trial";
  /** A second, quieter link beside the action, for the one card that has two places to go. */
  aside?: { label: string; href: string };
}

export function recommendedActions(state: DashboardState): RecommendedAction[] {
  const out: RecommendedAction[] = [];

  // Before anything else: an unfinished wizard is the cause of most of the
  // other cards, and finishing it does in one screen what they ask for one at
  // a time.
  if (state.setupUnfinished) {
    out.push(
      state.reviewDraftId
        ? {
            id: "finish-setup",
            title: "Setup was never finished",
            consequence:
              "Setup stopped before the last screen, and your first article is waiting for review. Nothing publishes until you approve it, and nothing else is planned until setup runs.",
            cta: "Finish setup",
            href: "/onboarding",
            aside: { label: "Review the draft", href: `/content/${state.reviewDraftId}` },
          }
        : {
            id: "finish-setup",
            title: "Setup was never finished",
            consequence:
              "The month of scheduled articles and the first draft are written by the last screen of setup, so this site has nothing planned and nothing in review until it runs.",
            cta: "Finish setup",
            href: "/onboarding",
          },
    );
  }

  // Drafts next: they are the only item here that is waiting on a person.
  if (state.pendingReviews > 0) {
    out.push({
      id: "review-drafts",
      title: `${state.pendingReviews} draft${state.pendingReviews === 1 ? " is" : "s are"} waiting for your yes`,
      consequence: "Nothing publishes without your approval, so an unread draft is an article that never ships.",
      cta: "Review",
      // One waiting: open it. Several: the list, filtered to them. It went to
      // the unfiltered list, a click short of either.
      href:
        state.pendingReviews === 1 && state.reviewDraftId
          ? `/content/${state.reviewDraftId}`
          : "/articles?status=review",
    });
  }
  if (!state.cmsConnected) {
    out.push({
      id: "connect-cms",
      // "Connect" led to /connect, where every CMS tile offers "Request
      // integration" (lib/cms/connectable.ts: connections are set up with the
      // customer until each connector has published to a live site). The card
      // now says that, so the button keeps the promise it makes.
      title: "Publishing is not set up yet",
      consequence:
        "We connect your CMS with you. Until then, each approved article goes out as Markdown or HTML that you paste into your site.",
      cta: "Set up publishing",
      href: "/connect",
    });
  }
  if (state.scheduledCount === 0 && state.trialPlanning) {
    // Not an empty plan: one being made. No "Plan" button, which would run a
    // second planner beside the one already working.
    out.push({
      id: "trial-planning",
      title: "Your trial's articles are being planned",
      consequence:
        "The rest of this week is being planned and written now. It takes a few minutes; the calendar fills as topics are chosen, and we email you when the drafts are ready.",
      cta: "Open the calendar",
      href: "/content",
    });
  } else if (state.ready && state.ready.names.length > 0) {
    // One free article is written and the rest wait for the trial. "No more
    // articles queued" said there was nothing next, over topics already
    // chosen and checked.
    const { count, names } = state.ready;
    out.push({
      id: "ready-topics",
      title: `${count} ${count === 1 ? "topic is" : "topics are"} ready to write`,
      consequence: `${count > names.length ? "First" : "Next"}: ${quoted(names)}. A ${TRIAL_DAYS}-day trial starts writing ${count === 1 ? "it" : "them"} for you to review.`,
      cta: "See the trial",
      run: "trial",
    });
  } else if (state.scheduledCount === 0) {
    // An empty plan has two causes and they need different actions. Offering
    // "Plan" with no keywords ran the action, scheduled nothing, and reported
    // "no keyword qualifies or the plan is full" after the click: a button that
    // could not work, failing quietly once pressed.
    out.push(
      state.keywordCount === 0
        ? {
            id: "research-keywords",
            title: "No keywords yet, so nothing can be scheduled",
            consequence:
              "The plan is built from keywords this site can realistically rank for. Until there are some, planning has nothing to place and no draft is written on any day.",
            cta: "Research",
            href: "/keywords",
          }
        : (state.draftsWritten ?? 0) > 0
          ? {
              id: "plan-month",
              title: "No more articles queued",
              consequence: `Everything on the plan is written: ${state.draftsWritten === 1 ? "1 draft is" : `${state.draftsWritten} drafts are`} with you. Plan the next ones so a new draft keeps arriving after them.`,
              cta: "Plan",
              run: "plan",
            }
          : {
              id: "plan-month",
              title: "Nothing is scheduled",
              consequence:
                "An empty plan means no draft is written on any day; plan your month so the calendar has something to keep.",
              cta: "Plan",
              run: "plan",
            },
    );
  }
  if (!state.gscConnected) {
    out.push({
      id: "connect-gsc",
      title: "Search Console not connected",
      // The one Search Console card on a disconnected Dashboard: the four
      // cards that need it are not rendered, so this says what they would show.
      consequence:
        "Connecting shows the clicks Google reports, your best articles, index coverage and pages competing for the same search; until then keyword research runs on estimates.",
      cta: "Connect",
      href: "/connect",
    });
  }
  return out;
}
