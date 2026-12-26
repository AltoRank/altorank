import { expectedRunPhrase } from "./run-timing";
import type { Opportunity } from "@/lib/keyword-research/opportunity";
// ---------------------------------------------------------------------------
// The shape of onboarding, as it happens
// ---------------------------------------------------------------------------
//
// One vocabulary for the whole feature: the server pipeline emits these events,
// the worker folds each one into an `onboarding_runs` row as it happens, and
// the progress screen polls that row and folds it into the state below. Keeping
// the reducer here - pure, no React, no server imports - is what lets it be
// tested against an exact event sequence rather than against a rendered
// component, and what lets `stateFromRun` be checked against it: a persisted
// run must render exactly as the live stream of its events would have.

import type { FirstLookReport } from "./first-look-report";

export type OnboardingPhase = "scanning" | "keywords" | "pages" | "planning" | "drafting";

/** Where a phase is in its life. `skipped` is a real outcome, not a failure. */
export type PhaseStatus = "pending" | "active" | "done" | "skipped" | "failed";

/**
 * `pages` sits after `keywords` and not next to `scanning`, which is where it
 * reads more naturally, for two reasons that are about the data rather than
 * the sentence. `analyseDomain` writes the ranked keywords that
 * `syncSitePages` attaches to each page, so running after it means a page's
 * keyword comes from the SERP rather than from its slug; and `detectLinks`,
 * which fills the internal-link pool right after this, reads `site_pages` for
 * a target's title, so a crawl that has already happened makes the pool
 * better on the very first draft.
 */
export const PHASE_ORDER: readonly OnboardingPhase[] = ["scanning", "keywords", "pages", "planning", "drafting"];

/**
 * The phases whose failure explains an empty calendar.
 *
 * `onboardingOutcome` names the earliest thing that went wrong as the reason
 * nothing was scheduled, and that is only honest for phases the schedule
 * depends on. Nothing downstream needs `pages`: a site with no sitemap still
 * gets keywords, a plan and a draft, so letting "no sitemap we could read"
 * become the stated reason for a missing plan would blame the wrong thing.
 */
const OUTCOME_PHASES: readonly OnboardingPhase[] = ["scanning", "keywords", "planning", "drafting"];

/**
 * One label per phase per outcome.
 *
 * There used to be two - `active` and `rest` - and `rest` was asserted for
 * `done`, `skipped` and `failed` alike, so a run that planned nothing still
 * printed "Scheduled your first month" directly above "Nothing to schedule
 * until there are keywords". A label must never claim an outcome the run did
 * not reach: `pending` is the infinitive because it has not happened yet,
 * `done` is the only past tense, and `skipped` and `failed` say so while the
 * event's own `detail` carries the reason.
 */
export const PHASE_LABELS: Record<OnboardingPhase, Record<PhaseStatus, string>> = {
  scanning: {
    pending: "Read your site",
    active: "Reading your site",
    done: "Read your site",
    skipped: "Skipped reading your site",
    failed: "Could not read your site",
  },
  keywords: {
    pending: "Find what to write about",
    active: "Finding what to write about",
    done: "Found what to write about",
    skipped: "Nothing to write about yet",
    failed: "Could not find what to write about",
  },
  // "Check" and not "audit": an audit in this product is the DataForSEO crawl
  // on /audits, with a score and a cost, and calling this one an audit too
  // would make two different things share a word on the same account. What
  // this does is read the pages that are already published and report what is
  // mechanically wrong with them.
  pages: {
    pending: "Check your existing pages",
    active: "Checking your existing pages",
    done: "Checked your existing pages",
    skipped: "No existing pages to check",
    failed: "Could not check your existing pages",
  },
  planning: {
    pending: "Schedule your first month",
    active: "Scheduling your first month",
    done: "Prepared your first articles",
    skipped: "Nothing scheduled yet",
    failed: "Could not schedule your first month",
  },
  drafting: {
    pending: "Write your first draft",
    active: "Writing your first draft",
    // "Prepared", not "Wrote": a first look before the trial ends on its
    // first article's outline, with the body still being written to it.
    done: "Set up your first article",
    skipped: "No first draft yet",
    failed: "Could not write your first draft",
  },
};

/** The label for one step, chosen by what actually happened to it. */
export function phaseLabel(step: OnboardingStep): string {
  return PHASE_LABELS[step.phase][step.status];
}

/** A draft, reduced to what the calendar chip and the redirect need. */
export interface OnboardingPlanned {
  brief?: Opportunity;
  term: string;
  /** YYYY-MM-DD */
  date: string;
}

