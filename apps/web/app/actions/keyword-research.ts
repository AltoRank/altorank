"use server";

// ---------------------------------------------------------------------------
// The research drawer's server side
// ---------------------------------------------------------------------------
//
// Every action names its workspace and checks the caller can see it: RLS
// narrows to the account, not to the site, and the drawer follows the sidebar
// switcher rather than offering a picker of its own.
//
// Research proposes. Only `scheduleCandidates` and `scheduleStored` write to
// the calendar, and both go through `scheduleKeywords`, which respects the
// pace and the 60-keyword cap. Nothing here generates or publishes an article.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decoratePlannedKeywords, scheduleKeywords, PLAN_MAX_ENTRIES } from "@/lib/onboarding/plan";
import type { BusinessProfile } from "@/lib/onboarding/business-profile";
import { intentKey } from "@/lib/keyword-research/intent";
import {
  emptyFunnel,
  loadResearchWorkspace,
  researchFind,
  researchGenerate,
  researchImport,
  researchPlaybook,
  type GenerateInput,
  type ResearchWorkspace,
} from "@/lib/keyword-research/pipeline";
import { parseTermList, planCapacity } from "@/lib/keyword-research/funnel";
import { KEYWORD_INSTRUCTIONS_MAX, readKeywordInstructions } from "@/lib/keyword-research/instructions";
import { PLAYBOOKS, competitorName, playbookExamples, type PlaybookId } from "@/lib/keyword-research/seeds";
import { runResearchChat, type ChatReply, type ChatTurn } from "@/lib/keyword-research/chat";
import { hasDataForSEOCredentials, hasModelCredentials, modelHint, modelUnavailableNote, providerHint } from "@/lib/keyword-research/availability";
import { keywordProvenance } from "@/lib/keyword-research/provenance";
import type { PlanCapacity, ResearchCandidate, ResearchKind, ResearchResult } from "@/lib/keyword-research/types";
import { requireAuth } from "@/lib/auth/require-auth";
import { canSpend, type SpendDecision } from "@/lib/billing/spend-gate";
import { takePlanUse } from "@/lib/billing/plan-uses";

export interface StoredKeyword {
  id: string;
  term: string;
  volume: number | null;
  difficulty: number | null;
  intent: string;
  created_at: string;
}

export interface PlaybookCard {
  id: PlaybookId;
  title: string;
  description: string;
  pattern: string;
  examples: string[];
  /** False when the profile lacks what the template needs; the card says which. */
  available: boolean;
  needs: string;
}

export interface ResearchContext {
  workspace: { id: string; name: string; domain: string };
  profile: BusinessProfile;
  capacity: PlanCapacity;
  weeklyLimit: number;
  instructions: string;
  stored: StoredKeyword[];
  playbooks: PlaybookCard[];
  providerReady: boolean;
  modelReady: boolean;
  /** Operator hints for the two above. Null outside development: a customer cannot act on a variable name. */
  hints: { provider: string | null; model: string | null };
}

async function scoped(workspaceId: string): Promise<{ supabase: SupabaseClient; ws: ResearchWorkspace; accountId: string }> {
  const { accountId } = await requireAuth(undefined, { workspaceId });
  const supabase = await createClient();
  const ws = await loadResearchWorkspace(supabase, workspaceId);
  // RLS already scopes to the account; this turns a foreign id into an error
  // rather than a silent no-op that looks like a run.
  if (!ws) throw new Error("That site is not on this account.");
  return { supabase, ws, accountId };
}

/**
 * The spend gate for this drawer.
 *
 * Every tab here buys something: Generate and the Playbooks are DataForSEO
 * look-ups plus a model call for the audience seeds, Add is a look-up per
 * term, and one Chat turn is up to four model calls plus whatever research
 * they ask for. None of it was gated, so a free account whose drafts were
 * long gone could research keywords forever.
 *
 * The refusal travels as `note`, never as a throw. Next.js replaces a thrown
 * server-action message with an opaque digest in production
 * (lib/billing/failure.ts), and `note` is the field this drawer already
 * renders for "why there is nothing" - so a blocked run reads exactly like
 * every other empty run, with a sentence instead of a blank table.
 */
