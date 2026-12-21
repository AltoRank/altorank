// ---------------------------------------------------------------------------
// The signup funnel, for the operator's Funnel page and a user's own page
// ---------------------------------------------------------------------------
//
// One journey per signed-up user, built from rows the product already writes:
//
//   auth.users                 when they signed up
//   system_events `signup`     where they came from (./user-origin.ts)
//   system_events `onboarding.step`  each step the wizard, the gate and the
//                              checkout reached (lib/onboarding/step-names.ts)
//   onboarding_runs            how each first look ended, and whether it wrote
//   articles                   a draft at all, from a run or the nightly cron
//   accounts                   the plan Stripe's webhook mirrored, and the
//                              "how did you hear of us" answer
//   workspaces                 the platform the first site runs on, and its language
//   gate_visits                each later day the gate was shown again
//
// Nothing is estimated: a stage is reached when its own row exists, and a
// stage with no row is not filled in from a later one. Pure: the pages read
// the rows, this reads them.

import { GATE_REASONS, SETUP_ENDINGS, type GateReason } from "@/lib/onboarding/step-props";
import type { SetupEnding } from "@/lib/onboarding/setup-retry";
import type { UserOrigin } from "./user-origin";

/**
 * The stages of a signup, in the order one meets them.
 *
 * The funnel is not a single line. A draft is shown behind the gate or in
 * the cardless preview, never both; the offer sits on either; a trial can be
 * clicked from Billing or the Articles page with no offer event; Stripe can
 * mirror a plan nobody clicked for here. So a stage says what it is contained
 * in: `within` names the earlier stage every account at this one must have
 * passed, and only then is "share of that stage" a number about something.
 * A stage without it stands beside the ones above, and prints a share of the
 * signups alone.
 */
export const FUNNEL_STAGES = [
  { key: "signed_up", label: "Signed up" },
  { key: "wizard_opened", label: "Opened setup", within: "signed_up" },
  { key: "site_read", label: "Site read", within: "wizard_opened" },
  { key: "run_started", label: "First look started", within: "site_read" },
  { key: "draft_written", label: "Draft written", within: "run_started" },
  // Two doors to the same draft, by the account's state when it was written.
  { key: "gate_shown", label: "Gate rendered" },
  { key: "preview_opened", label: "Preview opened" },
  // The first thing the account chose to do with a draft we wrote (CHOSEN_ACTS).
  { key: "draft_used", label: "Used the draft", within: "draft_written" },
  { key: "offer_seen", label: "Offer visible" },
  { key: "trial_clicked", label: "Clicked start trial" },
  { key: "trial_started", label: "Trial started" },
  // An active plan sets the trial stage too (buildJourney), so this one is inside it.
  { key: "paid", label: "Paying", within: "trial_started" },
] as const satisfies ReadonlyArray<{ key: string; label: string; within?: string }>;
export type FunnelStageKey = (typeof FUNNEL_STAGES)[number]["key"];

/**
 * What counts as using a draft: the account edited it, took it away, or
 * approved it. Opening the editor is left out on purpose. The setup screen's
 * one button leads there, so an open is the path we lit, not a choice; the
 * draft itself is our work, not theirs. `preview_draft_saved` is recorded only
 * in the cardless preview, so an edit saved during a trial is not seen here.
 */
export const CHOSEN_ACTS = ["preview_draft_saved", "article_copied", "article_approved"] as const;
export type ChosenAct = (typeof CHOSEN_ACTS)[number];
export const CHOSEN_ACT_LABEL: Record<ChosenAct, string> = {
  preview_draft_saved: "Edited and saved",
  article_copied: "Copied it out",
  article_approved: "Approved it",
};
const isChosenAct = (step: string): step is ChosenAct => (CHOSEN_ACTS as readonly string[]).includes(step);

/** The onboarding.step name that marks each stage, where a step does. */
const STEP_OF_STAGE: Partial<Record<FunnelStageKey, string>> = {
  wizard_opened: "wizard_opened",
  site_read: "site_read_finished",
  run_started: "run_started",
  gate_shown: "gate_shown",
  preview_opened: "preview_opened",
  offer_seen: "offer_seen",
  trial_clicked: "trial_clicked",
  trial_started: "trial_started",
};