export interface OnboardingArticle {
  id: string;
  title: string;
  keyword: string;
  wordCount: number;
  /** `unchecked`: the fact checker does not read the site's language, or the draft had nothing it could check. */
  verdict: "clean" | "review" | "high_risk" | "unchecked";
  /**
   * Outlined, with its body still being written: the title, length and
   * headings are the outline's, and there is no fact check yet. The first
   * look's gate opens on this (lib/content/outline.ts).
   */
  outlined?: true;
}

/**
 * Which stage of a first look left nothing to plan, and what the pool held.
 *
 * Written by the pipeline on the planning event when nothing was planned and
 * nothing failed (a first look before 2026-10-25), from data the run already
 * had: the keyword count and the verdicts on the site's keyword rows. On
 * 2026-09-28 both real signups ended here - 144 and 236 searches judged, none
 * qualified - and the row said `partial`, so they were emailed that setup
 * failed and asked for a card over an empty calendar. The operator reads this
 * to follow up; the person is told only that nothing cleared the bar yet.
 *
 *   keywords        research found nothing to judge
 *   qualification   every candidate was judged and none qualified; `cause`
 *                   is the verdict that removed the most
 *   planning        some qualified, and the planner still placed none
 */
export interface EmptyPool {
  stage: "keywords" | "qualification" | "planning";
  cause: string | null;
  /** Keyword rows the site had to plan from. */
  keywords: number;
  qualified: number;
  /** Verdict counts by cause. */
  rejected: Record<string, number>;
  pending: Record<string, number>;
  /** One line for the operator's log and email. */
  summary: string;
}

/**
 * One line off the wire.
 *
 * `phase` names which step it is about; the special `ready` and `error` phases
 * are terminal and belong to the run, not a step. A phase-scoped event carries
 * the status the step should take, and the payload for the one phase that has
 * one - keywords its count, drafting its article.
 */
export type OnboardingEvent =
  | { phase: OnboardingPhase; status: Exclude<PhaseStatus, "pending">; detail?: string; keywordsFound?: number; planned?: OnboardingPlanned[]; article?: OnboardingArticle; emptyPool?: EmptyPool; checking?: PlanningCheck; cause?: StepCause; proposal?: StepProposal; choices?: TopicChoice[]; choiceWindow?: ChoiceWindow }
  | { phase: "ready" }
  | { phase: "error"; detail: string };

/**
 * Why a phase fell short, when it is something the person should be told
 * apart: `provider`, the search-data or model provider did not answer - a
 * problem on our side, which running setup again right away buys again
 * (UX audit 2026-10-12, #16). `shopify_wall`, a Shopify store whose own bot
 * wall refused every page: connecting the store gets past it, so the run
 * screen offers that (lib/shopify/bot-wall.ts). `needs_business`, nothing
 * says what the site sells, so the screen asks its owner. `needs_owner_input`,
 * a topic is proposed and waits for the owner's "write this". Stored on the row's phases (jsonb), so no
 * migration; absent on every older row.
 */
export type StepCause = "provider" | "shopify_wall" | "needs_business" | "needs_owner_input";

/**
 * The one topic a first look proposes when it could plan nothing with
 * evidence the writer accepts (lib/onboarding/first-look-plan.ts,
 * `needs_owner_input`): what the screen shows beside "Write this". Kept on
 * the planning step. The server reads the whole proposal back from the row
 * (lib/keyword-research/first-look-topics.ts `readProposal`); the screen
 * needs only these.
 */
export interface StepProposal {
  term: string;
  angle: string;
  why: string;
  /** Whether the search's results page was read before it was proposed. */
  checked?: boolean;
  /** What that page showed, in a sentence. */
  results?: string;
  /** Our results provider answered nothing, so the overnight retry still applies (./recovery.ts). */
  unanswered?: boolean;
  [key: string]: unknown;
}

/** A proposal off a row or an event: the fields the screen shows, or null. */
export function stepProposal(raw: unknown): StepProposal | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.term !== "string" || !o.term.trim() || typeof o.angle !== "string" || typeof o.why !== "string") return null;
  return o as StepProposal;
}

/**
 * One of the topics a first look offers its owner while it waits for a pick
 * (./topic-choice.ts). On the row only while planning is active, as the
 * planning check is: once it settles, `planned` names the one being written.
 */
export interface TopicChoice {
  term: string;
  /** The article's headline as proposed; the writer titles it from its research. */
  angle: string;
  why: string;
  /** Searches a month, or null when none is reported. */
  volume: number | null;
  difficulty: number | null;
}