async function spendCheck(
  supabase: SupabaseClient,
  accountId: string,
  workspaceId: string,
): Promise<SpendDecision> {
  return canSpend(supabase, accountId, { workspaceId, action: "keyword-research" });
}

function blockedResult(kind: ResearchKind, message: string): ResearchResult {
  return { runId: null, kind, candidates: [], funnel: emptyFunnel(), trace: [], note: message };
}

/**
 * One research run: the spend gate, then the month's number on the plan
 * (lib/billing/plan-uses.ts), then the work. A run that ended without buying
 * anything (no term typed, nothing to judge against, a provider that is not
 * set up) has no `runId` and is handed back, and so is one that threw.
 */
async function countedRun(
  supabase: SupabaseClient,
  accountId: string,
  workspaceId: string,
  kind: ResearchKind,
  research: () => Promise<ResearchResult>,
): Promise<ResearchResult> {
  const gate = await spendCheck(supabase, accountId, workspaceId);
  if (!gate.allowed) return blockedResult(kind, gate.message);
  const use = await takePlanUse("research", gate.quota, { accountId, workspaceId });
  if (!use.ok) return blockedResult(kind, use.error);
  try {
    const result = await research();
    if (!result.runId) await use.giveBack();
    return result;
  } catch (err) {
    await use.giveBack();
    throw err;
  }
}

async function readCapacity(supabase: SupabaseClient, workspaceId: string): Promise<PlanCapacity> {
  const { count } = await supabase
    .from("calendar_entries")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .in("status", ["queue", "scheduled"]);
  return planCapacity(count ?? 0, PLAN_MAX_ENTRIES);
}

async function readStored(supabase: SupabaseClient, workspaceId: string): Promise<StoredKeyword[]> {
  const { data } = await supabase
    .from("keywords")
    .select("id, term, volume, difficulty, intent, created_at")
    .eq("workspace_id", workspaceId)
    .eq("status", "stored")
    .order("created_at", { ascending: false });
  return ((data ?? []) as StoredKeyword[]).map((k) => ({
    ...k,
    // A 0 volume on a stored row is the pre-054 default, not a measurement.
    volume: typeof k.volume === "number" && k.volume > 0 ? k.volume : null,
  }));
}

export async function loadResearchContext(workspaceId: string): Promise<ResearchContext> {
  const { supabase, ws } = await scoped(workspaceId);
  const [{ data: wsRow }, capacity, instructions, stored] = await Promise.all([
    supabase.from("workspaces").select("auto_generate_weekly_limit").eq("id", workspaceId).maybeSingle(),
    readCapacity(supabase, workspaceId),
    readKeywordInstructions(supabase, workspaceId),
    readStored(supabase, workspaceId),
  ]);
  const seedCtx = { brand: competitorName(ws.domain), profile: ws.profile };
  return {
    workspace: { id: ws.id, name: ws.name, domain: ws.domain },
    profile: ws.profile,
    capacity,
    weeklyLimit: (wsRow?.auto_generate_weekly_limit as number | null) ?? 1,
    instructions,
    stored,
    playbooks: PLAYBOOKS.map((p) => {
      const examples = playbookExamples(p.id, seedCtx);
      return { id: p.id, title: p.title, description: p.description, pattern: p.pattern, examples, available: examples.length > 0, needs: p.needs };
    }),
    providerReady: hasDataForSEOCredentials(),
    modelReady: hasModelCredentials(),
    hints: { provider: providerHint(), model: modelHint() },
  };
}

