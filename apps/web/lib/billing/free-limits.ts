// ---------------------------------------------------------------------------
// What an account without a plan may do free, and how often
// ---------------------------------------------------------------------------
//
// The dashboard is open without a card. Everything that buys AI or search data
// is refused by the spend gate (lib/billing/spend-gate.ts). What is left is
// free to us per press but not without end: a report renders a PDF, an audit
// crawls 40 pages, an invite is an email to a stranger from our domain. Those
// are counted here, for accounts with no plan only. A trial or a plan,
// self-host and operators are never counted.
//
// The numbers are in DOOR_LIMITS (./spend-doors.ts), counted in the database
// under a lock, so two presses at once cannot both be the last one.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getQuota } from "./quota";
import type { SpendDecision } from "./spend-gate";
import { DOOR_LIMITS, returnDoor, takeDoor, type FreeDoor } from "./spend-doors";

/** Invites waiting for an answer that an account without a plan may have at once. */
export const FREE_OPEN_INVITES = 20;

/** The free preview in one line, for the bar over the dashboard. The counts are the limits' own. */
export function freePreviewIncludes(): string {
  const count = (door: FreeDoor, noun: string) => {
    const { limit } = DOOR_LIMITS[door][0];
    return `${limit} ${noun}${limit === 1 ? "" : "s"}`;
  };
  return `One draft and one CMS delivery, plus ${count("free-audit", "site audit")} and ${count("free-report", "report")} every 30 days`;
}

export type FreeUse =
  | { ok: true; /** Whether this account is counted at all. */ counted: boolean; giveBack: () => Promise<void> }
  | { ok: false; error: string; /** A trial or a plan lifts the limit, so the screen offers one. */ trial: true };

export interface FreeUser {
  /** The account that owns the site, or the signed-in one for account-level work. */
  accountId: string;
  /** Same contract as getQuota: an address, or null when there is no session. */
  userEmail: string | null;
  workspaceId?: string | null;
}

const nothingToReturn = async () => undefined;

/** Whether the free limits are counted for this account: it has no plan and no trial. */
export async function onFreeLimits(supabase: SupabaseClient, who: FreeUser): Promise<boolean> {
  return (await getQuota(supabase, who.accountId, who.userEmail)).reason === "no-plan";
}

/**
 * Count one free use of `door`, or refuse it with the sentence to show. Call
 * `giveBack` when the work then failed, so a person is not charged for it.
 */
export async function takeFreeUse(supabase: SupabaseClient, door: FreeDoor, who: FreeUser): Promise<FreeUse> {
  if (!(await onFreeLimits(supabase, who))) return { ok: true, counted: false, giveBack: nothingToReturn };
  const taken = await takeDoor(door, { accountId: who.accountId, workspaceId: who.workspaceId });
  if (!taken.allowed) return { ok: false, error: taken.message, trial: true };
  return { ok: true, counted: true, giveBack: () => returnDoor(door, who.accountId, taken.useId) };
}

/**
 * Whether the spend gate's refusal of an audit still leaves the monthly free
 * one: the account has no plan, and nothing else (a pause, a failed card)
 * stands in the way. The audit reads the site itself and buys nothing.
 */
export function freeAuditOpen(gate: SpendDecision): boolean {
  return !gate.allowed && gate.quota.reason === "no-plan" && gate.reason !== "paused" && gate.reason !== "past-due";
}

export type FreeAudit = { ok: true; /** The audit read nothing: the month's one is still there. */ giveBack: () => Promise<void> } | { ok: false; error: string; /** The month's one is used, and a trial opens more. */ used: boolean };

/** Count the month's free audit, and today's tries at one. */
export async function takeFreeAudit(who: FreeUser): Promise<FreeAudit> {
  const month = await takeDoor("free-audit", who);
  if (!month.allowed) return { ok: false, error: month.message, used: true };
  const giveBack = () => returnDoor("free-audit", who.accountId, month.useId);
  const tried = await takeDoor("free-audit-try", who);
  if (!tried.allowed) {
    await giveBack();
    return { ok: false, error: tried.message, used: false };
  }
  return { ok: true, giveBack };
}