/** The choices off a row or an event: whole ones only, at most three, and never a choice of one. */
export function topicChoices(raw: unknown): TopicChoice[] | null {
  if (!Array.isArray(raw)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const out = raw.flatMap((r): TopicChoice[] => {
    const o = (r ?? {}) as Record<string, unknown>;
    if (typeof o.term !== "string" || !o.term.trim() || typeof o.angle !== "string" || typeof o.why !== "string") return [];
    return [{ term: o.term, angle: o.angle, why: o.why, volume: num(o.volume), difficulty: num(o.difficulty) }];
  }).slice(0, 3);
  return out.length > 1 ? out : null;
}

/** How long this run waits for the pick, in seconds from when it offers the choices: on its own, and once more time is asked for (./topic-choice.ts). */
export interface ChoiceWindow {
  seconds: number;
  longSeconds: number;
}

export function choiceWindow(raw: unknown): ChoiceWindow | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  const seconds = Number(o.seconds), longSeconds = Number(o.longSeconds);
  return seconds > 0 && longSeconds >= seconds && Number.isFinite(longSeconds) ? { seconds, longSeconds } : null;
}

const STEP_CAUSES: readonly StepCause[] = ["provider", "shopify_wall", "needs_business", "needs_owner_input"];

export interface OnboardingStep {
  phase: OnboardingPhase;
  status: PhaseStatus;
  detail?: string;
  /** Set only when the phase fell short for a reason worth its own ending (`StepCause`). */
  cause?: StepCause;
  /** Planning only, and only while it is active: the topics being checked right now. */
  checking?: PlanningCheck;
  /** Planning only, with cause `needs_owner_input`: the topic proposed to the owner. */
  proposal?: StepProposal;
  /** Planning only, and only while it is active: the topics waiting for the owner's pick. */
  choices?: TopicChoice[];
  /** With `choices`: how long they stay open. */
  choiceWindow?: ChoiceWindow;
}

/**
 * What the planner is checking while the planning phase runs, so the loading
 * screen can name real work instead of a spinner: the searches whose results
 * pages are being read in this batch, and how many have been judged and have
 * cleared the bar so far.
 *
 * The terms live on the row only while planning is active. The reducer drops
 * them the moment the phase settles: a finished run's row is readable by
 * every member of the account, and a list of the topics the plan held for the
 * trial is the keyword report the trial sells (wizard.tsx, TrialStep).
 */
export interface PlanningCheck {
  terms: string[];
  judged: number;
  qualified: number;
}

/** At most this many terms ride on the row: the screen names a handful, not the batch. */
export const PLANNING_CHECK_TERMS = 6;

/** Topics the plan holds back for the trial: how many, and the days they would take. */
export interface OnboardingHeld {
  count: number;
  dates: string[];
  /** The held topics by name (lib/onboarding/plan.ts `heldTopics`). */
  topics: string[];
}

export interface OnboardingState {
  steps: OnboardingStep[];
  keywordsFound: number | null;
  planned: OnboardingPlanned[];
  /** Read from the workspace with each snapshot, never from an event; null until known. */
  held: OnboardingHeld | null;
  article: OnboardingArticle | null;
  /**
   * Every draft the run has written so far, first one included, in the order
   * they were saved. Read from the workspace's articles, not from the run row
   * (which knows only the inline first draft), so the fan-out's drafts appear
   * here as they finish. The trial step at the end of onboarding lists them.
   */
  drafts: OnboardingArticle[];
  /** True once the run has emitted `ready`: the screen may hand off. */
  ready: boolean;
  error: string | null;
  /** Set when the planning phase found nothing to plan without failing; see `EmptyPool`. */
  emptyPool: EmptyPool | null;
}

export function initialOnboardingState(): OnboardingState {
  return {
    steps: PHASE_ORDER.map((phase) => ({ phase, status: "pending" as PhaseStatus })),
    keywordsFound: null,
    planned: [],
    held: null,
    article: null,
    drafts: [],
    ready: false,
    error: null,
    emptyPool: null,
  };
}

/**
 * Fold one event into the state. Total and order-independent enough to survive
 * the network: a duplicated event is idempotent, and a `done` that arrives
 * without its `active` still marks the step done rather than dropping it.
 */
