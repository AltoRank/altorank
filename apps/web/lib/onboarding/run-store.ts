// ---------------------------------------------------------------------------
// Reading and writing onboarding_runs
// ---------------------------------------------------------------------------
//
// Every write to the row goes through here, with the service client: the
// start route inserts, the worker records each event, the draft route stamps
// the draft. The screen never writes. Reads come from wherever the caller's
// client is - /state and the wizard page read through the user's client, so
// the RLS policy from 076 is what decides who sees a run.

import type { SupabaseClient } from "@supabase/supabase-js";
import { recordEvent } from "@/lib/observability/record";
import { notifyOperatorsNothingPlanned, notifySetupFailed, setupFailedSubjectId } from "@/lib/email/lifecycle";
import type { SendOnceOutcome } from "@/lib/email/send-once";
import { loadFirstLookReport } from "./first-look-report";
import { heldTopics } from "./plan";
import { FREE_TIER_PACE } from "@/lib/content/pace";
import { planHoldApplies } from "@/lib/billing/trial-hold";
import { accountTrialGate } from "@/lib/billing/body-lock";
import { recoveryFor } from "./recovery";
import { providerRetryWindowOpen } from "./provider-retry-window";
import { providerRetryAllowed } from "./provider-retry-gate";
import { checkProviderBalance } from "@/lib/seo/balance";
import type { EmptyPool, OnboardingHeld } from "./events";
import { STOPPED_TO_CHANGE, stoppableToChange } from "./stop-to-change";
import {
  initialOnboardingState,
  onboardingOutcome,
  providerDown,
  plannedNothingCleanly,
  isRunStale,
  readableRunArticle,
  RUN_STALE_MS,
  reduceOnboarding,
  runStatusFrom,
  STALE_RUN_ERROR,
  stepProposal,
  type OnboardingArticle,
  type OnboardingEvent,
  type OnboardingRunArticle,
  type OnboardingRunRow,
  type OnboardingRunSnapshot,
  type OnboardingRunStatus,
  type OnboardingState,
} from "./events";

export const RUN_COLUMNS =
  "id, workspace_id, status, phases, planned, keywords_found, article_id, error, empty_pool, started_at, updated_at, finished_at";

/**
 * The same row plus the account it belongs to. Only the operational log wants
 * that column, and /state hands its row to the browser, so it stays out of
 * RUN_COLUMNS rather than being shipped to every polling screen.
 */
export const RUN_COLUMNS_WITH_AGENCY = `${RUN_COLUMNS}, account_id`;

const ARTICLE_COLUMNS = "id, title, keyword, word_count, fact_check_verdict, status";
/** The first draft plus the fan-out is eight at most; ten leaves room. */
const MAX_LISTED_DRAFTS = 10;

