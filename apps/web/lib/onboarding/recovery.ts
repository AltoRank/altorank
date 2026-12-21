import type { SupabaseClient } from "@supabase/supabase-js";
import { providerDown, stepProposal, type OnboardingRunRow, type OnboardingState } from "./events";
import { STOPPED_TO_CHANGE } from "./stop-to-change";
import { PROVIDER_RETRY_AFTER_MS, PROVIDER_RETRY_WITHIN_MS } from "./provider-retry-window";

export type RecoveryStage = "keywords" | "planning" | "drafting";
export interface Recovery {
  stage: RecoveryStage;
  source: OnboardingRunRow;
}

// Shared by the overnight sweep, setup and the delayed email. Never turn
// a missing owner decision, refusal or a deliberate stop into consent.
//
// One proposal is not a decision left to the owner alone: the one made
// because our results provider answered nothing (`unanswered`). The topic
// was never the question; the check was missing, and it is ours to make.
// The retry reads the pages and writes from a checked search, as a first
// look does when the provider answers, and never from the unchecked one.
// Once the owner says "write this" the site has an article and the sweep
// leaves it alone (./provider-retry.ts `checkSite`).
export function recoveryStage(state: Pick<OnboardingState, "steps" | "planned" | "emptyPool" | "error">): RecoveryStage | null {
  const { steps, planned, error } = state;
  const unansweredProposal = steps.some(s => s.cause === "needs_owner_input" && stepProposal(s.proposal)?.unanswered === true);
  if (error === STOPPED_TO_CHANGE || steps.some(s => s.cause === "needs_business" || (s.cause === "needs_owner_input" && !unansweredProposal) || s.cause === "shopify_wall")) return null;
  const planning = steps.find(s => s.phase === "planning");
  const drafting = steps.find(s => s.phase === "drafting");
  const interrupted = (status?: string) => status === "failed" || (status === "active" && !!error);
  if (planned.length) {
    return planning?.status === "done" && interrupted(drafting?.status) ? "drafting" : null;
  }
  if (steps.some(s => s.phase === "keywords" && s.cause === "provider" && (s.status === "failed" || s.status === "skipped"))) return "keywords";
  if (interrupted(planning?.status) || providerDown(state)) return "planning";
  return null;
}

export function recoveryFor(run: OnboardingRunRow): RecoveryStage | null {
  if (run.article_id || (run.status !== "partial" && run.status !== "error")) return null;
  return recoveryStage({ steps: run.phases ?? [], planned: run.planned ?? [], emptyPool: run.empty_pool ?? null, error: run.error });
}

// A signed dispatch carries only an id. Check the immediate predecessor
// again, after the new worker has exclusively claimed its own run.
export async function readRecovery(db: SupabaseClient, current: OnboardingRunRow, accountId: string, previousId: string): Promise<Recovery> {
  const { data, error } = await db.from("onboarding_runs")
    .select("id, workspace_id, account_id, status, phases, planned, keywords_found, article_id, error, empty_pool, started_at, updated_at, finished_at")
    .eq("workspace_id", current.workspace_id).eq("account_id", accountId)
    .lt("started_at", current.started_at).order("started_at", { ascending: false }).limit(1).maybeSingle();
  const source = data as OnboardingRunRow | null;
  const stage = source && recoveryFor(source);
  const age = Date.parse(current.started_at) - Date.parse(source?.finished_at ?? "");
  if (error || !source || source.id !== previousId || !stage || !(age >= PROVIDER_RETRY_AFTER_MS && age <= PROVIDER_RETRY_WITHIN_MS)) {
    throw new Error("The earlier setup could not be verified. No work was repeated.");
  }
  const check = await db.from("articles").select("id", { count: "exact", head: true })
    .eq("workspace_id", current.workspace_id).neq("status", "error");
  if (check.error || check.count !== 0) throw new Error("Could not confirm that the first article is still missing.");
  return { stage, source };
}