export function reduceOnboarding(state: OnboardingState, event: OnboardingEvent): OnboardingState {
  if (event.phase === "ready") return { ...state, ready: true };
  if (event.phase === "error") return { ...state, error: event.detail };

  const steps = state.steps.map((s) => {
    if (s.phase !== event.phase) return s;
    const next: OnboardingStep = { ...s, status: event.status, detail: event.detail ?? s.detail };
    // A cause belongs to the status it was given with: a later event for the
    // same phase that does not repeat it clears it.
    if (event.cause) next.cause = event.cause;
    else delete next.cause;
    // A proposal belongs to the event that made it, as the cause does.
    const proposal = event.cause === "needs_owner_input" ? stepProposal(event.proposal) : null;
    if (proposal) next.proposal = proposal;
    else delete next.proposal;
    // Only while the phase is live (see PlanningCheck): a settled step
    // carries no terms, whatever it carried before.
    const checking = event.status === "active" ? event.checking ?? s.checking : undefined;
    if (checking) next.checking = { ...checking, terms: checking.terms.slice(0, PLANNING_CHECK_TERMS) };
    else delete next.checking;
    // The same, and only with the event that offers them.
    const choices = event.status === "active" ? topicChoices(event.choices) : null;
    if (choices) next.choices = choices;
    else delete next.choices;
    const window = choices ? choiceWindow(event.choiceWindow) : null;
    if (window) next.choiceWindow = window;
    else delete next.choiceWindow;
    return next;
  });

  return {
    ...state,
    steps,
    keywordsFound: event.keywordsFound ?? state.keywordsFound,
    planned: event.planned ?? state.planned,
    article: event.article ?? state.article,
    emptyPool: event.emptyPool ?? state.emptyPool,
    // A draft on the wire joins the list once; a replayed event is a no-op.
    drafts:
      event.article && !state.drafts.some((d) => d.id === event.article!.id)
        ? [...state.drafts, event.article]
        : state.drafts,
  };
}

/** Whether the run has stopped, either way. */
export function isTerminal(state: OnboardingState): boolean {
  return state.ready || state.error !== null;
}

// ---------------------------------------------------------------------------
// The run as a row
// ---------------------------------------------------------------------------
//
// `onboarding_runs` (migration 076) carries the reducer's own output: `phases`
// is `steps`, `planned` is `planned`, `keywords_found` is `keywordsFound`. The
// article is a foreign key rather than a copy, so the row cannot claim a draft
// that has since been deleted; /state joins the article row back in.

export type OnboardingRunStatus = "running" | "done" | "partial" | "nothing_planned" | "error";

export interface OnboardingRunRow {
  id: string;
  workspace_id: string;
  status: OnboardingRunStatus;
  phases: OnboardingStep[];
  planned: OnboardingPlanned[];
  keywords_found: number | null;
  article_id: string | null;
  error: string | null;
  /** Migration 104. Absent on rows read before it; null on every run that planned something. */
  empty_pool?: EmptyPool | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
}

/** The columns of the first draft the screen needs, as `articles` stores them. */
export interface OnboardingRunArticle {
  id: string;
  title: string | null;
  keyword: string | null;
  word_count: number | null;
  fact_check_verdict: string | null;
  status: string;
}

/** What GET /api/onboard/state answers, and what the wizard is handed on load. */
export interface OnboardingRunSnapshot {
  run: OnboardingRunRow | null;
  article: OnboardingRunArticle | null;
  /** The drafts written since the run started, oldest first. Absent on old callers. */
  drafts?: OnboardingRunArticle[];
  /** Qualified topics the plan left unscheduled, for the trial's locked rows. Absent on old callers. */
  held?: OnboardingHeld;
  /** A `running` row nothing has written to for RUN_STALE_MS: the worker died. */
  stale: boolean;
  /**
   * What the first look measured, for the screen to show while the draft is
   * written (lib/onboarding/first-look-report.ts). Null until the keywords
   * phase has written its audit; absent on old callers.
   */
  report?: FirstLookReport | null;
}

/**
 * How long a `running` row may go without a write before it is presumed dead.
 *
 * The worker writes after every phase and the draft route writes once
 * research is done and again at the end, so the longest honest silence is the
 * model writing the draft - 282s at the worst measured. Ten minutes is the
 * same ceiling first-draft-live gives a `drafting` article before it stops
 * polling; past it the screen reports the run stopped rather than spinning.
 */
export const RUN_STALE_MS = 10 * 60_000;

/**
 * How recently a finished run has to have finished for /onboarding to open on
 * its result instead of on the wizard. A reload seconds after "Done." lands
 * on the plan; a visit next week opens the wizard to edit the setup.
 */
export const RUN_RECENT_MS = 60 * 60_000;

export function isRunStale(run: Pick<OnboardingRunRow, "status" | "updated_at">, now: number): boolean {
  return run.status === "running" && now - new Date(run.updated_at).getTime() > RUN_STALE_MS;
}

/** Whether /onboarding should open on this run rather than on the wizard. */
export function shouldResumeRun(snapshot: OnboardingRunSnapshot | null, now: number): boolean {
  const run = snapshot?.run;
  if (!run) return false;
  if (run.status === "running") return !snapshot.stale;
  return run.finished_at !== null && now - new Date(run.finished_at).getTime() < RUN_RECENT_MS;
}

