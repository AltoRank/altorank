"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/require-auth";
import { analyzeWorkspace, headingsOf, type AnalyzeResult } from "@/lib/refresh/detect";
import { writeBrief } from "@/lib/refresh/brief";
import { sanitizeHtml } from "@/lib/html/sanitize";
import { loadPageBody } from "@/lib/refresh/rewrite";
import { readArticlesWhole } from "@/lib/articles/body-read";
import { pushExecution, exportExecution, type PushResult } from "@/lib/refresh/push";
import { closeOpenTasks, isOpenTask, isStaleRunning, readTasks } from "@/lib/refresh/tasks";
import { recordSpend, anthropicCost } from "@/lib/billing/spend";
import { entitledToScheduledWork, getQuota, needsPlanToShip, SCHEDULED_REWRITES_NEED_PLAN } from "@/lib/billing/quota";
import { draftHoldReason } from "@/lib/billing/trial-hold";
import { canSpend } from "@/lib/billing/spend-gate";
import { takeFreeUse } from "@/lib/billing/free-limits";
import type { BillingOutcome } from "@/lib/billing/failure";
import type { Evidence, ExecutionDecisions, Opportunity, RefreshCandidate } from "@/lib/refresh/types";

/**
 * Server actions for the refresh engine.
 *
 * Every one runs through the caller's cookie client, so RLS scopes what it
 * can see to the caller's account, and every write names the workspace it
 * expects the row to belong to. `pushExecutionAction` is the only one that
 * touches a site, and it is the only one that says so.
 */

const IMPROVEMENTS = "/improvements";

/** Run the detectors for one site now. Database only; no model, no spend. */
export async function analyzeNow(workspaceId: string): Promise<BillingOutcome<{ result: AnalyzeResult }>> {
  const { accountId, user } = await requireAuth(undefined, { workspaceId });
  const supabase = await createClient();
  const use = await takeFreeUse(supabase, "free-improvement-check", { accountId, userEmail: user.email ?? null, workspaceId });
  if (!use.ok) return use;
  const result = await analyzeWorkspace(supabase, workspaceId, { readBodies: readArticlesWhole });
  revalidatePath(IMPROVEMENTS);
  return { ok: true, result };
}

async function ownCandidate(candidateId: string): Promise<RefreshCandidate> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("refresh_candidates")
    .select("*")
    .eq("id", candidateId)
    .maybeSingle();
  if (!data) throw new Error("Candidate not found");
  return data as RefreshCandidate;
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");

/**
 * Why a rewrite scheduled on this site would never run, or null. The same
 * gates cron/refresh applies before it runs one: the switch, a weekday, and
 * an account entitled to scheduled work and not held by its trial.
 */
async function scheduleRefusal(supabase: SupabaseClient, workspaceId: string): Promise<string | null> {
  const { data: ws, error } = await supabase
    .from("workspaces")
    .select("account_id, refresh_enabled, refresh_days")
    .eq("id", workspaceId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!ws) return "Site not found";
  if (!ws.refresh_enabled) {
    return "Scheduled rewrites are off for this site, so nothing scheduled would run. Switch them on in Settings → Improvements, then schedule it.";
  }
  if (!((ws.refresh_days as number[] | null) ?? []).length) {
    return "No weekday is picked for rewrites on this site, so nothing scheduled would run. Pick one in Settings → Improvements, then schedule it.";
  }
  // Asked as the cron asks (no session): the rewrite runs there, so a
  // signed-in operator's bypass must not accept a task the cron would skip.
  const quota = await getQuota(supabase, ws.account_id as string, null);
  const held = draftHoldReason(quota);
  if (held) return held;
  if (!entitledToScheduledWork(quota)) {
    return "Scheduled rewrites need a plan, so nothing scheduled would run. Nothing has been charged; choose a plan on the Billing page, then schedule it.";
  }
  return null;
}

/**
 * What scheduling answered. A refusal arrives as data, not as a throw: a
 * thrown server-action message is a digest in production, and these say
 * what to do next.
 */
export type ScheduleOutcome = { ok: true; id: string } | { ok: false; error: string };

/**
 * Decide to act on a candidate, from a date. The cron runs it on the first
 * enabled weekday on or after that date, one per site per day.
 */