/**
 * Steps only a person in the app can cause, so one of them on a later day is
 * a return. Left out on purpose: the site read and the run (the server's, and
 * a run can be the overnight retry), the session and the trial (Stripe's
 * webhook), and anything written with no browser there.
 */
const PRESENCE_STEPS: ReadonlySet<string> = new Set([
  "site_added", "wizard_opened", "profile_shown", "competitor_step_done", "plan_clicked",
  "gate_shown", "preview_opened", "preview_action_blocked", "preview_draft_saved",
  "trial_clicked", "checkout_redirecting", "checkout_mounted", "checkout_closed",
  "checkout_returned", "checkout_cancelled", "setup_ending_shown", "offer_seen",
  "gate_answer", "article_opened", "article_copied", "article_approved", "next_up_clicked",
]);

/** Our own addresses and test signups: the same test the signup export applies. */
const INTERNAL_EMAIL = /(altorank|supalabs|sensefound|mikececco|example[.]|[+]test|@test)/i;
export function isInternalEmail(email: string | null | undefined): boolean {
  return INTERNAL_EMAIL.test(email ?? "");
}

export interface FunnelUser {
  id: string;
  email: string | null;
  createdAt: string;
}
export interface FunnelStepEvent {
  account_id?: string | null;
  created_at: string;
  context: unknown;
}
export interface FunnelRun {
  account_id: string;
  workspace_id?: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  article_id: string | null;
  keywords_found: number | null;
  phases: unknown;
  error: string | null;
}
export interface FunnelAccount {
  id: string;
  plan_status: string | null;
  attribution_source: string | null;
}

/**
 * What a signup arrived with and on, beyond its source: read once, off the
 * signup event and the first site. Every field is null (or empty) when it was
 * not recorded, which is every signup from before the field existed.
 */
export interface SignupFacts {
  /** The free tools run in the visit that signed up, by slug. */
  tools: string[];
  /** utm_campaign on the signup link. */
  campaign: string | null;
  device: string | null;
  /** The app whose own browser opened the page. */
  inApp: string | null;
  /** The browser's first language, region dropped ("pt" for pt-BR and pt-PT). */
  browserLanguage: string | null;
  /** The platform the first site was detected on. */
  platform: string | null;
  /** The language the first site is written in. */
  siteLanguage: string | null;
}
const NO_FACTS: SignupFacts = { tools: [], campaign: null, device: null, inApp: null, browserLanguage: null, platform: null, siteLanguage: null };