/**
 * The run's sentence when nothing cleared the bar. Deliberately not the
 * planning phase's own detail ("No keyword clear enough to plan yet. 10
 * searches ... want a landing page; see Keywords"), which points at a page a
 * person before their trial cannot open.
 */
export const NOTHING_PLANNED_LINE = "Nothing on your site cleared the bar for a first article yet.";

/**
 * What a run that went quiet is closed with. It used to end "and tonight's
 * run picks up the rest": nothing reruns a run closed this way (only one a
 * provider outage cut short is retried, lib/onboarding/provider-retry.ts), so
 * the sentence promised a night that never came. The screen offers the
 * retry, when the account still has one.
 */
export const STALE_RUN_ERROR = "This run stopped responding. Everything it finished is kept.";

/** Whether a run's stored error is the one a quiet run is closed with, in this wording or the one before it. */
export function isStaleRunError(error: string | null | undefined): boolean {
  return typeof error === "string" && error.startsWith("This run stopped responding.");
}

const VERDICTS: readonly OnboardingArticle["verdict"][] = ["clean", "review", "high_risk", "unchecked"];

/**
 * The persisted row, as the state the screen renders.
 *
 * The inverse of what the worker does with `reduceOnboarding`: it folded
 * events into `steps`/`planned`/`keywordsFound` and wrote them down, and this
 * reads them back. Phases the row has not reached yet are `pending`, in
 * PHASE_ORDER, so a row with an empty `phases` renders as the first frame of a
 * live run did. `ready` is the row having left `running`; the article is
 * whatever `article_id` points at, which is set only once the draft is saved.
 */
/**
 * Whether an article row is something a run wrote or is writing. A draft that
 * failed leaves its row behind (`error`, no words), and for the hour a run
 * counts as recent that row was read as the run's draft: "Your first article
 * is written", its title, and the trial offer, over an article that does not
 * exist (2026-12-11).
 */
export function isRunDraft(article: { status: string }): boolean {
  return article.status !== "error" && article.status !== "archived";
}

const READABLE_STATUSES = new Set(["review", "approved", "scheduled", "live"]);

/** Shared by the setup banner and the job that decides whether to send a failure email. */
export function readableRunArticle(article: { status: string | null; word_count: number | null }): boolean {
  return READABLE_STATUSES.has(article.status ?? "") && (article.word_count ?? 0) > 0;
}

function toOnboardingArticle(article: OnboardingRunArticle): OnboardingArticle {
  // Still being written: an outlined first draft (or any draft mid-write)
  // has no fact check to report, and "review" would claim one.
  const outlined = article.status === "drafting";
  return {
    id: article.id,
    title: article.title ?? "",
    keyword: article.keyword ?? "",
    wordCount: article.word_count ?? 0,
    verdict: outlined ? "unchecked" : (VERDICTS.find((v) => v === article.fact_check_verdict) ?? "review"),
    ...(outlined ? { outlined: true as const } : {}),
  };
}

export function stateFromRun(
  run: OnboardingRunRow | null,
  article: OnboardingRunArticle | null,
  opts: { stale?: boolean; drafts?: OnboardingRunArticle[]; held?: OnboardingHeld } = {},
): OnboardingState {
  const base = initialOnboardingState();
  if (!run) return base;
  const known = new Map((run.phases ?? []).map((p) => [p.phase, p] as const));
  const steps: OnboardingStep[] = PHASE_ORDER.map((phase) => {
    const p = known.get(phase);
    if (!p) return { phase, status: "pending" };
    const step: OnboardingStep = p.detail === undefined ? { phase, status: p.status } : { phase, status: p.status, detail: p.detail };
    if (STEP_CAUSES.includes(p.cause as StepCause)) step.cause = p.cause as StepCause;
    const proposal = step.cause === "needs_owner_input" ? stepProposal(p.proposal) : null;
    if (proposal) step.proposal = proposal;
    // The live check, only on a step that is still active in a run that is
    // still running (see PlanningCheck): a run cut off mid-planning keeps
    // its step "active" on the row, and a closed run names no searches.
    if (run.status === "running" && p.status === "active" && p.checking && Array.isArray(p.checking.terms)) {
      step.checking = {
        terms: p.checking.terms.filter((t): t is string => typeof t === "string").slice(0, PLANNING_CHECK_TERMS),
        judged: Number(p.checking.judged) || 0,
        qualified: Number(p.checking.qualified) || 0,
      };
    }
    const choices = run.status === "running" && p.status === "active" ? topicChoices(p.choices) : null;
    if (choices) step.choices = choices;
    const window = choices ? choiceWindow(p.choiceWindow) : null;
    if (window) step.choiceWindow = window;
    return step;
  });
  const draft: OnboardingArticle | null =
    article && run.article_id === article.id && isRunDraft(article) ? toOnboardingArticle(article) : null;
  // The first draft leads even when the list is read from the table, and a
  // run whose caller did not fetch the list still shows the one it knows.
  const listed = (opts.drafts ?? []).filter(isRunDraft).map(toOnboardingArticle);
  const drafts = draft && !listed.some((d) => d.id === draft.id) ? [draft, ...listed] : listed;
  // A stale row that had already planned nothing, cleanly, reads the way the
  // reaper will settle it (run-store.ts `closeRun`): nothing planned, not a
  // run that stopped responding. Read as an error, the screen offered the
  // retry and asked for a card over it (review, 2026-09-29).
  const quietlyEmpty =
    Boolean(opts.stale) &&
    (run.planned ?? []).length === 0 &&
    !run.article_id &&
    plannedNothingCleanly({ steps, emptyPool: run.empty_pool ?? null });
  return {
    steps,
    keywordsFound: run.keywords_found,
    planned: run.planned ?? [],
    held: opts.held ?? null,
    article: draft,
    drafts,
    ready: run.status !== "running" || quietlyEmpty,
    error: run.error ?? (opts.stale && !quietlyEmpty ? STALE_RUN_ERROR : null),
    emptyPool: run.empty_pool ?? null,
  };
}