export async function scheduleCandidate(candidateId: string, scheduledFor: string): Promise<ScheduleOutcome> {
  await requireAuth();
  const parsedDate = dateSchema.safeParse(scheduledFor);
  if (!parsedDate.success) return { ok: false, error: "Pick a date" };
  const date = parsedDate.data;
  const candidate = await ownCandidate(candidateId);
  if (candidate.dismissed_at) return { ok: false, error: "This candidate was dismissed" };
  const supabase = await createClient();

  // A task the cron will never pick up is worse than none: it sat on the
  // calendar and in the plan's capacity, and the card promised a run.
  const refusal = await scheduleRefusal(supabase, candidate.workspace_id);
  if (refusal) return { ok: false, error: refusal };

  // One open task per candidate: rescheduling moves it rather than stacking.
  // A rewrite that was cut off mid-run is open too (lib/refresh/tasks.ts);
  // one genuinely running is not, and is left to finish.
  const now = Date.now();
  const tasks = await readTasks(supabase, {
    candidateIds: [candidateId],
    workspaceId: candidate.workspace_id,
    statuses: ["scheduled", "failed", "running"],
  });
  if (tasks.some((t) => t.status === "running" && !isStaleRunning(t, now))) {
    return { ok: false, error: "This page is being rewritten right now. Its result appears under Rewrites when it finishes." };
  }
  const existing = tasks.find((t) => isOpenTask(t, now)) ?? null;

  let id: string;
  if (existing) {
    const { data, error } = await supabase
      .from("refresh_tasks")
      .update({ scheduled_for: date, status: "scheduled", error: null })
      .eq("id", existing.id)
      // Only from the state it was read in: a rewrite that started meanwhile
      // is not pulled back to `scheduled` under the cron.
      .eq("status", existing.status)
      .select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) return { ok: false, error: "This task changed while you were looking at it; reload and try again." };
    id = existing.id;
  } else {
    const { data, error } = await supabase
      .from("refresh_tasks")
      .insert({ candidate_id: candidateId, workspace_id: candidate.workspace_id, scheduled_for: date })
      .select("id")
      .single();
    if (error || !data) throw new Error(error?.message ?? "Could not schedule");
    id = data.id as string;
  }
  revalidatePath(IMPROVEMENTS);
  return { ok: true, id };
}

/** Withdraw a task that has not run: waiting, failed, or cut off mid-rewrite. */
export async function cancelTask(taskId: string): Promise<void> {
  await requireAuth();
  const supabase = await createClient();
  const tasks = await readTasks(supabase, { id: taskId, statuses: ["scheduled", "failed", "running"] });
  await closeOpenTasks(supabase, tasks, { status: "cancelled" });
  revalidatePath(IMPROVEMENTS);
}

/** "Not now." Cancels any pending task with it. */
export async function dismissCandidate(candidateId: string): Promise<void> {
  await requireAuth();
  const candidate = await ownCandidate(candidateId);
  const supabase = await createClient();
  const { error } = await supabase
    .from("refresh_candidates")
    .update({ dismissed_at: new Date().toISOString() })
    .eq("id", candidateId)
    .eq("workspace_id", candidate.workspace_id);
  if (error) throw new Error(error.message);
  const tasks = await readTasks(supabase, {
    candidateIds: [candidateId],
    workspaceId: candidate.workspace_id,
    statuses: ["scheduled", "failed", "running"],
  });
  await closeOpenTasks(supabase, tasks, { status: "cancelled" });
  revalidatePath(IMPROVEMENTS);
}

/** A person's edit to the plan. What the rewrite will read. */
export async function saveBrief(candidateId: string, text: string): Promise<void> {
  await requireAuth();
  const candidate = await ownCandidate(candidateId);
  const supabase = await createClient();
  const trimmed = text.trim();
  const { error } = await supabase
    .from("refresh_candidates")
    .update({ brief: trimmed || null, brief_status: trimmed ? "ready" : "pending" })
    .eq("id", candidateId)
    .eq("workspace_id", candidate.workspace_id);
  if (error) throw new Error(error.message);
  revalidatePath(IMPROVEMENTS);
}

/**
 * Write the brief now, from the evidence and the page's headings. One short
 * structured model call; the deterministic plan when no key is configured.
 * Overwrites whatever is there, which is what a "Regenerate" button means.
 */
export async function generateBrief(candidateId: string): Promise<BillingOutcome<{ text: string }>> {
  const { accountId, user } = await requireAuth();
  const candidate = await ownCandidate(candidateId);
  const supabase = await createClient();

  // The scheduled twin of this call is gated twice over (setRefreshSettings
  // and cron/refresh). Pressing "Generate brief" is the same model call with
  // no gate at all, which made the paywall on scheduled rewrites a formality.
  const gate = await canSpend(supabase, accountId, {
    userEmail: user.email ?? undefined,
    workspaceId: candidate.workspace_id,
    action: "refresh",
  });
  if (!gate.allowed) return { ok: false, error: gate.message };

  let headings: string[] = [];
  let title: string | null = null;
  try {
    const body = await loadPageBody(supabase, candidate);
    headings = headingsOf(body.html);
    title = body.title;
  } catch {
    // The page could not be read; the brief still works from the evidence.
  }

  try {
    const out = await writeBrief({
      url: candidate.url,
      title,
      opportunity: candidate.opportunity as Opportunity,
      evidence: candidate.evidence as Evidence,
      headings,
      wordCount: (candidate.evidence as Evidence).word_count,
    });
    if (out.model && out.inputTokens !== undefined) {
      await recordSpend(supabase, {
        provider: "anthropic",
        operation: out.model,
        costUsd: anthropicCost(out.model, out.inputTokens, out.outputTokens ?? 0),
        inputTokens: out.inputTokens,
        outputTokens: out.outputTokens ?? null,
        workspaceId: candidate.workspace_id,
        articleId: candidate.article_id,
      });
    }
    const { error } = await supabase
      .from("refresh_candidates")
      .update({ brief: out.text, brief_status: "ready" })
      .eq("id", candidateId)
      .eq("workspace_id", candidate.workspace_id);
    if (error) throw new Error(error.message);
    revalidatePath(IMPROVEMENTS);
    return { ok: true, text: out.text };
  } catch (err) {
    await supabase
      .from("refresh_candidates")
      .update({ brief_status: "failed" })
      .eq("id", candidateId)
      .eq("workspace_id", candidate.workspace_id);
    throw err;
  }
}

