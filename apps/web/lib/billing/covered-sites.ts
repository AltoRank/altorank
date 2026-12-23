// ---------------------------------------------------------------------------
// Which of an account's sites its plan does new work on
// ---------------------------------------------------------------------------
//
// Adding a site is refused at the plan's limit (./workspaces.ts), but an
// account can come down to a smaller plan with more sites than it includes.
// Nothing is deleted then. On a plan with a number in PLAN_COVERED_SITES the
// oldest site that is not paused goes on being worked on, and the others stay
// readable and editable with nothing new bought for them. Pausing a site
// hands its place to the next one, so the owner picks which it is.

import type { SupabaseClient } from "@supabase/supabase-js";
import { PLAN_LABELS } from "@/lib/stripe";
import { accountCountingClient } from "./account-client";
import { PLAN_COVERED_SITES, type PlanHolder } from "./plan-volumes";

/** What to show for a site the plan does not cover. */
export function siteNotCoveredMessage(planLabel: string, limit: number): string {
  return `${planLabel} covers ${limit === 1 ? "one site" : `${limit} sites`}, and this account has more. Nothing new is written or looked up for this one; everything on it stays here to read and edit. To switch to it, pause the other site, or choose a bigger plan on the Billing page.`;
}

/**
 * The sentence to show when this account's plan does not cover the site, or
 * null when it does. A list that cannot be read refuses nothing: a failed
 * read is not an answer about someone's plan.
 */
export async function siteNotCovered(
  supabase: SupabaseClient,
  holder: PlanHolder,
  site: { accountId: string; workspaceId: string },
): Promise<string | null> {
  if (holder?.reason !== "plan" || !holder.plan) return null;
  const limit = PLAN_COVERED_SITES[holder.plan];
  // No number, or a plan this code does not know: every site is covered.
  if (limit == null) return null;
  // Account-wide: a member scoped to one site sees only that site, and would
  // be told it is covered.
  const { data, error } = await accountCountingClient(supabase)
    .from("workspaces")
    .select("id")
    .eq("account_id", site.accountId)
    .neq("status", "paused")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);
  if (error) {
    console.warn(`[billing] covered sites: could not read the sites of ${site.accountId} (${error.message})`);
    return null;
  }
  const covered = (data ?? []).map((row) => row.id as string);
  if (covered.length < limit || covered.includes(site.workspaceId)) return null;
  return siteNotCoveredMessage(PLAN_LABELS[holder.plan], limit);
}