export interface Journey {
  userId: string;
  email: string | null;
  createdAt: string;
  site: string | null;
  origin: UserOrigin;
  /** The landing page of the visit, else the page signup was clicked on. */
  page: string | null;
  /** The account's own answer to "how did you hear of us", if it gave one. */
  declared: string | null;
  /** When each stage was reached; absent when it was not. */
  at: Partial<Record<FunnelStageKey, string>>;
  /** Stages known only from the plan on the account: reached, at a time nobody recorded. */
  undated: FunnelStageKey[];
  /** The last stage reached, in funnel order. */
  furthest: FunnelStageKey;
  /** How the newest first look ended, in the run's own words, when it wrote nothing. */
  runOutcome: string | null;
  runs: number;
  firstRun: "wrote" | "recovered" | "running" | "missed" | null;
  checkouts: CheckoutAttempt[];
  /** Actions in the first 24h of a confirmed trial, independent of each other. */
  trialActions: { opened: boolean; copied: boolean; approved: boolean };
  /** Which chosen act came first, at `at.draft_used`; null when there was none. */
  firstUse: ChosenAct | null;
  facts: SignupFacts;
  /** Drafts written for the account, from a run or the cron. */
  drafts: number;
  /** UTC days somebody on the account did something in the app, the signup day included. */
  activeDays: number;
  /** The first recorded act on a UTC day after the signup day; null when there is none. */
  returnedAt: string | null;
  /** Why the trial was not started, as the account picked it. */
  gateAnswer: { reason: GateReason; via: string | null } | null;
  /** The last ending the setup screen showed. */
  ending: SetupEnding | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const earliest = (a: string | undefined, b: string | null | undefined): string | undefined =>
  !b ? a : !a || b < a ? b : a;

export interface FunnelArticle {
  id: string;
  workspace_id: string;
  status: string;
  word_count: number | null;
  created_at: string;
}

// Historical evidence survives archiving. A row is created before drafting
// begins, so its existence alone cannot establish that an article was written.
const WRITTEN = new Set(["review", "approved", "scheduled", "live", "archived"]);
export function wasWritten(article: FunnelArticle): boolean {
  return WRITTEN.has(article.status) && (article.word_count ?? 0) > 0;
}

/** Pass one account's articles and runs, across all of its sites. */
export function draftEvidence<T extends FunnelRun>(articles: FunnelArticle[], runs: T[]) {
  const siteOf = new Map<string, string>();
  let first: string | undefined;
  for (const article of articles) {
    if (!wasWritten(article)) continue;
    first = earliest(first, article.created_at);
    siteOf.set(article.id, article.workspace_id);
  }
  return {
    firstArticleAt: first ?? null,
    drafts: siteOf.size,
    runs: runs.map((run) => {
      if (!run.article_id) return run;
      const site = siteOf.get(run.article_id);
      return site && site === run.workspace_id ? run : { ...run, article_id: null };
    }),
  };
}

/** Each user's first time at each onboarding step, by user id then step name. */
export function firstStepsByUser(
  events: FunnelStepEvent[],
  accountOf?: (userId: string) => string | null | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const e of events) {
    const ctx = e.context && typeof e.context === "object" ? (e.context as Record<string, unknown>) : null;
    const userId = str(ctx?.userId);
    const step = str(ctx?.step);
    if (!userId || !step) continue;
    // A user can also be a teammate in a different account. Preserve
    // older user-only steps, but never borrow a known foreign account’s.
    if (accountOf && e.account_id && e.account_id !== accountOf(userId)) continue;
    const steps = out.get(userId) ?? new Map<string, string>();
    const seen = steps.get(step);
    if (!seen || e.created_at < seen) steps.set(step, e.created_at);
    out.set(userId, steps);
  }
  return out;
}

/** A webhook has an account but no user. Never attribute it by matching a click. */
type CheckoutAttempt = {
  ready?: string;
  ui?: "hosted" | "embedded";
  steps: Set<string>;
};
type AccountActivity = {
  trial?: string;
  /** `when` is the row's own timestamp, kept as written so a stage can carry it. */
  actions: { step: string; at: number; when: string }[];
  checkouts: Map<string, CheckoutAttempt>;
  /** When a person was in the app: one timestamp per presence step (PRESENCE_STEPS). */
  presence: string[];
  /** The first trial refusal recorded, and where it was given. */
  gateAnswer?: { reason: GateReason; via: string | null; when: string };
  /** The newest setup ending shown. */
  ending?: { ending: SetupEnding; when: string };
};

export function accountActivity(events: FunnelStepEvent[]) {
  const byAccount = new Map<string, AccountActivity>();
  for (const { account_id, created_at, context } of events) {
    if (!account_id || !context || typeof context !== "object") continue;
    const ctx = context as Record<string, unknown>;
    const step = str(ctx.step);
    if (!step) continue;
    const activity: AccountActivity = byAccount.get(account_id) ?? { actions: [], checkouts: new Map(), presence: [] };
    const id = str(ctx.checkoutId);
    let kept = false;
    if (PRESENCE_STEPS.has(step)) {
      activity.presence.push(created_at);
      kept = true;
    }
    if (step === "gate_answer" && (GATE_REASONS as readonly unknown[]).includes(ctx.reason)) {
      if (!activity.gateAnswer || created_at < activity.gateAnswer.when) {
        activity.gateAnswer = { reason: ctx.reason as GateReason, via: str(ctx.via), when: created_at };
      }
    }
    if (step === "setup_ending_shown" && (SETUP_ENDINGS as readonly unknown[]).includes(ctx.ending)) {
      if (!activity.ending || created_at > activity.ending.when) {
        activity.ending = { ending: ctx.ending as SetupEnding, when: created_at };
      }
    }
    if (step.startsWith("checkout_") && id) {
      const attempt: CheckoutAttempt = activity.checkouts.get(id) ?? { steps: new Set() };
      attempt.steps.add(step);
      if (step === "checkout_ready" && (ctx.checkout === "hosted" || ctx.checkout === "embedded")) {
        attempt.ready = earliest(attempt.ready, created_at);
        attempt.ui = ctx.checkout;
      }
      activity.checkouts.set(id, attempt);
    } else if (step === "trial_started") activity.trial = earliest(activity.trial, created_at);
    else if (step === "article_opened" || isChosenAct(step)) {
      activity.actions.push({ step, at: Date.parse(created_at), when: created_at });
    } else if (!kept) continue;
    byAccount.set(account_id, activity);
  }
  return byAccount;
}

