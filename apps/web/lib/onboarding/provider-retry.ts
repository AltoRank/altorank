// ---------------------------------------------------------------------------
// Retry eligible interrupted first looks from the last safe step.
// The normal account gate, unique live run, worker claim and both preview
// budgets still apply. Only provider outages get the existing run exemption.
// Outlined drafts follow their separate owed-body path.
// ---------------------------------------------------------------------------

import type { SupabaseClient } from "@supabase/supabase-js";
import { recordEvent } from "@/lib/observability/record";
import type { OnboardingRunRow } from "./events";
import { recoveryFor } from "./recovery";
import { startRun } from "./run-store";
import { dispatchWorker } from "./run-dispatch";
import { providerRetryAllowed } from "./provider-retry-gate";
import { recordRunStarted } from "./step-events";
import { PROVIDER_RETRY_AFTER_MS, PROVIDER_RETRY_WITHIN_MS } from "./provider-retry-window";
import { checkProviderBalance, type ProviderBalance } from "@/lib/seo/balance";

export { providerRetryAllowed, PROVIDER_RETRY_AFTER_MS, PROVIDER_RETRY_WITHIN_MS };

/** Runs started per night: each buys a site read and keyword research. */
export const PROVIDER_RETRY_BATCH = 3;
/**
 * Finished runs read per page. `partial` runs that are not provider-down are
 * filtered out after the read (the cause is inside the phases), so the sweep
 * pages through the whole window rather than stopping at the first page: a
 * capped read let other partial runs push a provider-down run out of reach
 * while the screen promised it a retry (review, 2026-10-12).
 */
const PAGE = 50;
/** At most this many pages a night: 1,000 partial runs in three days is not a quiet night. */
const MAX_PAGES = 20;

export interface ProviderRetryDeps {
  allowed?: typeof providerRetryAllowed;
  start?: typeof startRun;
  dispatch?: (runId: string, previousId: string) => Promise<void>;
  /** The search-data balance, read (and reported when low) once per sweep. */
  balance?: () => Promise<ProviderBalance | null>;
}

export type ProviderRetryOutcome = { workspaceId: string; runId?: string; skipped?: string };

export async function retryProviderDownRuns(
  supabase: SupabaseClient,
  now: number = Date.now(),
  deps: ProviderRetryDeps = {},
): Promise<ProviderRetryOutcome[]> {
  const allowed = deps.allowed ?? providerRetryAllowed;
  const start = deps.start ?? startRun;
  const dispatch = deps.dispatch ?? ((runId: string, previousId: string) => dispatchWorker(runId, { previousId }));
  // Still out: leave every run for the night the balance is back. Unknown
  // (no answer, no credentials) is not empty, and the sweep goes on.
  const balance = await (deps.balance ?? (() => checkProviderBalance(supabase)))().catch(() => null);
  if (balance?.empty) return [];
  type Row = OnboardingRunRow & { account_id: string };
  const candidates: Row[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await supabase
      .from("onboarding_runs")
      .select("id, workspace_id, account_id, status, phases, planned, keywords_found, article_id, error, empty_pool, started_at, updated_at, finished_at")
      .in("status", ["partial", "error"])
      .lte("finished_at", new Date(now - PROVIDER_RETRY_AFTER_MS).toISOString())
      .gte("finished_at", new Date(now - PROVIDER_RETRY_WITHIN_MS).toISOString())
      .order("finished_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`provider retry: could not read finished runs (${error.message})`);
    const rows = (data ?? []) as Row[];
    // Filtered here, before anything counts against the night's batch.
    candidates.push(...rows.filter((row) => recoveryFor(row)));
    if (rows.length < PAGE) break;
  }

  const out: ProviderRetryOutcome[] = [];
  let started = 0;
  for (const row of candidates) {
    if (started >= PROVIDER_RETRY_BATCH) break;
    const workspaceId = row.workspace_id;
    // A user can recover in another tab while we check the spend gate.
    // Re-read the site just before insertion too. startRun handles races
    // with an in-flight run via its unique index.
    const checkSite = async () => {
      const { data: latest, error: runError } = await supabase
        .from("onboarding_runs")
        .select("id")
        .eq("workspace_id", workspaceId)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (runError || !latest) return "could not verify latest run";
      if (latest.id !== row.id) return "newer run";
      const { count, error } = await supabase
        .from("articles")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .neq("status", "error");
      if (error || count == null) return "could not verify articles";
      return count > 0 ? "has an article" : null;
    };
    const skipped = await checkSite();
    if (skipped === "newer run") continue;
    const canSpend = () => allowed(supabase, row.account_id, workspaceId).catch(() => false);
    if (skipped || !(await canSpend())) {
      out.push({ workspaceId, skipped: skipped ?? "not allowed" });
      continue;
    }
    const res = await start(supabase, { id: workspaceId, account_id: row.account_id }, now, {
      mayCreate: async () => ((await canSpend()) ? checkSite() : "not allowed"),
    });
    if (res.refused !== undefined) {
      out.push({ workspaceId, skipped: res.refused });
      continue;
    }
    if (!res.created) {
      out.push({ workspaceId, skipped: "a run is already going" });
      continue;
    }
    started += 1;
    const stage = recoveryFor(row);
    await dispatch(res.runId, row.id);
    await recordEvent(
      {
        level: "info",
        source: "onboarding.provider_retry",
        message: `An interrupted first look was restarted at ${stage} (run ${res.runId}, after ${row.id}).`,
        workspaceId,
        accountId: row.account_id,
        context: { runId: res.runId, previousRunId: row.id, stage },
      },
      supabase,
    );
    await recordRunStarted(supabase, { workspaceId, accountId: row.account_id, userId: null, runId: res.runId, trigger: "provider_retry" });
    out.push({ workspaceId, runId: res.runId });
  }
  return out;
}