export async function runGenerate(workspaceId: string, input: GenerateInput): Promise<ResearchResult> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  return countedRun(supabase, accountId, workspaceId, "generate", async () =>
    researchGenerate(supabase, ws, input, { instructions: await readKeywordInstructions(supabase, workspaceId) }));
}

export async function runPlaybook(workspaceId: string, playbook: PlaybookId): Promise<ResearchResult> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  return countedRun(supabase, accountId, workspaceId, "playbook", async () =>
    researchPlaybook(supabase, ws, playbook, { instructions: await readKeywordInstructions(supabase, workspaceId) }));
}

export async function runFind(workspaceId: string, term: string): Promise<ResearchResult> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  return countedRun(supabase, accountId, workspaceId, "manual", () => researchFind(supabase, ws, term));
}

export async function runImport(workspaceId: string, text: string): Promise<ResearchResult> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  // Import prices every term it is handed (one keyword_overview batch), so it
  // is a paid look-up like the rest, not a plain paste.
  return countedRun(supabase, accountId, workspaceId, "import", () => researchImport(supabase, ws, parseTermList(text)));
}

/**
 * Make sure a keyword row exists for each candidate and return their ids.
 *
 * New terms are inserted as `stored`; an existing row keeps its status. Terms
 * are matched the way the funnel matched them, so a candidate flagged as
 * already tracked resolves to that row rather than a near-duplicate.
 *
 * `kind` is where the candidates were researched; it becomes `source_type`
 * for any row the candidate itself does not attribute more finely.
 */
async function ensureKeywordRows(
  supabase: SupabaseClient,
  workspaceId: string,
  candidates: ResearchCandidate[],
  kind: ResearchKind,
  language: string,
): Promise<Map<string, { id: string; status: string }>> {
  const keyOf = (term: string) => intentKey(term, language);
  const { data: existing } = await supabase.from("keywords").select("id, term, status").eq("workspace_id", workspaceId);
  const byTarget = new Map<string, { id: string; status: string }>();
  for (const k of (existing ?? []) as Array<{ id: string; term: string; status: string }>) {
    const key = keyOf(k.term);
    if (key && !byTarget.has(key)) byTarget.set(key, { id: k.id, status: k.status });
  }

  const fresh = new Map<string, ResearchCandidate>();
  for (const c of candidates) {
    const key = keyOf(c.term);
    if (!key || byTarget.has(key) || fresh.has(key)) continue;
    fresh.set(key, c);
  }

  if (fresh.size) {
    const rows = [...fresh.values()].map((c) => ({
      workspace_id: workspaceId,
      term: c.term.trim(),
      // Unknown stays null in the row too. The keywords page renders null
      // as a dash; writing 0 would turn "we do not know" into "nobody searches this".
      volume: c.volume,
      difficulty: c.difficulty,
      intent: c.intent,
      status: "stored",
      ...keywordProvenance(c, kind),
    }));
    const { data: inserted, error } = await supabase
      .from("keywords")
      .upsert(rows, { onConflict: "workspace_id,term", ignoreDuplicates: true })
      .select("id, term, status");
    if (error) throw new Error(error.message);
    for (const k of (inserted ?? []) as Array<{ id: string; term: string; status: string }>) {
      byTarget.set(keyOf(k.term), { id: k.id, status: k.status });
    }
    // A row that already existed under a differently-cased term is skipped by
    // ignoreDuplicates and not returned; read it back so nothing is lost.
    const missing = [...fresh.keys()].filter((k) => !byTarget.has(k));
    if (missing.length) {
      const { data: again } = await supabase.from("keywords").select("id, term, status").eq("workspace_id", workspaceId);
      for (const k of (again ?? []) as Array<{ id: string; term: string; status: string }>) {
        const key = keyOf(k.term);
        if (key && !byTarget.has(key)) byTarget.set(key, { id: k.id, status: k.status });
      }
    }
  }

  const out = new Map<string, { id: string; status: string }>();
  for (const c of candidates) {
    const hit = byTarget.get(keyOf(c.term));
    if (hit) out.set(c.term, hit);
  }
  return out;
}