/** The most recent run for a workspace, with its draft, as /state answers it. */
export async function latestRun(
  supabase: SupabaseClient,
  workspaceId: string,
  now = Date.now(),
): Promise<OnboardingRunSnapshot> {
  const { data } = await supabase
    .from("onboarding_runs")
    .select(RUN_COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const run = (data as OnboardingRunRow | null) ?? null;
  if (!run) return { run: null, article: null, stale: false };

  let article: OnboardingRunArticle | null = null;
  if (run.article_id) {
    const { data: row } = await supabase.from("articles").select(ARTICLE_COLUMNS).eq("workspace_id", workspaceId).eq("id", run.article_id).maybeSingle();
    article = (row as OnboardingRunArticle | null) ?? null;
  }
  // Everything the run wrote, for the trial step's list: the inline first
  // draft and the fan-out's, which the row never points at. Bounded by the
  // run's start so a second run on an old workspace does not list last
  // month's articles as this week's work.
  const { data: rows } = await supabase
    .from("articles")
    .select(ARTICLE_COLUMNS)
    .eq("workspace_id", workspaceId)
    .gte("created_at", run.started_at)
    // A draft that failed is not one the run wrote (events.ts `isRunDraft`).
    .neq("status", "error")
    .neq("status", "archived")
    .order("created_at", { ascending: true })
    .limit(MAX_LISTED_DRAFTS);
  const drafts = (rows as OnboardingRunArticle[] | null) ?? [];
  // The audit the keywords phase wrote, when it has. Bounded by the run's
  // start for the same reason the drafts are.
  const report = await loadFirstLookReport(supabase, workspaceId, run.started_at);
  // What a trial would open. Read here, once the plan exists, so a screen
  // that shows the plan can show what stands behind it; a count is cheap.
  let held: OnboardingHeld | undefined;
  if ((run.planned ?? []).length) {
    try {
      const { data: ws } = await supabase.from("workspaces").select("auto_generate_weekly_limit").eq("id", workspaceId).maybeSingle();
      held = await heldTopics(supabase, workspaceId, (ws?.auto_generate_weekly_limit as number | null) ?? FREE_TIER_PACE, run.planned.map((p) => p.date));
    } catch {
      // Then the screen shows the plan without its locked rows.
    }
  }
  return { run, article, drafts, stale: isRunStale(run, now), report, ...(held ? { held } : {}) };
}

/** The live run, a new one, or the sentence that refused a new one. */
export type StartRunResult =
  | { runId: string; created: boolean; refused?: never }
  | { refused: string; runId?: never; created?: never };

/**
 * The run to show for a workspace: the live one if there is one, else a new
 * row. Idempotent by the partial unique index in 076 - a second start while
 * one is running returns the first's id and creates nothing, so the screen
 * can call it on every mount without doubling the crawl.
 *
 * A `running` row nothing has written to for RUN_STALE_MS is a worker that
 * died (the function was cut off, the dispatch never landed). It is closed as
 * an error, with the reason, and a fresh run begins: the phases it finished
 * persisted on their own tables, so the new run's early phases are cheap.
 *
 * `mayCreate` is asked only when a new run would begin - never to hand back
 * the live one, which costs nothing - and a sentence from it refuses the new
 * run: `{ refused }`, nothing inserted. A new run buys the site read and the
 * keyword research again, so whether it may is the spend gate's question.
 */
export async function startRun(
  supabase: SupabaseClient,
  workspace: { id: string; account_id: string },
  now = Date.now(),
  opts: { mayCreate?: () => Promise<string | null> } = {},
): Promise<StartRunResult> {
  const live = async () => {
    const { data } = await supabase
      .from("onboarding_runs")
      .select("id, status, updated_at")
      .eq("workspace_id", workspace.id)
      .eq("status", "running")
      .maybeSingle();
    return (data as Pick<OnboardingRunRow, "id" | "status" | "updated_at"> | null) ?? null;
  };

  const existing = await live();
  if (existing) {
    if (!isRunStale(existing, now)) return { runId: existing.id, created: false };
    // Through the reaper, so a run closed here is recorded and announced the
    // same way one closed by the nightly pass is. This used to be a bare
    // update: the row went quiet, the row was closed, and nothing anywhere
    // said a first look had died.
    await reapStaleRuns(supabase, now, { runId: existing.id });
  }

  const refused = opts.mayCreate ? await opts.mayCreate() : null;
  if (refused) return { refused };

  const { data, error } = await supabase
    .from("onboarding_runs")
    .insert({ workspace_id: workspace.id, account_id: workspace.account_id })
    .select("id")
    .single();
  if (data) return { runId: (data as { id: string }).id, created: true };
  // Two starts raced; the index let one through. Return that one.
  if (error?.code === "23505") {
    const winner = await live();
    if (winner) return { runId: winner.id, created: false };
  }
  throw new Error(`Could not start the run: ${error?.message ?? "no row returned"}`);
}

/**
 * The worker's view of the row: fold every event into state and write the
 * state down, in order, without making the pipeline wait.
 *
 * `record` is synchronous because `Emit` is: the pipeline calls it at a phase
 * boundary and moves on. Writes are chained so they land in the order the
 * events happened, and `flush` is awaited before the run is finished or the
 * draft dispatched, so the draft route can never be stamping a row the
 * worker still has a write queued for.
 *
 * A write that fails is logged and the run carries on: the work itself is
 * persisted on its own tables, and a row that goes quiet is reported as
 * stale by the screen rather than as a phase that failed.
 */
export class RunRecorder {
  state: OnboardingState = initialOnboardingState();
  private queue: Promise<void> = Promise.resolve();
  /** How many writes reached the row; for tests, and the log line. */
  writes = 0;

  constructor(
    private readonly supabase: SupabaseClient,
    readonly runId: string,
  ) {}

  record = (event: OnboardingEvent): void => {
    this.state = reduceOnboarding(this.state, event);
    const snapshot = this.state;
    this.queue = this.queue.then(() => this.write(snapshot));
  };

  private async write(state: OnboardingState): Promise<void> {
    const { error } = await this.supabase
      .from("onboarding_runs")
      .update({
        phases: state.steps,
        planned: state.planned,
        keywords_found: state.keywordsFound,
        ...(state.article ? { article_id: state.article.id } : {}),
        ...(state.emptyPool ? { empty_pool: state.emptyPool } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", this.runId)
      // A row somebody else closed keeps what it was closed with: the owner
      // who stopped it to change what we found (stopRunToChange), or the
      // reaper. The calls this worker still had in flight answer as failures,
      // and they are not the run's story.
      .eq("status", "running");
    if (error) console.error(`[onboarding] run ${this.runId}: could not persist phases: ${error.message}`);
    else this.writes += 1;
  }

  /** Wait for every queued write. */
  flush(): Promise<void> {
    return this.queue;
  }

  /** The run is over and nothing else will write to it. */
  async finish(): Promise<void> {
    await this.flush();
    const now = new Date().toISOString();
    const status = runStatusFrom(this.state);
    const { data, error } = await this.supabase
      .from("onboarding_runs")
      .update({ status, finished_at: now, updated_at: now })
      .eq("id", this.runId)
      .eq("status", "running")
      .select("workspace_id, account_id");
    if (error) {
      console.error(`[onboarding] run ${this.runId}: could not finish: ${error.message}`);
      return;
    }
    // Somebody else closed it first - the reaper, most likely, for a worker
    // that went quiet. Their announcement stands; a second one from here
    // would contradict the stored status ("planned nothing" on a row that
    // says error). closeRun has always checked this; finish did not.
    if (!(data ?? []).length) return;
    await announceOutcome(this.supabase, this.runId, status, scopeOf(data), this.state.steps, {
      emptyPool: this.state.emptyPool,
    });
  }

  /** The worker itself threw. Everything recorded so far stays on the row. */
  async fail(reason: string): Promise<void> {
    await this.flush();
    await failRun(this.supabase, this.runId, reason);
  }
}

/**
 * Close a run that stopped short, if it is still running.
 *
 * `error` only when the run wrote nothing and had not already planned
 * nothing cleanly (`closeRun`). Whether it wrote anything is read from the
 * rows - its plan, its draft, and a readable article saved on the site since
 * it started (the draft route writes those, never the row) - not from
 * whoever is calling. A run that wrote a draft or a plan and was then
 * cut off, or whose dispatcher lost track of it, is settled on what it made:
 * `partial` or `done`, the reason recorded for the operator and nothing
 * emailed to the person. On 2026-09-28 a local first look finished at 5:00
 * and was stored as "The run could not be started: fetch failed" by a
 * dispatcher whose request had timed out while the worker was still going.
 *
 * `unclaimedOnly`: close it only if no worker has claimed it (`phases` still
 * empty). The dispatcher's case: when the hand-off failed, a run nobody
 * claimed never started and is closed; a claimed one belongs to its worker,
 * whose own record decides how it ends, and the reaper catches it if the
 * worker dies.
 */
export async function failRun(
  supabase: SupabaseClient,
  runId: string,
  reason: string,
  opts: { unclaimedOnly?: boolean } = {},
): Promise<boolean> {
  return closeRun(supabase, runId, reason, opts);
}

/** How stopping a run to change what it was started on came out. */
export type StopToChange = { stopped: true } | { stopped: false; reason: "not-found" | "finished" | "too-late" };

/**
 * Close a live run because its owner is changing what it was started on
 * (./stop-to-change.ts): only while it is still reading the site or finding
 * searches, and never announced, because nothing failed.
 *
 * A compare-and-set on `updated_at` as well as `status`. The worker writes
 * the row at every phase boundary, so a stop decided on phases the worker
 * has since moved past matches no row and is decided again on what the row
 * says now. The worker flushes its writes and reads its row before planning
 * (run-worker.ts), so either the stop lands first and the worker sees it, or
 * "the searches are found" lands first and the stop is refused.
 *
 * Asks nothing about money: whether the next run may start is the spend
 * gate's question, which the caller asks first.
 */
export async function stopRunToChange(
  supabase: SupabaseClient,
  runId: string,
  workspaceId: string,
  now = Date.now(),
): Promise<StopToChange> {
  for (let round = 0; round < 3; round++) {
    const { data, error } = await supabase
      .from("onboarding_runs")
      .select("id, workspace_id, account_id, status, phases, article_id, updated_at")
      .eq("id", runId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the run to stop it: ${error.message}`);
    const row = data as (Pick<OnboardingRunRow, "id" | "workspace_id" | "status" | "phases" | "article_id" | "updated_at"> & { account_id: string | null }) | null;
    if (!row || row.workspace_id !== workspaceId) return { stopped: false, reason: "not-found" };
    if (row.status !== "running" || isRunStale(row, now)) return { stopped: false, reason: "finished" };
    if (row.article_id || !stoppableToChange(row.phases)) return { stopped: false, reason: "too-late" };
    // The version this decision was made on, and the only one it may close.
    const seen = row.updated_at;

    const at = new Date(now).toISOString();
    const { data: closed, error: closeError } = await supabase
      .from("onboarding_runs")
      .update({ status: "error", error: STOPPED_TO_CHANGE, finished_at: at, updated_at: at })
      .eq("id", runId)
      .eq("status", "running")
      .eq("updated_at", seen)
      .select("id");
    if (closeError) throw new Error(`Could not stop the run: ${closeError.message}`);
    if ((closed ?? []).length > 0) {
      await recordEvent(
        {
          level: "info",
          source: "onboarding.stopped_to_change",
          message: "The owner stopped a first look while it was reading the site, to change what it was started on.",
          accountId: row.account_id,
          workspaceId: row.workspace_id,
          context: { runId, phases: (row.phases ?? []).map((p) => `${p.phase}:${p.status}`) },
        },
        supabase,
      );
      return { stopped: true };
    }
    // The worker wrote in between: read the row again and decide on that.
  }
  return { stopped: false, reason: "too-late" };
}

type ClosingRow = Pick<OnboardingRunRow, "id" | "workspace_id" | "status" | "phases" | "planned" | "article_id" | "started_at"> & {
  account_id: string | null;
  empty_pool?: EmptyPool | null;
};

/**
 * A draft the person can open: the test the first look uses before it writes
 * one (pipeline.ts), with `word_count > 0` standing for "has content" so the
 * body is not read to check it.
 */
type ArticleFacts = { id: string; status: string | null; word_count: number | null };

/**
 * What a run has written, read from the rows: its plan, and the one draft it
 * can stand on - its own (`article_id`) when that is readable, else the first
 * readable article saved on its site since it started (a dispatched draft
 * that landed but never stamped the row). A draft still being written, or
 * one that failed, is nothing the person can open: an earlier cut counted
 * any non-error article, so a draft mid-write that later failed settled the
 * run as `partial`, with no email, over nothing (review, 2026-09-29).
 * `writing` says whether one is still being written.
 */
async function writtenByRun(
  supabase: SupabaseClient,
  row: ClosingRow,
): Promise<{ planned: number; articleId: string | null; writing: boolean }> {
  const planned = (row.planned ?? []).length;
  if (!row.workspace_id) return { planned, articleId: null, writing: false };
  const { data, error } = await supabase
    .from("articles")
    .select("id, status, word_count")
    .eq("workspace_id", row.workspace_id)
    .gte("created_at", row.started_at)
    .order("created_at", { ascending: true })
    .limit(50);
  // Unknown is not "nothing": a read that failed must not turn a run that
  // wrote a draft into a failure to email about.
  if (error) throw new Error(`could not read the run's articles: ${error.message}`);
  const since = (data ?? []) as ArticleFacts[];
  let own = since.find((a) => a.id === row.article_id) ?? null;
  if (!own && row.article_id) {
    // The run's own draft, written before it started (a re-run on a site
    // that kept its first article), is still the run's own.
    const { data: found, error: ownError } = await supabase
      .from("articles")
      .select("id, status, word_count")
      .eq("id", row.article_id)
      .eq("workspace_id", row.workspace_id)
      .maybeSingle();
    if (ownError) throw new Error(`could not read the run's draft: ${ownError.message}`);
    own = (found as ArticleFacts | null) ?? null;
  }
  const articleId = own && readableRunArticle(own) ? own.id : (since.find(readableRunArticle)?.id ?? null);
  return { planned, articleId, writing: since.some((a) => a.status === "drafting") };
}

/** The steps with any planning check and topics on offer dropped, or null when none carried one. */
export function withoutChecking(phases: OnboardingRunRow["phases"] | null | undefined): OnboardingRunRow["phases"] | null {
  if (!phases?.some((p) => (p as { checking?: unknown }).checking !== undefined || p.choices !== undefined)) return null;
  return phases.map((p) => {
    const { checking: _dropped, choices: _offered, choiceWindow: _window, ...rest } = p as typeof p & { checking?: unknown };
    void _dropped;
    void _offered;
    void _window;
    return rest as typeof p;
  });
}

/**
 * Close a `running` row, and say so where somebody will see it.
 *
 * `.eq("status", "running")` is the lock: two callers racing to close one row
 * (the reaper and a person reopening the screen) leave one update matching no
 * rows, and only the winner announces.
 *
 * How it settles, from the rows:
 *
 *   wrote a plan or a readable draft   `partial` or `done`, and the draft
 *                                      becomes the row's `article_id`
 *   planned nothing, cleanly           `nothing_planned` (`plannedNothingCleanly`):
 *                                      the pool it recorded was judged and no
 *                                      phase failed. Cut off or thrown after
 *                                      that, it is still the run the customer
 *                                      is told a person follows up on, and it
 *                                      used to be closed as `error` - the
 *                                      setup-failed email, the retry and the
 *                                      card ask (review, 2026-09-29)
 *   a draft still being written        left alone, unless this is the reaper:
 *                                      the draft route stamps the row when it
 *                                      lands, and the reaper if it never does
 *   anything else                      `error`, with the reason
 */
async function closeRun(
  supabase: SupabaseClient,
  runId: string,
  reason: string,
  opts: { unclaimedOnly?: boolean; reaping?: boolean },
): Promise<boolean> {
  const { data: found, error: readError } = await supabase
    .from("onboarding_runs")
    .select("id, workspace_id, account_id, status, phases, planned, article_id, empty_pool, started_at")
    .eq("id", runId)
    .maybeSingle();
  if (readError) {
    console.error(`[onboarding] run ${runId}: could not read it to close it: ${readError.message}`);
    return false;
  }
  const row = found as ClosingRow | null;
  if (!row || row.status !== "running") return false;
  if (opts.unclaimedOnly && (row.phases ?? []).length > 0) return false;

  let wrote: { planned: number; articleId: string | null; writing: boolean };
  try {
    wrote = await writtenByRun(supabase, row);
  } catch (err) {
    console.error(`[onboarding] run ${runId}: ${err instanceof Error ? err.message : err}; left for the reaper`);
    return false;
  }
  const produced = wrote.planned > 0 || wrote.articleId !== null;
  if (!produced && wrote.writing && !opts.reaping && !opts.unclaimedOnly) {
    console.warn(`[onboarding] run ${runId}: ${reason}; a draft is still being written, so the draft route or the reaper settles it`);
    return false;
  }
  const emptyPool = row.empty_pool ?? null;
  const status: Exclude<OnboardingRunStatus, "running"> = produced
    ? runStatusFrom({ planned: row.planned ?? [], article: wrote.articleId ? ({ id: wrote.articleId } as OnboardingArticle) : null, error: null })
    : plannedNothingCleanly({ steps: row.phases ?? [], emptyPool })
      ? "nothing_planned"
      : "error";

  const now = new Date().toISOString();
  // A run cut off mid-planning left its step active with the searches it was
  // checking on it (events.ts, PlanningCheck); nothing settles that step now,
  // so the terms go here - a closed row is readable by every member.
  const phases = withoutChecking(row.phases);
  let update = supabase
    .from("onboarding_runs")
    .update({
      status,
      ...(phases ? { phases } : {}),
      ...(status === "error" ? { error: reason } : {}),
      ...(wrote.articleId && wrote.articleId !== row.article_id ? { article_id: wrote.articleId } : {}),
      finished_at: now,
      updated_at: now,
    })
    .eq("id", runId)
    .eq("status", "running");
  if (opts.unclaimedOnly) update = update.eq("phases", "[]");
  const { data, error } = await update.select("workspace_id, account_id");
  if (error) {
    console.error(`[onboarding] run ${runId}: could not close it: ${error.message}`);
    return false;
  }
  if (!(data ?? []).length) return false;
  await announceOutcome(supabase, runId, status, scopeOf(data), row.phases ?? null, { reason, emptyPool });
  return true;
}

/**
 * Close the runs whose worker died, wherever they are.
 *
 * A `running` row is reaped when the person comes back to the screen
 * (`startRun`), and only then. wesellanything.co's first look stopped at
 * 15:46 on 2026-09-08 and was still `running` thirteen days later: the person
 * closed the tab, so nothing ever read the row again. Nothing was emailed,
 * nothing was recorded, and the account sat in setup with a screen that would
 * have said "still working" if anyone had opened it.
 *
 * Called from the nightly pass rather than from a cron of its own: this
 * deployment's schedule is its cron budget, and a job that closes a handful of
 * rows does not need one.
 *
 * A run that produced a draft or a plan is settled on what it made rather
 * than closed as an error (`closeRun`) - the work is on its own tables and the
 * screen shows it - and the person is not emailed about a setup that in fact
 * delivered something (`sendHeldSetupFailures`).
 */
export async function reapStaleRuns(
  supabase: SupabaseClient,
  now = Date.now(),
  opts: { limit?: number; runId?: string } = {},
): Promise<{ reaped: number; runIds: string[] }> {
  let query = supabase
    .from("onboarding_runs")
    .select("id, updated_at")
    .eq("status", "running")
    .lt("updated_at", new Date(now - RUN_STALE_MS).toISOString());
  // One row when the caller has one in hand; otherwise every stale row there
  // is, oldest first.
  if (opts.runId) query = query.eq("id", opts.runId);
  const { data, error } = await query.order("updated_at", { ascending: true }).limit(opts.limit ?? 50);
  if (error) {
    console.error(`[onboarding] stale runs could not be read: ${error.message}`);
    return { reaped: 0, runIds: [] };
  }
  const runIds: string[] = [];
  for (const row of (data ?? []) as Array<Pick<OnboardingRunRow, "id">>) {
    if (await closeRun(supabase, row.id, STALE_RUN_ERROR, { reaping: true })) runIds.push(row.id);
  }
  return { reaped: runIds.length, runIds };
}

/**
 * A run that ended anywhere but `done`, written where somebody will see it.
 *
 * This is the failure mode the product was actually bitten by. On 2026-09-07
 * the first real customer's setup stopped part-way; the row said `partial` and
 * the phases said which step, and the only reason anyone found out was a hand-
 * written query against production. Nothing was emailed, nothing was logged,
 * and the screen the customer had closed was the only place it had ever been
 * shown.
 *
 * `done` is not recorded. A successful first run is already visible as an
 * article, a calendar and a workspace that left `setup`; a row per success
 * would be noise in the one table that must stay readable.
 */
async function announceOutcome(
  supabase: SupabaseClient,
  runId: string,
  status: string,
  scope: { workspaceId: string | null; accountId: string | null },
  steps: readonly { phase: string; status: string; detail?: string | null; cause?: string | null }[] | null,
  opts: { reason?: string; emptyPool?: EmptyPool | null },
): Promise<void> {
  if (status === "running") return;
  // A `done` run is announced only when it was closed from outside the worker
  // (a reason is given): it wrote everything, and was still cut off.
  if (status === "done" && !opts.reason) return;
  if (status === "nothing_planned") return announceNothingPlanned(supabase, runId, scope, opts.emptyPool ?? null, opts.reason);
  const reason = opts.reason;
  // Which phase fell short, which is the whole question an operator has.
  const failed = (steps ?? []).filter((s) => s.status === "failed" || s.status === "skipped");
  const where = failed.map((s) => `${s.phase}${s.detail ? `: ${s.detail}` : ""}`);
  await recordEvent(
    {
      level: status === "error" ? "error" : "warn",
      source: "onboarding.run",
      message:
        status === "error"
          ? `Onboarding failed: ${reason ?? where[0] ?? "no reason recorded"}`
          : reason
            ? `Onboarding stopped (${reason}) after it had written a plan or a draft; settled as ${status} on what it wrote`
            : `Onboarding finished ${status}: ${where[0] ?? "the phases do not say which step fell short"}`,
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
      context: { runId, status, phases: where },
    },
    supabase,
  );

  // A provider that did not answer may be a balance that ran out: look now,
  // which tells the operators the same minute (lib/seo/balance.ts).
  if (setupFailedFacts(status, steps, reason, opts.emptyPool ?? null).provider) await checkProviderBalance(supabase);

  // The person is told by `sendHeldSetupFailures`, not here: the email waits
  // until a rerun from the screen has had its chance to answer it.
}

/** How long a failed first look waits before the person is emailed about it. */
export const SETUP_FAILED_HOLD_MS = 15 * 60_000;
/** How far back the sweep looks: two days outlasts a missed hourly run, and a deployment whose only cron is daily. */
const SETUP_FAILED_LOOKBACK_MS = 48 * 60 * 60_000;

/**
 * Email the person about first looks that failed and stayed failed.
 *
 * Sent from the finaliser until 2026-11-05, which emailed at once:
 * a Pakistani agency's first look ended at 09:58 and "setup didn't finish"
 * went out; the owner pressed rerun at 10:00, the rerun wrote the article at
 * 10:03, and "here's your article" followed at 10:04. Now the hourly cron
 * sends it, for a run that has been over for SETUP_FAILED_HOLD_MS, and only
 * when it is still the site's latest run: a later run that ended `done`
 * answers it, one still going will speak for itself, and one that failed
 * too is the one emailed. Nothing is dropped: a failed latest run is
 * emailed on the first sweep after the hold, and a sweep that cannot read
 * leaves it for the next.
 *
 * The rule is the one the finaliser used. A run that made something the
 * person can open - a calendar, a draft - is not a failure to email about;
 * the run screen and the dashboard say what is missing. A run that made
 * nothing is, and until 2026-09-10 the only place it was ever said was the
 * screen the person had closed. `nothing_planned` is the operators' email,
 * and a run the owner stopped to change what we found is nobody's.
 */
export async function sendHeldSetupFailures(
  supabase: SupabaseClient,
  now = Date.now(),
): Promise<{ emailed: number; answered: number }> {
  const out = { emailed: 0, answered: 0 };
  const { data, error } = await supabase
    .from("onboarding_runs")
    .select(RUN_COLUMNS_WITH_AGENCY)
    .in("status", ["error", "partial"])
    .gte("finished_at", new Date(now - SETUP_FAILED_LOOKBACK_MS).toISOString())
    .lt("finished_at", new Date(now - SETUP_FAILED_HOLD_MS).toISOString())
    // Newest first: an older one was newest in an earlier sweep.
    .order("finished_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error(`[onboarding] held setup-failed emails could not be read: ${error.message}`);
    return out;
  }
  for (const run of (data ?? []) as Array<OnboardingRunRow & { account_id: string | null }>) {
    if (!run.workspace_id || !run.account_id || !run.finished_at) continue;
    if (run.error === STOPPED_TO_CHANGE || (run.planned?.length && recoveryFor(run) !== "drafting")) continue;
    // `partial` with a draft was settled on that draft. An `error` row can
    // still carry one that failed, which writtenByRun reads below.
    if (run.status === "partial" && run.article_id) continue;
    const finishedAt = new Date(run.finished_at);
    try {
      // Already told today, by an earlier sweep.
      const { data: told, error: toldError } = await supabase
        .from("sent_emails")
        .select("subject_id")
        .eq("email_type", "setup_failed")
        .eq("subject_id", setupFailedSubjectId(run.workspace_id, finishedAt))
        .limit(1);
      if (toldError) throw new Error(`could not read the ledger: ${toldError.message}`);
      if ((told ?? []).length) continue;

      const { data: latest, error: latestError } = await supabase
        .from("onboarding_runs")
        .select("id")
        .eq("workspace_id", run.workspace_id)
        .order("started_at", { ascending: false })
        .limit(1);
      if (latestError) throw new Error(`could not read the site's runs: ${latestError.message}`);
      // A draft that landed after the run closed is something to open too.
      if ((latest ?? [])[0]?.id !== run.id) {
        out.answered += 1;
        continue;
      }
      const draft = await writtenByRun(supabase, run);
      // Leave a draft still being written for the next sweep to decide.
      if (draft.writing && (run.status === "partial" || run.error !== STALE_RUN_ERROR)) continue;
      if (draft.articleId) {
        out.answered += 1;
        continue;
      }
      // A send that failed released its claim (send-once.ts): the next sweep tries again.
      const sent = await emailSetupFailed(supabase, run, { workspaceId: run.workspace_id, accountId: run.account_id }, finishedAt, now);
      if (sent.sent > 0) out.emailed += 1;
    } catch (err) {
      // Left for the next sweep, which reads it again.
      console.error(`[onboarding] run ${run.id}: setup-failed email: ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}

async function emailSetupFailed(
  supabase: SupabaseClient,
  run: OnboardingRunRow,
  scope: { workspaceId: string; accountId: string },
  finishedAt: Date,
  now: number,
): Promise<SendOnceOutcome> {
  const { data: ws } = await supabase.from("workspaces").select("domain").eq("id", scope.workspaceId).maybeSingle();
  const facts = setupFailedFacts(run.status, run.phases, run.error ?? undefined, run.empty_pool ?? null);
  // Promised only when the overnight retry will actually be allowed to run.
  const recovery = recoveryFor(run);
  const retryTonight =
    recovery !== null &&
    providerRetryWindowOpen(run.finished_at, now) &&
    (await providerRetryAllowed(supabase, scope.accountId, scope.workspaceId).catch(() => false));
  // Before the trial only /connect opens (lib/billing/gate-paths.ts), so
  // the email must not send the person to Keywords. Asked as nobody, the
  // way the other account mails ask; unreadable means the ordinary copy.
  const beforeTrial = await accountTrialGate(supabase, scope.accountId, null)
    .then((g) => g === "gated")
    .catch(() => false);
  // A run that stopped to ask its owner something is emailed the question,
  // not "setup didn't finish, try again" (lib/email/lifecycle.ts `ask`).
  const planning = (run.phases ?? []).find((p) => p.phase === "planning");
  const proposal = planning?.cause === "needs_owner_input" ? stepProposal(planning.proposal) : null;
  const ask = proposal
    ? { ask: { kind: "proposal" as const, term: proposal.term, angle: proposal.angle } }
    : planning?.cause === "needs_business"
      ? { ask: { kind: "business" as const } }
      : {};
  // Dated by the run, so every sweep that reaches it asks the ledger the same question.
  return notifySetupFailed(
    supabase,
    { accountId: scope.accountId, workspaceId: scope.workspaceId },
    { domain: (ws?.domain as string | null) ?? null, ...facts, retryTonight, beforeTrial, ...(recovery ? { recovery } : {}), ...ask },
    finishedAt,
  );
}

/**
 * A first look that finished without failing and planned nothing.
 *
 * Not the setup-failed email: nothing was broken, and "Setup didn't finish,
 * try again" sent the person back to buy the same empty answer (both real
 * signups, 2026-09-28). This is what tells the team: a `system_events`
 * warning with the stage that emptied the pool, and an email to the
 * operators now, per run.
 *
 * Nobody is promised a reply: the screen says nothing cleared the bar and
 * that nothing was charged. Since 2026-10-25 a first look ranks its topics
 * (lib/onboarding/first-look-plan.ts) and does not end here; a run closed
 * from a row written before that still can. `reason` is set when the run was closed from outside its worker - cut off
 * or thrown after it had planned nothing.
 */
async function announceNothingPlanned(
  supabase: SupabaseClient,
  runId: string,
  scope: { workspaceId: string | null; accountId: string | null },
  pool: EmptyPool | null,
  reason?: string,
): Promise<void> {
  // Unknown when the hold cannot be read; the event and the email say so.
  const preTrial = scope.workspaceId ? await planHoldApplies(supabase, scope.workspaceId).catch(() => null) : null;
  await recordEvent(
    {
      level: "warn",
      source: "onboarding.nothing_planned",
      message:
        "A first look planned nothing. " +
        `${pool?.summary ?? "The run did not record which stage emptied the pool."}` +
        (reason ? ` Closed from outside the worker: ${reason}` : ""),
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
      // Flattened, and the count renamed: the event log redacts any context
      // key with "key" in it, which "keywords" is.
      context: {
        runId,
        status: "nothing_planned",
        preTrial,
        ...(reason ? { closedBecause: reason } : {}),
        ...(pool
          ? { stage: pool.stage, cause: pool.cause, rows: pool.keywords, qualified: pool.qualified, rejected: pool.rejected, pending: pool.pending }
          : {}),
      },
    },
    supabase,
  );
  if (!scope.workspaceId || !scope.accountId) return;
  try {
    const { data: ws } = await supabase.from("workspaces").select("domain").eq("id", scope.workspaceId).maybeSingle();
    await notifyOperatorsNothingPlanned(
      supabase,
      { accountId: scope.accountId, workspaceId: scope.workspaceId },
      { runId, domain: (ws?.domain as string | null) ?? null, pool, preTrial },
    );
  } catch (err) {
    // The warning above is already recorded.
    console.error(`[onboarding] run ${runId}: nothing-planned operator email: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * What the email says, from what the run recorded. The sentence is the run
 * screen's own (`onboardingOutcome`), so the email, the banner and the
 * screen read the same words; `transient` is whether the crawl's reason is
 * one that clears on its own, in which case the next look is scheduled.
 */
export function setupFailedFacts(
  status: string,
  steps: readonly { phase: string; status: string; detail?: string | null; cause?: string | null }[] | null,
  reason?: string,
  emptyPool?: EmptyPool | null,
): { line: string; transient: boolean; provider: boolean } {
  const state: OnboardingState = {
    ...initialOnboardingState(),
    steps: (steps ?? []).map((s) => ({
      phase: s.phase as OnboardingState["steps"][number]["phase"],
      status: s.status as OnboardingState["steps"][number]["status"],
      ...(s.detail ? { detail: s.detail } : {}),
      ...(s.cause === "provider" ? { cause: "provider" as const } : {}),
    })),
    ready: true,
    error: status === "error" ? (reason ?? "Onboarding failed.") : null,
    emptyPool: emptyPool ?? null,
  };
  const line = onboardingOutcome(state).line;
  // The pipeline writes this exact clause on the keywords phase when the
  // crawl failed for a reason that clears on its own (#191); reading the
  // phrase keeps this module off domain-analysis and its provider clients.
  const transient = status !== "error" && (steps ?? []).some((s) => /next look is already scheduled/i.test(s.detail ?? ""));
  // A provider that did not answer: ours, not the site's (lib/onboarding/provider-retry.ts).
  const provider = status !== "error" && providerDown(state);
  return { line, transient, provider };
}

/** The ids an `update(...).select(...)` handed back, if it handed back a row. */
function scopeOf(rows: unknown): { workspaceId: string | null; accountId: string | null } {
  const row = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
  return {
    workspaceId: (row?.workspace_id as string | undefined) ?? null,
    accountId: (row?.account_id as string | undefined) ?? null,
  };
}

/**
 * Fold one more event into a run from outside the worker - the draft route,
 * writing the draft in its own invocation after the worker has returned.
 *
 * Read-modify-write on the row's own `phases`, so it composes with whatever
 * the worker left there. A row that has already left `running` is not touched
 * and the call says so: the run was closed as stale, or by a competing write,
 * and a late stamp must not reopen it. With `finish`, the status is settled
 * from the row (planned, the draft) and `finished_at` set.
 */
export async function stampRun(
  supabase: SupabaseClient,
  runId: string,
  event: OnboardingEvent,
  opts: { article?: OnboardingArticle | null; finish?: boolean; amend?: boolean } = {},
): Promise<boolean> {
  const { data } = await supabase.from("onboarding_runs").select(RUN_COLUMNS_WITH_AGENCY).eq("id", runId).maybeSingle();
  const run = data as OnboardingRunRow | null;
  if (!run) return false;
  // A run that finished at its gate, on its first article's outline: the
  // body landing later rewrites that one phase's sentence and nothing else -
  // not the status, not the times, and nobody is announced to again.
  if (run.status !== "running") {
    // Only a run that ended on its first article (done, or partial with no
    // plan beside it), and only that article's phase.
    const endedOnArticle = (run.status === "done" || run.status === "partial") && Boolean(run.article_id);
    if (!opts.amend || !endedOnArticle || event.phase !== "drafting") return false;
    const amended = reduceOnboarding({ ...initialOnboardingState(), steps: run.phases }, event).steps;
    const { error: amendError } = await supabase.from("onboarding_runs").update({ phases: amended }).eq("id", runId).eq("status", run.status);
    return !amendError;
  }

  const before: OnboardingState = {
    ...initialOnboardingState(),
    steps: run.phases,
    planned: run.planned ?? [],
    keywordsFound: run.keywords_found,
    article: opts.article ?? null,
    error: run.error,
    emptyPool: run.empty_pool ?? null,
  };
  const state = reduceOnboarding(before, event);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    phases: state.steps,
    planned: state.planned,
    keywords_found: state.keywordsFound,
    updated_at: now,
  };
  if (opts.article) patch.article_id = opts.article.id;
  if (opts.finish) {
    patch.status = runStatusFrom({
      planned: state.planned,
      article: opts.article ?? (run.article_id ? ({ id: run.article_id } as OnboardingArticle) : null),
      error: state.error,
      steps: state.steps,
      emptyPool: state.emptyPool,
    });
    patch.finished_at = now;
  }
  const { error } = await supabase.from("onboarding_runs").update(patch).eq("id", runId).eq("status", "running");
  if (error) {
    console.error(`[onboarding] run ${runId}: could not stamp ${event.phase}: ${error.message}`);
    return false;
  }
  // The draft route settles most runs, so this is where a `partial` usually
  // gets its final status. The ids come off the row we already read.
  if (opts.finish) {
    await announceOutcome(
      supabase,
      runId,
      String(patch.status),
      { workspaceId: run.workspace_id, accountId: (run as { account_id?: string }).account_id ?? null },
      state.steps,
      { emptyPool: state.emptyPool },
    );
  }
  return true;
}
