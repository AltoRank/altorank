/**
 * What the scheduled work is expected to cost, from what the users have set.
 *
 * Operations showed what providers charged. It could not answer the question
 * that comes first - "what is this going to cost next month?" - which depends
 * not on the rate card alone but on the users: how many keywords they chose to
 * track, whether auto-generate is on, how many GEO prompts they defined. Those
 * are the drivers, and every rule here mirrors the cron that spends the money,
 * so the number is a forecast of the code, not a guess about it.
 *
 * Unit costs come from actuals when there are enough observations, and from
 * the dated defaults below otherwise. The card says which.
 */

import type { PlanTier } from "@/lib/stripe";
import { geoQuestionCap, TRACK_CAP, trackedKeywordCap } from "./plan-volumes";

/** Days and weeks in an average month; the crons run daily and weekly. */
const DAYS = 30.4;
const WEEKS = 4.35;

export type RateCard = {
  /** One standard-queue SERP, cron/serp. */
  serpQueued: number;
  /** One backlinks/backlinks call, weekly inside cron/serp. */
  backlinksSync: number;
  /** DataForSEO per article written: advanced SERP + keywords_for_keywords. */
  dfsPerArticle: number;
  /** Model cost per article, from anthropic rows with an article_id. */
  modelPerArticle: number;
  /** One sampled answer from a consumer AI surface on the standard queue, cron/geo. */
  geoProbe: number;
  /** One full first look, cron/analyze - one-off per workspace. */
  firstLook: number;
};

/**
 * Verified 2026-09-02 against live calls and provider_spend; the two results
 * pages again on 2026-12-27. DataForSEO doubled the first ten results on
 * 2026-12-21, when it put the check for a made-up page in the price.
 */
export const DEFAULT_RATES: RateCard = {
  serpQueued: 0.0012,
  backlinksSync: 0.05,
  dfsPerArticle: 0.004 + 0.09,
  modelPerArticle: 0.16,
  geoProbe: 0.0012,
  firstLook: 0.12,
};

/** How many surfaces cron/geo asks per prompt. Mirrors GEO_SURFACES. */
export const GEO_ENGINES = 3;
/** workspaces.geo_samples when a row predates it. */
export const GEO_DEFAULT_SAMPLES = 5;
/** cron/serp tracks at most this many keywords per workspace, or fewer on a smaller plan. */
export { TRACK_CAP };
/** cron/geo starts at most this many sweeps a day. */
export const GEO_WORKSPACES_PER_RUN = 3;

export type WorkspaceDrivers = {
  id: string;
  domain: string;
  /** planned + shipped keywords, plus article keywords not already counted. */
  trackedKeywords: number;
  autoGenerate: boolean;
  /** workspaces.auto_generate_weekly_limit; cron/generate defaults to PAID_DEFAULT_PACE. */
  weeklyLimit: number | null;
  geoTracking: boolean;
  enabledPrompts: number;
  /** workspaces.geo_samples: answers per prompt per surface in each weekly sweep. */
  geoSamples?: number | null;
  needsFirstLook: boolean;
  /** The plan the account pays for: it caps the keywords and questions the crons buy. Null without one. */
  plan?: PlanTier | null;
};

/**
 * The scheduled jobs the Operations schedule reports an actual cost for.
 * `analyze` is the first look, whether the nightly cron or setup bought it;
 * `refresh` is the scheduled rewrite, which has no forecast of its own.
 */
export type JobKey = "serp" | "backlinks" | "generate" | "geo" | "analyze" | "refresh";
/** The jobs with a monthly forecast. */
export type ForecastJob = "serp" | "backlinks" | "generate" | "geo";

export type WorkspaceForecast = {
  id: string;
  domain: string;
  /** USD per month, by job. `analyze` is a one-off and reported separately. */
  monthly: Record<ForecastJob, number>;
  oneOff: number;
  total: number;
};

export function forecastWorkspace(w: WorkspaceDrivers, rates: RateCard = DEFAULT_RATES): WorkspaceForecast {
  const holder = { reason: w.plan ? "plan" : "no-plan", plan: w.plan ?? null };
  const tracked = Math.min(w.trackedKeywords, trackedKeywordCap(holder));
  const asked = Math.min(w.enabledPrompts, geoQuestionCap(holder));
  const serp = tracked * rates.serpQueued * DAYS;
  const backlinks = rates.backlinksSync * WEEKS;

  // cron/generate: `auto_generate_weekly_limit ?? PAID_DEFAULT_PACE` drafts a week, opt-in.
  const perWeek = w.autoGenerate ? (w.weeklyLimit ?? 2) : 0;
  const generate = perWeek * WEEKS * (rates.dfsPerArticle + rates.modelPerArticle);

  // cron/geo: every enabled prompt on every surface, sampled geo_samples
  // times, weekly, opt-in, and only when there is something to ask - the code
  // refuses an empty prompt set on purpose.
  const geo = w.geoTracking && w.enabledPrompts > 0
    ? asked * GEO_ENGINES * (w.geoSamples ?? GEO_DEFAULT_SAMPLES) * rates.geoProbe * WEEKS
    : 0;

  const oneOff = w.needsFirstLook ? rates.firstLook : 0;
  const monthly = { serp, backlinks, generate, geo };
  const total = serp + backlinks + generate + geo;
  return { id: w.id, domain: w.domain, monthly, oneOff, total };
}