/**
 * Why a first look wrote no article: the detail of the phase that did not
 * finish, as the run recorded it. Null for a run that wrote one.
 */
export function runOutcome(run: FunnelRun | undefined): string | null {
  if (!run || run.article_id) return null;
  if (run.status === "running") return "Still running";
  if (run.error) return run.error;
  const phases = Array.isArray(run.phases) ? (run.phases as Array<Record<string, unknown>>) : [];
  const stuck = phases.find((p) => p.status && p.status !== "done");
  const detail = str(stuck?.detail);
  if (detail) return `${str(stuck?.phase) ?? "run"}: ${detail}`;
  return `Finished ${run.status} with no article`;
}

/**
 * A run outcome with its numbers and names taken out, so "23 keywords kept of
 * 67" and "15 keywords kept of 19" count as one reason.
 */
export function outcomeReason(outcome: string): string {
  return outcome.replace(/\d+([.,]\d+)?/g, "N").replace(/\s+/g, " ").slice(0, 110);
}

export function buildJourney(input: {
  user: FunnelUser;
  origin: UserOrigin;
  page: string | null;
  account: FunnelAccount | undefined;
  site: string | null;
  steps: Map<string, string> | undefined;
  runs: FunnelRun[];
  activity?: AccountActivity;
  /** created_at of the account's first article, from a run or the cron. */
  firstArticleAt: string | null;
  facts?: Partial<SignupFacts>;
  /** Drafts written for the account. */
  drafts?: number;
  /** Other times a person was in the app, with no step of their own: the gate's later days. */
  visits?: string[];
}): Journey {
  const { user, steps, account } = input;
  const runs = [...input.runs].sort((a, b) => a.started_at.localeCompare(b.started_at));
  const at: Journey["at"] = { signed_up: user.createdAt };
  for (const stage of FUNNEL_STAGES) {
    const step = STEP_OF_STAGE[stage.key];
    const seen = step ? steps?.get(step) : undefined;
    if (seen) at[stage.key] = seen;
  }
  const trial = earliest(at.trial_started, input.activity?.trial);
  if (trial) at.trial_started = trial;
  const start = trial ? Date.parse(trial) : NaN;
  const inDay = (name: string) => input.activity?.actions.some(
    ({ step, at }) => step === name && at >= start && at < start + 86_400_000,
  ) ?? false;
  // The run row is the server's own record of a start; the step event can be
  // missing for runs older than the event.
  at.run_started = earliest(at.run_started, runs[0]?.started_at);
  const wrote = runs.find((r) => r.article_id);
  at.draft_written = earliest(wrote?.finished_at ?? undefined, input.firstArticleAt);
  // The account's first chosen act, whenever it came: in the preview before a
  // trial, or after one. Acts are the account's, so a teammate's counts.
  const signedUp = Date.parse(user.createdAt);
  const firstUse = (input.activity?.actions ?? [])
    .filter((a) => isChosenAct(a.step) && a.at >= signedUp)
    .sort((a, b) => a.at - b.at)[0];
  if (firstUse) at.draft_used = firstUse.when;
  // Stripe's webhook mirrors the plan onto the account without a time of its
  // own here: the stage is reached, and its time is marked as not recorded.
  const undated: FunnelStageKey[] = [];
  const fromPlan = (key: FunnelStageKey) => {
    if (at[key]) return;
    at[key] = at.trial_clicked ?? user.createdAt;
    undated.push(key);
  };
  if (account?.plan_status === "trialing" || account?.plan_status === "active") fromPlan("trial_started");
  if (account?.plan_status === "active") fromPlan("paid");
  for (const key of Object.keys(at) as FunnelStageKey[]) if (!at[key]) delete at[key];

  let furthest: FunnelStageKey = "signed_up";
  for (const stage of FUNNEL_STAGES) if (at[stage.key]) furthest = stage.key;

  // A return is something a person did on a later UTC day than they signed up.
  const signupDay = user.createdAt.slice(0, 10);
  const present = [...(input.activity?.presence ?? []), ...(input.visits ?? [])]
    .filter((t) => t >= user.createdAt)
    .sort();
  const returnedAt = present.find((t) => t.slice(0, 10) > signupDay) ?? null;

  return {
    userId: user.id,
    email: user.email,
    createdAt: user.createdAt,
    site: input.site,
    origin: input.origin,
    page: input.page,
    declared: str(account?.attribution_source),
    at,
    undated,
    furthest,
    runOutcome: at.draft_written ? null : runOutcome(runs[runs.length - 1]),
    runs: runs.length,
    firstRun: !runs.length ? null : runs[0].article_id ? "wrote" : wrote ? "recovered" : runs[0].status === "running" ? "running" : "missed",
    checkouts: Array.from(input.activity?.checkouts.values() ?? []).filter(({ ready }) => {
      if (!ready) return false;
      const elapsed = Date.parse(ready) - Date.parse(user.createdAt);
      return elapsed >= 0 && elapsed < 7 * 86_400_000;
    }),
    trialActions: { opened: inDay("article_opened"), copied: inDay("article_copied"), approved: inDay("article_approved") },
    firstUse: firstUse && isChosenAct(firstUse.step) ? firstUse.step : null,
    facts: { ...NO_FACTS, ...input.facts },
    drafts: input.drafts ?? 0,
    activeDays: new Set([signupDay, ...present.map((t) => t.slice(0, 10))]).size,
    returnedAt,
    gateAnswer: input.activity?.gateAnswer ? { reason: input.activity.gateAnswer.reason, via: input.activity.gateAnswer.via } : null,
    ending: input.activity?.ending?.ending ?? null,
  };
}