/**
 * The status a run settles on, from what it produced. The same rule
 * `onboardingOutcome` reads the "Done." line from, so the row and the sentence
 * cannot disagree: a plan and a draft is `done`; a plan or a draft is
 * `partial`, and the phases say which part. `error` is reserved for the worker
 * itself throwing - a phase that failed is `partial`, because the others
 * still ran.
 *
 * `nothing_planned` is a run that produced nothing and fell short nowhere:
 * the pipeline said the pool was empty (`emptyPool`) and no phase the plan
 * depends on failed. It used to be `partial`, which everything downstream
 * reads as "setup fell short" - the setup-failed email, the retry, the card
 * ask over an empty calendar - for a site where nothing was broken and
 * nothing cleared the bar (both real signups, 2026-09-28).
 */
export function runStatusFrom(
  state: Pick<OnboardingState, "planned" | "article" | "error"> & Partial<Pick<OnboardingState, "steps" | "emptyPool">>,
): Exclude<OnboardingRunStatus, "running"> {
  if (state.error) return "error";
  if (state.planned.length > 0 && state.article !== null) return "done";
  if (state.planned.length > 0 || state.article !== null) return "partial";
  return plannedNothingCleanly(state) ? "nothing_planned" : "partial";
}

/**
 * The run wrote nothing, no phase the plan depends on failed, and the pool it
 * left was actually judged (`poolWasJudged`). The one rule behind
 * `runStatusFrom`, and behind a run closed from outside its worker
 * (run-store.ts `closeRun`) and a stale row on the screen (`stateFromRun`):
 * a first look cut off after it planned nothing is still a first look that
 * planned nothing, not a setup to email about and retry.
 */
export function plannedNothingCleanly(state: Partial<Pick<OnboardingState, "steps" | "emptyPool">>): boolean {
  const fellShort = (state.steps ?? []).some((s) => OUTCOME_PHASES.includes(s.phase) && s.status === "failed");
  return !fellShort && poolWasJudged(state.emptyPool);
}

/**
 * Pending causes that mean nobody could answer, not that the answer was no:
 * the SERP or model call failed, the buyer test returned nothing, the model's
 * answer was unusable, there was no business profile to judge against. A
 * pool emptied by these is a setup that fell short - the failure email and
 * the retry - not "nothing cleared the bar". `unspecified` is a pending row
 * with no cause at all, which says nothing either way and is not counted as
 * an answer.
 */
const UNANSWERED_CAUSES = ["provider_error", "no_verdict", "judge_incomplete", "no_profile", "unspecified"] as const;

/**
 * Rows a judge actually decided: qualified, rejected for any cause, or held
 * because the results page was too thin to judge against (`thin_serp`, a
 * reading of the SERP, not a failed call). Rows never reached (`unjudged`)
 * are not counted: the first look qualifies at most four batches, and on
 * both real signups on 2026-09-28 hundreds of rows were never reached while
 * every row that was reached was a rejection.
 */
export function judgedRows(pool: EmptyPool): number {
  const rejected = Object.values(pool.rejected).reduce((sum, n) => sum + n, 0);
  return pool.qualified + rejected + (pool.pending.thin_serp ?? 0);
}

