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
//
// Nothing is estimated: a stage is reached when its own row exists, and a
// stage with no row is not filled in from a later one. Pure: the pages read
// the rows, this reads them.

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
};

export function accountActivity(events: FunnelStepEvent[]) {
  const byAccount = new Map<string, AccountActivity>();
  for (const { account_id, created_at, context } of events) {
    if (!account_id || !context || typeof context !== "object") continue;
    const ctx = context as Record<string, unknown>;
    const step = str(ctx.step);
    if (!step) continue;
    const activity: AccountActivity = byAccount.get(account_id) ?? { actions: [], checkouts: new Map() };
    const id = str(ctx.checkoutId);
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
    } else continue;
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
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function funnelRows(journeys: Journey[]): FunnelRow[] {
  const total = journeys.length;
  const reachedAt = (key: FunnelStageKey) => journeys.filter((j) => j.at[key]).length;
  return FUNNEL_STAGES.map((stage) => {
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
    };
    return row;
  });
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

export type AcquisitionDimension = "source" | "page" | "declared";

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

const NONE: Record<AcquisitionDimension, string> = {
  source: "Not recorded",
  page: "No page on the link",
  declared: "Not answered",
};

function dimensionValue(j: Journey, dimension: AcquisitionDimension): string {
  if (dimension === "source") return j.origin.kind === "unknown" ? NONE.source : j.origin.label;
  if (dimension === "page") return j.page ?? NONE.page;
  return j.declared ?? NONE.declared;
}

/** Signups and how far they got, per source, landing page or declared channel. The "none" row sorts last. */
export function acquisitionRows(journeys: Journey[], dimension: AcquisitionDimension): AcquisitionRow[] {
  const by = new Map<string, AcquisitionRow>();
  for (const j of journeys) {
    const value = dimensionValue(j, dimension);
    const row = by.get(value) ?? { value, signups: 0, drafts: 0, gate: 0, used: 0, trialClicks: 0, trials: 0, paid: 0 };
    row.signups += 1;
    if (j.at.draft_written) row.drafts += 1;
    if (j.at.gate_shown || j.at.preview_opened) row.gate += 1;
    if (j.at.draft_used) row.used += 1;
    if (j.at.trial_clicked) row.trialClicks += 1;
    if (j.at.trial_started) row.trials += 1;
    if (j.at.paid) row.paid += 1;
    by.set(value, row);
  }
  const none = NONE[dimension];
  return [...by.values()].sort(
    (a, b) => Number(a.value === none) - Number(b.value === none) || b.signups - a.signups || a.value.localeCompare(b.value),
  );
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