export type Forecast = {
  perWorkspace: WorkspaceForecast[];
  byJob: Record<ForecastJob, number>;
  oneOff: number;
  monthlyTotal: number;
  /** Set when more workspaces opted into GEO than one weekly run can serve. */
  geoBacklog: number;
};

export function forecastAll(workspaces: WorkspaceDrivers[], rates: RateCard = DEFAULT_RATES): Forecast {
  const perWorkspace = workspaces.map((w) => forecastWorkspace(w, rates));
  const byJob = { serp: 0, backlinks: 0, generate: 0, geo: 0 };
  let oneOff = 0;
  for (const f of perWorkspace) {
    byJob.serp += f.monthly.serp;
    byJob.backlinks += f.monthly.backlinks;
    byJob.generate += f.monthly.generate;
    byJob.geo += f.monthly.geo;
    oneOff += f.oneOff;
  }
  const geoOptIns = workspaces.filter((w) => w.geoTracking && w.enabledPrompts > 0).length;
  return {
    perWorkspace,
    byJob,
    oneOff,
    monthlyTotal: byJob.serp + byJob.backlinks + byJob.generate + byJob.geo,
    geoBacklog: Math.max(0, geoOptIns - GEO_WORKSPACES_PER_RUN),
  };
}

/** A call cron/geo makes: the app scrapers, AI Mode, and the old llm_responses probes. */
function isGeoOperation(operation: string): boolean {
  return operation.startsWith("/ai_optimization/") || operation.startsWith("/serp/google/ai_mode/");
}

/**
 * A read of a queued task, which is free. It used to be recorded at the price
 * its answer repeats, the one the post had already recorded, so an older row
 * counts its task a second time (found 2026-12-28).
 */
export function isTaskRead(operation: string): boolean {
  return operation.includes("/task_get/");
}

/** provider_spend.job, as the schedule files it. A job not named here is not a scheduled one. */
const JOB_OF: Record<string, JobKey> = {
  "cron.generate": "generate",
  "cron.serp": "serp",
  // observedCron's names use underscores (cron.serp_collect), not the path's
  // hyphen; lib/billing/__tests__/scheduled-jobs.test.ts reads them from the
  // routes so the two cannot drift.
  "cron.serp_collect": "serp",
  "cron.geo": "geo",
  "cron.analyze": "analyze",
  "cron.refresh": "refresh",
  // Setup is a first look bought from the wizard instead of the night.
  onboarding: "analyze",
};

/**
 * Which scheduled job a recorded call belongs to, so actuals can sit in the
 * same row as the forecast. Null for anything not driven by a cron.
 *
 * By the work that bought it (provider_spend.job, migration 116) when the row
 * says: every call a cron makes is filed under that cron (observedCron), and
 * setup's under the first look. A row from before that is read the old way,
 * by its endpoint, with two corrections: a call made under a first look's
 * budget (a `stage`) is the first look's, and a model call is the writer's
 * only when it was bought for an article. Before, every model call - a
 * refresh, the wizard's profile read, setup's - was filed under generate, and
 * the first look's Actual was always empty.
 */
export function jobForSpend(row: {
  provider: string;
  operation: string;
  job?: string | null;
  stage?: string | null;
  hasArticle?: boolean;
}): JobKey | null {
  if (row.job) {
    const job = JOB_OF[row.job] ?? null;
    // The weekly backlink sync runs inside cron/serp and has a row of its own.
    if (job === "serp" && row.operation.startsWith("/backlinks/")) return "backlinks";
    return job;
  }
  if (row.stage) return "analyze";
  if (row.operation.startsWith("editor/")) return null;
  if (row.provider === "anthropic") return row.hasArticle ? "generate" : null;
  if (row.operation.startsWith("/serp/google/organic/task_")) return "serp";
  if (row.operation.startsWith("/serp/google/organic/tasks_ready")) return "serp";
  if (row.operation.startsWith("/backlinks/")) return "backlinks";
  if (isGeoOperation(row.operation)) return "geo";
  if (row.operation.startsWith("/serp/google/organic/live/advanced")) return "generate";
  if (row.operation.startsWith("/keywords_data/google_ads/keywords_for_keywords")) return "generate";
  return null;
}