/**
 * Whether an empty pool is an answer: research looked and found nothing, or
 * every row a judge was asked about was answered and none qualified.
 *
 * Not when any row is pending for a reason in UNANSWERED_CAUSES, not when no
 * row was judged at all (no model key leaves every row `unjudged`), and not
 * at the `planning` stage - something qualified and the planner placed none
 * of it, which is the planner falling short, not the site. An earlier cut
 * took any recorded pool as nothing-planned, and a SERP outage or a missing
 * key would have been told "nothing on your site cleared the bar" with no
 * failure email and no retry (review, 2026-09-29).
 */
export function poolWasJudged(pool: EmptyPool | null | undefined): boolean {
  if (!pool) return false;
  if (pool.stage === "keywords") return true;
  if (pool.stage !== "qualification") return false;
  if (UNANSWERED_CAUSES.some((cause) => (pool.pending[cause] ?? 0) > 0)) return false;
  return judgedRows(pool) > 0;
}

/**
 * A run that fell short because a provider did not answer: a phase says so
 * (`cause: "provider"`), the planner's pool was left pending on provider
 * errors, or the one topic it could propose is proposed unchecked because no
 * results page was answered (`unanswered`). Not the person's site, and not
 * something to buy again right away.
 */
export function providerDown(state: Partial<Pick<OnboardingState, "steps" | "emptyPool">>): boolean {
  if ((state.steps ?? []).some((s) => s.cause === "provider" && (s.status === "failed" || s.status === "skipped"))) return true;
  if ((state.steps ?? []).some((s) => s.cause === "needs_owner_input" && s.proposal?.unanswered === true)) return true;
  return state.emptyPool ? poolMostlyUnanswered(state.emptyPool) : false;
}

/**
 * More of the pool was left unanswered by the provider than was judged: an
 * outage, not one results page among many that failed. A run where most rows
 * were judged and one search errored used to be called "provider down" and
 * lost its retry button to an overnight promise (review, 2026-10-12).
 */
export function poolMostlyUnanswered(pool: EmptyPool): boolean {
  const unanswered = pool.pending.provider_error ?? 0;
  return unanswered > 0 && unanswered > judgedRows(pool);
}

/**
 * What a run is worth saying about itself, once it has stopped.
 * `nothing_planned` is not a kind of `partial`: nothing fell short, so there
 * is nothing to retry and nothing to email the person about.
 */
export type OnboardingTone = "working" | "done" | "partial" | "nothing_planned" | "error";

export interface OnboardingOutcome {
  tone: OnboardingTone;
  /** The sentence for the top of the screen. Never claims more than happened. */
  line: string;
  /** Whether anything the person can open came out of the run. */
  produced: boolean;
}

/** The detail line a phase left behind, if it left one. */
function detailFor(state: OnboardingState, phase: OnboardingPhase): string | null {
  const step = state.steps.find((s) => s.phase === phase);
  return step?.detail?.trim() || null;
}

/**
 * The first reason a run has for not having produced what it set out to.
 *
 * Read in the order the phases run, so the earliest thing that went wrong is
 * the one named: "nothing rankable found for this site yet" explains the empty
 * calendar better than "nothing to schedule until there are keywords" does.
 */
function firstReason(state: OnboardingState): string | null {
  for (const phase of OUTCOME_PHASES) {
    const step = state.steps.find((s) => s.phase === phase);
    if (!step) continue;
    if (step.status === "skipped" || step.status === "failed") {
      const detail = detailFor(state, phase);
      if (detail) return detail;
    }
  }
  return null;
}

/**
 * A reason as the tail of a sentence: no trailing full stop, and a lower-cased
 * first letter - unless the word is one an error message would have shouted on
 * purpose (`ENOTFOUND`, `DNS`, `API`), which "eNOTFOUND" would mangle.
 */