export interface ScheduleReport {
  scheduled: number;
  refused: number;
  capacity: PlanCapacity;
  /** Terms that were already on the calendar and were left alone. */
  alreadyPlanned: number;
  scheduledTerms?: string[];
  refusedReasons?: string[];
}

/**
 * A keyword that just landed on the calendar gets the same shape and
 * questions a wizard-planned one gets. Best-effort, like the wizard: the
 * calendar row is already written, and a model hiccup must not undo it.
 */
async function decorateScheduled(supabase: SupabaseClient, workspaceId: string, keywordIds: string[]): Promise<void> {
  if (!keywordIds.length) return;
  try {
    await decoratePlannedKeywords(supabase, workspaceId, keywordIds);
  } catch (err) {
    console.warn("[research] could not decorate scheduled keywords:", err instanceof Error ? err.message : err);
  }
}

/** Put the chosen candidates on the calendar. The one place the drawer writes a plan. */
export async function scheduleCandidates(
  workspaceId: string,
  candidates: ResearchCandidate[],
  runId: string | null,
  kind: ResearchKind = "manual",
): Promise<ScheduleReport> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  const gate = await spendCheck(supabase, accountId, workspaceId);
  if (!gate.allowed) throw new Error(gate.message);
  if (!candidates.length) {
    return { scheduled: 0, refused: 0, alreadyPlanned: 0, capacity: await readCapacity(supabase, workspaceId) };
  }
  const rows = await ensureKeywordRows(supabase, workspaceId, candidates, kind, ws.languageCode);
  const ids = [...new Set([...rows.values()].map((r) => r.id))];
  const outcome = await scheduleKeywords(supabase, workspaceId, ids);
  const alreadyPlanned = ids.length - outcome.scheduled.length - outcome.refused.length;
  await decorateScheduled(supabase, workspaceId, outcome.scheduled.map((p) => p.keywordId));

  if (runId && outcome.scheduled.length) {
    await supabase
      .from("keyword_research_runs")
      .update({ scheduled: outcome.scheduled.length })
      .eq("workspace_id", workspaceId)
      .eq("id", runId);
  }
  revalidatePath("/keywords");
  revalidatePath("/content");
  return { scheduled: outcome.scheduled.length, refused: outcome.refused.length, alreadyPlanned: Math.max(0, alreadyPlanned), capacity: outcome.capacity, scheduledTerms: outcome.scheduled.map((p) => p.term), refusedReasons: Object.values(outcome.reasons ?? {}) };
}

/** Keep the chosen candidates without scheduling them. */
export async function storeCandidates(
  workspaceId: string,
  candidates: ResearchCandidate[],
  kind: ResearchKind = "manual",
): Promise<{ stored: number; alreadyTracked: number }> {
  const { supabase, ws } = await scoped(workspaceId);
  if (!candidates.length) return { stored: 0, alreadyTracked: 0 };
  const rows = await ensureKeywordRows(supabase, workspaceId, candidates, kind, ws.languageCode);
  // A row nobody has looked at yet ('new') becomes stored; anything further
  // along - planned, drafting, shipped - is left exactly where it is.
  const promote = [...rows.values()].filter((r) => r.status === "new").map((r) => r.id);
  if (promote.length) {
    await supabase.from("keywords").update({ status: "stored" }).eq("workspace_id", workspaceId).in("id", promote);
  }
  const stored = [...rows.values()].filter((r) => r.status === "stored" || r.status === "new").length;
  revalidatePath("/keywords");
  return { stored, alreadyTracked: rows.size - stored };
}