/** Calls summed by provider and operation: what the rate card is measured from. */
export interface PricedGroup {
  provider: string;
  operation: string;
  /** Bought for an article. */
  hasArticle: boolean;
  /** Calls that reported a price. */
  priced: number;
  /** What those calls cost. */
  usd: number;
  /** provider_spend.job (migration 116), when the rows say. */
  job?: string | null;
  /** Made in the last 30 days, the Operations page's window. Unset when the caller does not split by date. */
  recent?: boolean;
}

/**
 * Whether a model call is part of writing an article, for "model cost per
 * article". The editor's rewrites and the scheduled refresh are bought for an
 * article that is already written: counted in, every rewrite pressed on a
 * draft raised the forecast cost of every draft not yet written. The same
 * rule is in migration 116's provider_spend_summary (`model_articles`).
 */
export function writesArticle(row: { provider: string; operation: string; job?: string | null }): boolean {
  return row.provider === "anthropic" && !row.operation.startsWith("editor/") && row.job !== "editor" && row.job !== "cron.refresh";
}

/**
 * A rate card with any unit we have measured enough times swapped in for its
 * default. Three observations is the floor: one call is an anecdote.
 */
export function measuredRates(
  observed: Array<{ provider: string; operation: string; costUsd: number | null; articleId?: string | null; job?: string | null }>,
  base: RateCard = DEFAULT_RATES,
): { rates: RateCard; measured: Array<keyof RateCard> } {
  const priced = observed.filter((o) => o.costUsd !== null);
  const groups: PricedGroup[] = priced.map((o) => ({ provider: o.provider, operation: o.operation, job: o.job ?? null, hasArticle: Boolean(o.articleId), priced: 1, usd: o.costUsd as number }));
  const articles = new Set(priced.filter((o) => writesArticle(o) && o.articleId).map((o) => o.articleId));
  return measuredRatesFromGroups(groups, articles.size, base);
}

/** What one call costs on average, or null under three priced calls. */
function averagePrice(groups: readonly PricedGroup[]): number | null {
  let n = 0;
  let usd = 0;
  for (const g of groups) {
    n += g.priced;
    usd += g.usd;
  }
  return n >= 3 ? usd / n : null;
}

/**
 * The same from sums (lib/admin/spend-summary.ts), so the card is measured on
 * every recorded call rather than on the rows one read returned.
 *
 * A unit price goes by the last 30 days when they hold enough calls, and by
 * every recorded call otherwise. A provider changes a price overnight, and an
 * average since the first call takes months to follow.
 *
 * `modelArticles` is the number of distinct articles priced model calls that
 * write an article (writesArticle) were bought for. It counts every recorded
 * call, so the model cost per article is measured on all of them too.
 */
export function measuredRatesFromGroups(
  groups: readonly PricedGroup[],
  modelArticles: number,
  base: RateCard = DEFAULT_RATES,
): { rates: RateCard; measured: Array<keyof RateCard> } {
  const avg = (pred: (g: PricedGroup) => boolean): number | null => {
    const calls = groups.filter(pred);
    return averagePrice(calls.filter((g) => g.recent)) ?? averagePrice(calls);
  };
  const rates: RateCard = { ...base };
  const measured: Array<keyof RateCard> = [];
  const set = (k: keyof RateCard, v: number | null) => { if (v !== null) { rates[k] = v; measured.push(k); } };

  // cron/serp posts up to a hundred keywords in one paid call and
  // cron/serp-collect reads them back one by one, so one keyword's price is
  // what the posts cost over the results read.
  const queuedPrice = (calls: readonly PricedGroup[]): number | null => {
    let posted = 0;
    let read = 0;
    for (const g of calls) {
      if (g.operation === "/serp/google/organic/task_post") posted += g.usd;
      if (g.operation.startsWith("/serp/google/organic/task_get/")) read += g.priced;
    }
    return posted > 0 && read >= 3 ? posted / read : null;
  };
  set("serpQueued", queuedPrice(groups.filter((g) => g.recent)) ?? queuedPrice(groups));
  set("backlinksSync", avg((o) => o.operation.startsWith("/backlinks/backlinks")));
  // The posts only: a sample is billed at task_post, and its free task_get
  // would halve the average.
  set("geoProbe", avg((o) => isGeoOperation(o.operation) && o.operation.includes("/task_post")));

  const serpAdv = avg((o) => o.operation.startsWith("/serp/google/organic/live/advanced"));
  const kfk = avg((o) => o.operation.startsWith("/keywords_data/google_ads/keywords_for_keywords"));
  if (serpAdv !== null && kfk !== null) set("dfsPerArticle", serpAdv + kfk);

  // Model cost per article: the writing calls' spend over distinct articles.
  if (modelArticles >= 3) {
    const model = groups.filter((g) => writesArticle(g) && g.hasArticle).reduce((a, g) => a + g.usd, 0);
    set("modelPerArticle", model / modelArticles);
  }
  return { rates, measured };
}