/** Outcomes can overlap. A reopened session may have been closed before it completed. */
export function checkoutRows(journeys: Journey[]) {
  const sessions = new Set(journeys.flatMap((j) => j.checkouts));
  return (["hosted", "embedded"] as const).flatMap((ui) => {
    const group = Array.from(sessions).filter((s) => s.ui === ui);
    const count = (step: string) => group.filter((s) => s.steps.has(step)).length;
    return group.length ? [{
      ui, ready: group.length,
      handoff: count(ui === "hosted" ? "checkout_redirecting" : "checkout_mounted"),
      closed: count("checkout_closed"), failed: count("checkout_failed"),
      completed: count("checkout_completed"), expired: count("checkout_expired"),
    }] : [];
  });
}

/** Allow seven days to start plus one day to act. Plan-only dates cannot time a trial. */
export function activationCounts(journeys: Journey[], now: Date) {
  const day = 86_400_000;
  const mature = journeys.filter((j) => Date.parse(j.createdAt) <= now.getTime() - 8 * day);
  const trials = mature.filter((j) => {
    if (!j.at.trial_started || j.undated.includes("trial_started")) return false;
    const elapsed = Date.parse(j.at.trial_started) - Date.parse(j.createdAt);
    return elapsed >= 0 && elapsed < 7 * day;
  });
  return {
    mature: mature.length,
    trials: trials.length,
    opened: trials.filter((j) => j.trialActions.opened).length,
    copied: trials.filter((j) => j.trialActions.copied).length,
    approved: trials.filter((j) => j.trialActions.approved).length,
    used: trials.filter((j) => j.trialActions.copied || j.trialActions.approved).length,
  };
}