/** Schedule keywords already on the Stored shelf. */
export async function scheduleStored(workspaceId: string, keywordIds: string[]): Promise<ScheduleReport> {
  const { supabase, accountId } = await scoped(workspaceId);
  const gate = await spendCheck(supabase, accountId, workspaceId);
  if (!gate.allowed) throw new Error(gate.message);
  const outcome = await scheduleKeywords(supabase, workspaceId, keywordIds);
  await decorateScheduled(supabase, workspaceId, outcome.scheduled.map((p) => p.keywordId));
  revalidatePath("/keywords");
  revalidatePath("/content");
  return {
    scheduled: outcome.scheduled.length,
    refused: outcome.refused.length,
    alreadyPlanned: Math.max(0, keywordIds.length - outcome.scheduled.length - outcome.refused.length),
    capacity: outcome.capacity,
    scheduledTerms: outcome.scheduled.map((p) => p.term),
    refusedReasons: Object.values(outcome.reasons ?? {}),
  };
}

export async function saveKeywordInstructions(workspaceId: string, text: string): Promise<void> {
  const { supabase } = await scoped(workspaceId);
  const clean = text.trim().slice(0, KEYWORD_INSTRUCTIONS_MAX);
  const { error } = await supabase.from("workspace_output_settings").upsert(
    { workspace_id: workspaceId, global_keyword_prompt: clean || null, updated_at: new Date().toISOString() },
    { onConflict: "workspace_id" },
  );
  if (error) throw new Error(error.message);
}

/** One chat turn. Research runs; scheduling is proposed, never done. */
export async function chatResearch(
  workspaceId: string,
  history: ChatTurn[],
  known: ResearchCandidate[],
): Promise<ChatReply> {
  const { supabase, ws, accountId } = await scoped(workspaceId);
  const gate = await spendCheck(supabase, accountId, workspaceId);
  // Same shape as the model-unavailable branch below: the refusal is the
  // assistant's turn, so the person reads it in the thread they are already
  // looking at rather than watching a button do nothing.
  if (!gate.allowed) return { text: gate.message, proposals: [], trace: [] };
  if (!hasModelCredentials()) {
    return { text: modelUnavailableNote("Chat", "The Generate and Add tabs still work without it."), proposals: [], trace: [] };
  }
  const [capacity, instructions, { data: plannedRows }] = await Promise.all([
    readCapacity(supabase, workspaceId),
    readKeywordInstructions(supabase, workspaceId),
    supabase
      .from("calendar_entries")
      .select("keyword, scheduled_date, keywords:keyword_id(volume, difficulty)")
      .eq("workspace_id", workspaceId)
      .in("status", ["queue", "scheduled"])
      .order("scheduled_date", { ascending: true })
      .limit(60),
  ]);
  type Row = { keyword: string | null; scheduled_date: string; keywords: { volume: number | null; difficulty: number | null } | null };
  const planned = ((plannedRows ?? []) as unknown as Row[])
    .filter((r) => r.keyword)
    .map((r) => ({
      term: r.keyword as string,
      volume: r.keywords?.volume && r.keywords.volume > 0 ? r.keywords.volume : null,
      difficulty: r.keywords?.difficulty ?? null,
      date: r.scheduled_date,
    }));

  const trimmed = history.slice(-12).map((t) => ({ role: t.role, text: t.text.slice(0, 4000) }));
  return runResearchChat({ ws, capacity, planned, instructions }, trimmed, known.slice(-200), {
    // Talking is not counted; each research the chat starts is one run, like
    // the tabs'. A refusal comes back as that research's note.
    generate: (source, count) =>
      countedRun(supabase, accountId, workspaceId, "generate", () =>
        researchGenerate(supabase, ws, { source, count, competitors: ws.profile.competitors, audiences: ws.profile.audiences }, { instructions })),
    find: (term) => countedRun(supabase, accountId, workspaceId, "manual", () => researchFind(supabase, ws, term)),
    import: (terms) => countedRun(supabase, accountId, workspaceId, "import", () => researchImport(supabase, ws, terms)),
  });
}