const decisionSchema = z.object({
  decisions: z.record(z.string(), z.enum(["accepted", "rejected"])),
  edited: z.record(z.string(), z.string().max(200_000)),
  fields: z.object({
    title: z.enum(["accepted", "rejected"]).optional(),
    metaDescription: z.enum(["accepted", "rejected"]).optional(),
  }),
});

/** The reviewer's per-hunk decisions. Saved as they go; nothing is pushed. */
export async function saveExecutionDecisions(executionId: string, decisions: ExecutionDecisions): Promise<void> {
  await requireAuth();
  const parsed = decisionSchema.parse(decisions);
  // A reviewer's own text is stored the way it will be pushed: rebuilt by the
  // allowlist sanitiser, so what another member opens is never raw markup.
  const edited = Object.fromEntries(Object.entries(parsed.edited).map(([id, html]) => [id, sanitizeHtml(html)]));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("refresh_executions")
    .update({ decisions: { ...parsed, edited } })
    .eq("id", executionId)
    .eq("review_status", "awaiting_review")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("This rewrite is no longer awaiting review");
}

export async function rejectExecution(executionId: string): Promise<void> {
  await requireAuth();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("refresh_executions")
    .update({ review_status: "rejected" })
    .eq("id", executionId)
    .eq("review_status", "awaiting_review")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("This rewrite is no longer awaiting review");
  revalidatePath(IMPROVEMENTS);
  revalidatePath(`${IMPROVEMENTS}/${executionId}`);
}

/**
 * THE write to the site. Applies the saved decisions and updates the post in
 * place through the connected adapter, with the gates and the renderer of a
 * publish (lib/refresh/push.ts): a plan, the figure check on what goes out,
 * a page unchanged since the rewrite read it, and the pusher recorded as the
 * approval of the new text. Refuses when nothing was kept, when the page was
 * not published through here, or when the adapter cannot edit.
 */
export async function pushExecutionAction(executionId: string, decisions?: ExecutionDecisions): Promise<PushResult> {
  const { user } = await requireAuth();
  const supabase = await createClient();
  // Save what is on screen first, so the push applies exactly what the
  // reviewer is looking at and not a debounce behind it.
  if (decisions) await saveExecutionDecisions(executionId, decisions);
  const result = await pushExecution(supabase, executionId, { pusher: { id: user.id, email: user.email ?? null } });
  revalidatePath(IMPROVEMENTS);
  revalidatePath(`${IMPROVEMENTS}/${executionId}`);
  revalidatePath("/articles");
  return result;
}

/** The reviewed body as HTML and Markdown, for sites the push cannot reach. */
export async function exportExecutionAction(
  executionId: string,
  decisions?: ExecutionDecisions,
): Promise<{ title: string; html: string; markdown: string; url: string }> {
  await requireAuth();
  const supabase = await createClient();
  if (decisions) await saveExecutionDecisions(executionId, decisions);
  return exportExecution(supabase, executionId);
}

const settingsSchema = z.object({
  enabled: z.boolean(),
  days: z.array(z.number().int().min(0).max(6)).max(2, "Pick at most two days"),
});

/**
 * The per-site switch and weekdays.
 *
 * Turning it ON needs a plan. cron/refresh skips accounts that are not
 * entitled to scheduled work, so an armed schedule on a no-plan account is a
 * switch that says "on" and a cron that will never act on it - and until
 * 2026-09-07 it was worse than inert, because the cron paid for the rewrite's
 * brief before anything checked. Turning it off is always allowed: a plan that
 * lapses must not leave a switch its owner cannot reach.
 */
export async function setRefreshSettings(
  workspaceId: string,
  settings: { enabled: boolean; days: number[] },
): Promise<void> {
  // The site's own account: the plan check and the update below answer for
  // it, not for whichever account the person happens to be looking at.
  const { accountId } = await requireAuth(undefined, { workspaceId });
  const parsed = settingsSchema.parse(settings);
  const supabase = await createClient();
  if (parsed.enabled && (await needsPlanToShip(supabase, accountId))) {
    throw new Error(SCHEDULED_REWRITES_NEED_PLAN);
  }
  const { error } = await supabase
    .from("workspaces")
    .update({ refresh_enabled: parsed.enabled, refresh_days: [...new Set(parsed.days)].sort() })
    .eq("id", workspaceId)
    // Defence in depth over RLS: the id arrives from the browser.
    .eq("account_id", accountId);
  if (error) throw new Error(error.message);
  revalidatePath("/settings/content");
  revalidatePath(IMPROVEMENTS);
}