export interface FunnelRow {
  key: FunnelStageKey;
  label: string;
  /** Users with this stage's own row. */
  reached: number;
  /** Share of the whole cohort, 0-1. */
  ofCohort: number;
  /** The earlier stage this one is contained in (`within`); null when it stands beside the others. */
  within: FunnelStageKey | null;
  /** Share of the `within` stage, 0-1; null when there is none to be a share of. */
  ofWithin: number | null;
  /** Users whose journey ends here. */
  stoppedHere: number;
  /** Median minutes from signup to this stage, among those who reached it. */
  medianMinutes: number | null;
  /** The time nine in ten of them were inside. */
  p90Minutes: number | null;
  /** The contained stage that lost the most accounts from the stage it follows: one row, or none. */
  biggestDrop: boolean;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The value at or below which `share` of the values fall (nearest rank); null for none. */
export function percentile(values: number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))];
}

export function funnelRows(journeys: Journey[]): FunnelRow[] {
  const total = journeys.length;
  const reachedAt = (key: FunnelStageKey) => journeys.filter((j) => j.at[key]).length;
  const rows = FUNNEL_STAGES.map((stage) => {
    const here = journeys.filter((j) => j.at[stage.key]);
    const within: FunnelStageKey | null = "within" in stage ? stage.within : null;
    const outer = within ? reachedAt(within) : null;
    const minutes = here
      .filter((j) => !j.undated.includes(stage.key))
      .map((j) => (new Date(j.at[stage.key] as string).getTime() - new Date(j.createdAt).getTime()) / 60000)
      .filter((m) => m >= 0);
    const row: FunnelRow = {
      key: stage.key,
      label: stage.label,
      reached: here.length,
      ofCohort: total ? here.length / total : 0,
      within,
      ofWithin: outer === null ? null : outer ? here.length / outer : 0,
      stoppedHere: journeys.filter((j) => j.furthest === stage.key).length,
      medianMinutes: stage.key === "signed_up" ? null : median(minutes),
      p90Minutes: stage.key === "signed_up" ? null : percentile(minutes, 0.9),
      biggestDrop: false,
    };
    return row;
  });
  // Only a contained stage has a loss that means something: the others have
  // more than one way in, so "fewer than the row above" is not a drop.
  let worst: { row: FunnelRow; lost: number } | undefined;
  for (const row of rows) {
    if (!row.within) continue;
    const lost = reachedAt(row.within) - row.reached;
    if (lost > 0 && (!worst || lost > worst.lost)) worst = { row, lost };
  }
  if (worst) worst.row.biggestDrop = true;
  return rows;
}

/** What accounts did first with a draft, in the order of CHOSEN_ACTS; every act is listed, at 0 too. */
export function firstUseRows(journeys: Journey[]): Array<{ act: ChosenAct; label: string; accounts: number; medianMinutesFromDraft: number | null }> {
  return CHOSEN_ACTS.map((act) => {
    const group = journeys.filter((j) => j.firstUse === act);
    const minutes = group
      .filter((j) => j.at.draft_written && j.at.draft_used)
      .map((j) => (Date.parse(j.at.draft_used as string) - Date.parse(j.at.draft_written as string)) / 60000)
      .filter((m) => m >= 0);
    return { act, label: CHOSEN_ACT_LABEL[act], accounts: group.length, medianMinutesFromDraft: median(minutes) };
  });
}

/** Why first looks wrote nothing, most common first. */
export function runOutcomeRows(journeys: Journey[]): Array<{ reason: string; users: number; sites: string[] }> {
  const by = new Map<string, string[]>();
  for (const j of journeys) {
    if (!j.runOutcome) continue;
    const reason = outcomeReason(j.runOutcome);
    by.set(reason, [...(by.get(reason) ?? []), j.site ?? "no site"]);
  }
  return [...by.entries()]
    .map(([reason, sites]) => ({ reason, users: sites.length, sites }))
    .sort((a, b) => b.users - a.users);
}

export const ACQUISITION_DIMENSIONS = ["source", "page", "declared", "tool", "campaign", "device", "language", "platform", "siteLanguage"] as const;
export type AcquisitionDimension = (typeof ACQUISITION_DIMENSIONS)[number];

export interface AcquisitionRow {
  value: string;
  signups: number;
  drafts: number;
  gate: number;
  used: number;
  trialClicks: number;
  trials: number;
  paid: number;
}

