// ---------------------------------------------------------------------------
// What a plan includes a number of each month, counted as it is used
// ---------------------------------------------------------------------------
//
// Two things a person can press again and again on a plan: keyword research
// and AI edits. Each press is counted for the account in the same table and
// under the same lock as every other counted door (./spend-doors.ts), from
// the first of the calendar month in UTC, so they refill on the day the
// articles do. The numbers are in ./plan-volumes.ts.
//
// Self-host, operators, the Custom plan and an account without a plan are
// not counted here: the first three have no number, and the spend gate
// (./spend-gate.ts) has already refused the last.

import { PLAN_LABELS, PLAN_RUNGS, type PlanTier } from "@/lib/stripe";
import { PLAN_AI_EDITS, PLAN_RESEARCH_RUNS, type PlanHolder } from "./plan-volumes";
import { returnDoor, takeDoor, type DoorDeps } from "./spend-doors";

export type PlanUseKind = "research" | "ai-edit";

const KINDS = {
  research: { door: "plan-research", included: PLAN_RESEARCH_RUNS, noun: "keyword research runs" },
  "ai-edit": { door: "plan-ai-edit", included: PLAN_AI_EDITS, noun: "AI edits" },
} as const;

export type PlanUse =
  | { ok: true; /** The work did not happen: hand the use back. */ giveBack: () => Promise<void> }
  | { ok: false; error: string };

const nothingToReturn = async () => undefined;

/** Seconds since the first of this month, UTC. Never zero, so a use at midnight on the 1st still counts itself. */
export function monthWindowSeconds(now: number): number {
  const d = new Date(now);
  return Math.max(1, Math.floor((now - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)) / 1000));
}

function refillDate(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** What is said when the month's are used: how many there were, when they refill, and the plan with more. */
export function planUseRefusal(kind: PlanUseKind, tier: PlanTier, now: number): string {
  const { included, noun } = KINDS[kind];
  const limit = included[tier] ?? 0;
  const bigger = PLAN_RUNGS.slice(PLAN_RUNGS.indexOf(tier) + 1).find((t) => (included[t] ?? 0) > limit);
  const more = bigger
    ? ` ${PLAN_LABELS[bigger]} includes ${(included[bigger] ?? 0).toLocaleString("en-US")}.`
    : " Write to hello@altorank.co if you need more.";
  return `This month's ${limit.toLocaleString("en-US")} ${noun} on ${PLAN_LABELS[tier]} are used. They refill on ${refillDate(now)}.${more}`;
}

/** Count one use for the account, or refuse it with the sentence to show. */
export async function takePlanUse(
  kind: PlanUseKind,
  holder: PlanHolder,
  who: { accountId: string; workspaceId?: string | null },
  deps: DoorDeps = {},
): Promise<PlanUse> {
  const tier = holder?.reason === "plan" ? holder.plan : null;
  const { door, included } = KINDS[kind];
  const limit = tier ? included[tier] : null;
  if (!tier || limit === null) return { ok: true, giveBack: nothingToReturn };
  const now = (deps.now ?? Date.now)();
  const taken = await takeDoor(door, who, { limits: [{ scope: "account", limit, windowSeconds: monthWindowSeconds(now) }] }, deps);
  if (!taken.allowed) return { ok: false, error: planUseRefusal(kind, tier, now) };
  return { ok: true, giveBack: () => returnDoor(door, who.accountId, taken.useId, deps) };
}
