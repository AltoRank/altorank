// ---------------------------------------------------------------------------
// How much of each thing a plan includes, beyond articles and sites
// ---------------------------------------------------------------------------
//
// Every plan has every feature; they differ by volume. Articles are in
// PLAN_ARTICLE_LIMITS (lib/stripe.ts) and sites in PLAN_WORKSPACE_LIMITS
// (./workspaces.ts). The rest is here, in one place, so the job that does the
// work, the page that shows the limit and the list on the Billing page read
// the same number.
//
// Self-host and operator accounts are never capped by a plan: the functions
// below answer with the product's own ceiling for them, or with null.
//
// Pure and client-safe: lib/stripe.ts builds its feature lists from it.

import type { PlanTier } from "@/lib/stripe";

/** The most keywords any one site is ranked for each night, whatever the plan. */
export const TRACK_CAP = 200;
/** The most AI visibility questions any one site may keep, whatever the plan. */
export const GEO_PROMPT_LIMIT = 25;

/** Keywords ranked each night, per site. */
export const PLAN_TRACKED_KEYWORDS: Record<PlanTier, number> = {
  solo: 50,
  starter: TRACK_CAP,
  growth: TRACK_CAP,
  scale: TRACK_CAP,
};

/** AI visibility questions asked each week, per site. */
export const PLAN_GEO_QUESTIONS: Record<PlanTier, number> = {
  solo: 5,
  starter: GEO_PROMPT_LIMIT,
  growth: GEO_PROMPT_LIMIT,
  scale: GEO_PROMPT_LIMIT,
};

/** Keyword research runs a person (or their agent) may start, per account and calendar month. Null: not counted. */
export const PLAN_RESEARCH_RUNS: Record<PlanTier, number | null> = {
  solo: 5,
  starter: 50,
  growth: 200,
  scale: null,
};

/**
 * AI edits per account and calendar month: a rewritten title, description or
 * selection, a rewritten article, or a new image, one each. Null: not counted.
 */
export const PLAN_AI_EDITS: Record<PlanTier, number | null> = {
  solo: 100,
  starter: 500,
  growth: 2000,
  scale: null,
};

/**
 * How many of the account's sites the plan does new work on. Null: every
 * site there is. Only Solo has a number: an account that comes down to it
 * with more sites keeps them all, and one of them goes on being worked on
 * (./covered-sites.ts).
 */
export const PLAN_COVERED_SITES: Record<PlanTier, number | null> = {
  solo: 1,
  starter: null,
  growth: null,
  scale: null,
};

/** The part of a Quota these need. */
export type PlanHolder = { reason: string; plan: PlanTier | null } | null | undefined;

const tierOf = (holder: PlanHolder): PlanTier | null => (holder?.reason === "plan" ? holder.plan : null);

/** Keywords cron/serp ranks each night on one of this account's sites. */
export function trackedKeywordCap(holder: PlanHolder): number {
  const tier = tierOf(holder);
  return tier ? PLAN_TRACKED_KEYWORDS[tier] : TRACK_CAP;
}

/** Questions cron/geo asks each week on one of this account's sites. */
export function geoQuestionCap(holder: PlanHolder): number {
  const tier = tierOf(holder);
  return tier ? PLAN_GEO_QUESTIONS[tier] : GEO_PROMPT_LIMIT;
}