export const ACQUISITION_NONE: Record<AcquisitionDimension, string> = {
  source: "Not recorded",
  page: "No page on the link",
  declared: "Not answered",
  tool: "No free tool used",
  campaign: "No campaign on the link",
  device: "Not recorded",
  language: "Not recorded",
  platform: "Not detected",
  siteLanguage: "No site",
};
const NONE = ACQUISITION_NONE;

/** One value per signup, except the free tools: a visit that ran two counts under each. */
function dimensionValues(j: Journey, dimension: AcquisitionDimension): string[] {
  switch (dimension) {
    case "source": return [j.origin.kind === "unknown" ? NONE.source : j.origin.label];
    case "page": return [j.page ?? NONE.page];
    case "declared": return [j.declared ?? NONE.declared];
    case "tool": return j.facts.tools.length ? j.facts.tools : [NONE.tool];
    case "campaign": return [j.facts.campaign ?? NONE.campaign];
    case "device": return [j.facts.device ? (j.facts.inApp ? `${j.facts.device} in ${j.facts.inApp}` : j.facts.device) : NONE.device];
    case "language": return [j.facts.browserLanguage ?? NONE.language];
    case "platform": return [j.facts.platform ?? NONE.platform];
    case "siteLanguage": return [j.facts.siteLanguage ?? NONE.siteLanguage];
  }
}

/**
 * Signups and how far they got, per value of one dimension. The "none" row
 * sorts last. `known` values get a row at 0 too: nobody arriving on a phone
 * is an answer, and a missing row does not say it.
 */
export function acquisitionRows(journeys: Journey[], dimension: AcquisitionDimension, known: readonly string[] = []): AcquisitionRow[] {
  const by = new Map<string, AcquisitionRow>();
  const blank = (value: string): AcquisitionRow => ({ value, signups: 0, drafts: 0, gate: 0, used: 0, trialClicks: 0, trials: 0, paid: 0 });
  for (const value of known) by.set(value, blank(value));
  for (const j of journeys) {
    for (const value of new Set(dimensionValues(j, dimension))) {
      const row = by.get(value) ?? blank(value);
      row.signups += 1;
      if (j.at.draft_written) row.drafts += 1;
      if (j.at.gate_shown || j.at.preview_opened) row.gate += 1;
      if (j.at.draft_used) row.used += 1;
      if (j.at.trial_clicked) row.trialClicks += 1;
      if (j.at.trial_started) row.trials += 1;
      if (j.at.paid) row.paid += 1;
      by.set(value, row);
    }
  }
  const none = NONE[dimension];
  return [...by.values()].sort(
    (a, b) => Number(a.value === none) - Number(b.value === none) || b.signups - a.signups || a.value.localeCompare(b.value),
  );
}

const DAY_MS = 86_400_000;

/**
 * Who came back on another day. Only signups at least two days old are
 * asked: a signup from this morning has had no other day to come back on.
 */
export function returnRows(journeys: Journey[], now: Date) {
  const eligible = journeys.filter((j) => Date.parse(j.createdAt) <= now.getTime() - 2 * DAY_MS);
  const row = (group: string, of: Journey[]) => {
    const back = of.filter((j) => j.returnedAt);
    const days = back.map((j) => (Date.parse(j.returnedAt as string) - Date.parse(j.createdAt)) / DAY_MS);
    return { group, eligible: of.length, returned: back.length, share: of.length ? back.length / of.length : null, medianDaysToReturn: median(days) };
  };
  return [
    row("All signups", eligible),
    row("With a draft", eligible.filter((j) => j.at.draft_written)),
    row("Without a draft", eligible.filter((j) => !j.at.draft_written)),
    row("Clicked start trial", eligible.filter((j) => j.at.trial_clicked)),
  ];
}

/** How many accounts fall in each bucket; `edges` are each bucket's lowest value, the last one open-ended. */
export function histogram(values: number[], edges: readonly number[]): Array<{ label: string; n: number }> {
  return edges.map((from, i) => {
    const next = edges[i + 1];
    const label = next === undefined ? `${from}+` : next === from + 1 ? `${from}` : `${from}–${next - 1}`;
    return { label, n: values.filter((v) => v >= from && (next === undefined || v < next)).length };
  });
}