function asClause(reason: string): string {
  const trimmed = reason.replace(/\s*[.!]+$/, "");
  const shouty = /^[A-Z][A-Z0-9_]/.test(trimmed);
  return shouty ? trimmed : trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

/**
 * The run's own account of itself.
 *
 * This exists because the screen used to close with "Done. Your first month is
 * on the calendar" on the strength of a single `ready` event, which the
 * pipeline emits unconditionally - after a planning phase that scheduled
 * nothing and a drafting phase that was refused, the sentence was simply
 * false. Every branch below is derived from what the run reported: how many
 * entries reached the calendar, whether a draft exists, and the reason the
 * earliest phase gave for stopping short.
 *
 * `handoff` is true when the screen navigates on its own, which changes the
 * sentence from a report into a hand-off.
 */
/**
 * What the dashboard should say about a run that fell short, or null.
 *
 * A run that ended `partial` with nothing to open, ended `error`, or is
 * `running` but has stopped writing, used to leave the dashboard silent: the
 * run screen said "partial" for twenty-five seconds and the person landed on
 * a dashboard of dashes with no way back and nothing to press. Measured on a
 * real signup, 2026-09-09. This is the same sentence the run screen prints
 * (`onboardingOutcome`), so the banner and the screen cannot disagree, plus
 * the run id the banner uses to remember a dismissal.
 *
 * A partial run that produced something - a calendar, a draft - is not a
 * failure to announce: the person can open what it made, and the run screen
 * already says what is missing. Nor is a `nothing_planned` one: the bar reads
 * "Setup didn't finish" and offers Try again, which buys the same empty
 * answer, for a run that finished and found nothing to plan.
 */
export interface FailedRunNotice {
  runId: string;
  tone: "partial" | "error";
  line: string;
}

export function failedRunNotice(snapshot: OnboardingRunSnapshot | null): FailedRunNotice | null {
  const run = snapshot?.run;
  if (!run) return null;
  if (run.status === "running" && !snapshot.stale) return null;
  // A later drafting job can finish without setting the original run’s
  // article_id. The site-scoped list only contains drafts since this run.
  if (snapshot.drafts?.some(readableRunArticle)) return null;
  const state = stateFromRun(run, snapshot.article, { stale: snapshot.stale });
  const outcome = onboardingOutcome(state);
  if (outcome.tone === "error") return { runId: run.id, tone: "error", line: outcome.line };
  if (outcome.tone === "partial" && !outcome.produced) return { runId: run.id, tone: "partial", line: outcome.line };
  return null;
}

/**
 * `preTrial`: the account has not started its trial, so its first draft is
 * written but not readable (lib/billing/trial.ts, draftBodyLocked). "In
 * review" would send it to a queue it cannot open.
 */
/**
 * The first article before the trial, as far as it has got. Outlined is not
 * written: on 2026-10-12 the gate said "your first article is written" two
 * minutes before its body existed, beside a heading that said it was being
 * written.
 */
function preTrialArticle(article: OnboardingArticle | null): string {
  return article?.outlined ? "article is outlined and being written" : "article is written";
}

/**
 * The outcome, once the site has an article the run itself did not write.
 *
 * A bot-walled store, 2026-10-21: setup read nothing and ended "partial", and
 * that evening the planner drafted its first article from the keywords a
 * later look stored. The screen still headed the finished run "Set up, but
 * nothing could be scheduled yet: no page could be fetched", directly under
 * the article card. The run's own account stays in its log; the headline says
 * what is true now. A run that produced something keeps its own line.
 */
export function outcomeSince(outcome: OnboardingOutcome, articleExists: boolean): OnboardingOutcome {
  if (outcome.produced || !articleExists || outcome.tone === "working") return outcome;
  return {
    tone: "partial",
    line: "Setup could not finish on its own, but your first article has been written since.",
    produced: true,
  };
}

export function onboardingOutcome(state: OnboardingState, handoff = false, opts: { preTrial?: boolean } = {}): OnboardingOutcome {
  if (state.error) return { tone: "error", line: state.error, produced: false };
  if (!state.ready) {
    return {
      tone: "working",
      line: `This takes ${expectedRunPhrase()}. Nothing publishes without your approval.`,
      produced: false,
    };
  }

  const planned = state.planned.length;
  const draft = state.article !== null;
  const reason = firstReason(state);
  const because = reason ? `: ${asClause(reason)}.` : ".";

  if (planned > 0 && draft) {
    const line = `Done. ${planned} article${planned === 1 ? "" : "s"} on the calendar and your first ${opts.preTrial ? preTrialArticle(state.article) : "draft is in review"}.`;
    return { tone: "done", line: handoff ? `${line} Taking you there.` : line, produced: true };
  }
  if (planned > 0) {
    return {
      tone: "partial",
      line: `${planned} article${planned === 1 ? "" : "s"} on the calendar. No draft yet${because}`,
      produced: true,
    };
  }
  if (draft) {
    return {
      tone: "partial",
      line: `Your first ${opts.preTrial ? preTrialArticle(state.article) : "draft is in review"}. Nothing else could be scheduled yet${because}`,
      produced: true,
    };
  }
  if (runStatusFrom(state) === "nothing_planned") {
    return { tone: "nothing_planned", line: NOTHING_PLANNED_LINE, produced: false };
  }
  return {
    tone: "partial",
    line: `Set up, but nothing could be scheduled yet${because}`,
    produced: false,
  };
}