/** How much each account did: every bucket is listed, at 0 too. */
export function depthRows(journeys: Journey[]) {
  return [
    { measure: "Days active in the app", buckets: histogram(journeys.map((j) => j.activeDays), [1, 2, 3, 4, 8]) },
    { measure: "First looks run", buckets: histogram(journeys.map((j) => j.runs), [0, 1, 2, 3]) },
    { measure: "Drafts written", buckets: histogram(journeys.map((j) => j.drafts), [0, 1, 2, 4]) },
  ];
}

/** The gate or the preview, whichever showed the draft first. */
const shown = (j: Journey) => earliest(j.at.gate_shown, j.at.preview_opened);

/**
 * The time between two steps, among accounts with both: median, the time
 * nine in ten were inside, and how many accounts that is. A stage known only
 * from the plan has no time of its own and is left out; so is a pair recorded
 * out of order.
 */
export function spanRows(journeys: Journey[]) {
  const stage = (key: FunnelStageKey) => (j: Journey) => (j.undated.includes(key) ? undefined : j.at[key]);
  const spans: Array<[label: string, from: (j: Journey) => string | undefined, to: (j: Journey) => string | undefined]> = [
    ["Signup → draft written", (j) => j.createdAt, stage("draft_written")],
    ["Draft written → shown (gate or preview)", stage("draft_written"), shown],
    ["Draft written → used", stage("draft_written"), stage("draft_used")],
    ["Shown → clicked start trial", shown, stage("trial_clicked")],
    ["Clicked start trial → trial started", stage("trial_clicked"), stage("trial_started")],
    ["Trial started → paying", stage("trial_started"), stage("paid")],
  ];
  return spans.map(([label, from, to]) => {
    const minutes = journeys.flatMap((j) => {
      const a = from(j);
      const b = to(j);
      if (!a || !b) return [];
      const m = (Date.parse(b) - Date.parse(a)) / 60000;
      return m >= 0 ? [m] : [];
    });
    return { label, accounts: minutes.length, medianMinutes: median(minutes), p90Minutes: percentile(minutes, 0.9) };
  });
}

/** Why the trial was not started, in the order the gate lists the picks; every pick is listed, at 0 too. */
export function gateAnswerRows(journeys: Journey[]) {
  return GATE_REASONS.map((reason) => {
    const group = journeys.filter((j) => j.gateAnswer?.reason === reason);
    return { reason, accounts: group.length, atGate: group.filter((j) => j.gateAnswer?.via !== "email").length, byEmail: group.filter((j) => j.gateAnswer?.via === "email").length };
  });
}

/** Where setup left each account: the last ending its screen showed. Every ending is listed, at 0 too. */
export function endingRows(journeys: Journey[]) {
  return SETUP_ENDINGS.map((ending) => {
    const group = journeys.filter((j) => j.ending === ending);
    return {
      ending,
      accounts: group.length,
      drafts: group.filter((j) => j.at.draft_written).length,
      used: group.filter((j) => j.at.draft_used).length,
      trialClicks: group.filter((j) => j.at.trial_clicked).length,
    };
  });
}

/** Signups per UTC day over the trailing `days`, oldest first, empty days included. */
export function signupsByDay(journeys: Journey[], days: number, now: Date): Array<{ day: string; n: number }> {
  const counts = new Map<string, number>();
  for (const j of journeys) {
    const day = j.createdAt.slice(0, 10);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const out: Array<{ day: string; n: number }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day, n: counts.get(day) ?? 0 });
  }
  return out;
}

/** One line of a user's own page: something that happened, and when. */
export interface TimelineEntry {
  at: string;
  kind: "account" | "step" | "run" | "article" | "email" | "gate" | "event";
  level: "info" | "warn" | "error";
  what: string;
  detail: string | null;
}

/** Every entry in the order it happened; entries with no time are dropped. */
export function timeline(entries: Array<TimelineEntry | null | undefined | false>): TimelineEntry[] {
  return entries
    .filter((e): e is TimelineEntry => Boolean(e && e.at))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** "4 min", "3 h", "2 d": a span an operator reads at a glance. */
export function spanLabel(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 1) return "< 1 min";
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 36 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}
