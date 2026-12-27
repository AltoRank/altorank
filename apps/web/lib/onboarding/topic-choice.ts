// ---------------------------------------------------------------------------
// The first article's topic, picked by the person it is for
// ---------------------------------------------------------------------------
//
// The planner chose one topic and wrote it. The owner watched, was never
// asked, and got an article on a search somebody else thought was theirs.
// Now the best few topics that passed the bar are shown with their search
// numbers, and the owner says which one is written.
//
// Nobody has to be there. The run waits TOPIC_CHOICE_MS and then starts on
// its own pick, so a closed tab still ends in an article. The run's own pick
// is on the calendar from the start: a worker cut off while it waits leaves
// the plan it always left.
//
// One pick a run, whoever is first. The person's click and the clock running
// out both write the same `topic_chosen` step for the run, whose id is the
// row's primary key (./step-events.ts), so the one that lands decides and the
// other reads it. That is also the funnel's count of who picked at all. No
// column, no migration.
//
// Somebody who needs longer can say so once (`topic_more_time`, the same kind
// of row): the run then waits to TOPIC_CHOICE_LONG_MS, or as far as its
// invocation allows. A limit nobody can extend shuts out whoever reads slowly.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChoiceWindow, TopicChoice } from "./events";
import { recordOnboardingStep, stepEventId } from "./step-events";
import { stepKey, TOPIC_PICKS, type TopicPick } from "./step-props";

/** How many topics are offered: enough to be a choice, few enough to read. */
export const TOPIC_CHOICES = 3;
/** How long the run waits for a pick before it starts on its own. */
export const TOPIC_CHOICE_MS = 45_000;
/** How long it waits, from the same start, once the owner has asked for more time. */
export const TOPIC_CHOICE_LONG_MS = 120_000;
/** Less than this is not a choice anybody can make: the run does not ask. */
export const TOPIC_CHOICE_MIN_MS = 20_000;
/** How often the waiting run looks for a pick. */
export const TOPIC_CHOICE_LOOK_MS = 1_500;
/** The worker's invocation (app/api/onboard/run `maxDuration`), and what it keeps for sending the draft. */
const WORKER_MS = 300_000;
const WORKER_KEEP_MS = 60_000;

/** The kill switch: FIRST_TOPIC_CHOICE=0 goes back to the run choosing by itself. */
export function topicChoiceOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.FIRST_TOPIC_CHOICE !== "0";
}

/** How long a run that has worked for `elapsedMs` may wait; 0 when there is no room to ask. */
export function choiceWait(elapsedMs: number): number {
  const wait = Math.min(TOPIC_CHOICE_MS, WORKER_MS - WORKER_KEEP_MS - elapsedMs);
  return wait >= TOPIC_CHOICE_MIN_MS ? wait : 0;
}

/** How long the same run may wait once more time was asked for: never less than `choiceWait`. */
export function longChoiceWait(elapsedMs: number): number {
  return Math.max(choiceWait(elapsedMs), Math.min(TOPIC_CHOICE_LONG_MS, WORKER_MS - WORKER_KEEP_MS - elapsedMs));
}

export interface PickScope {
  runId: string;
  workspaceId: string;
  accountId: string | null;
}

/** The run's pick as stored: which of the offered topics, or `auto`. Null when there is none, or it could not be read. */
export async function readPick(db: SupabaseClient, scope: Pick<PickScope, "runId" | "workspaceId">): Promise<TopicPick | null> {
  const { data, error } = await db
    .from("system_events")
    .select("context")
    .eq("id", stepEventId(scope.workspaceId, "topic_chosen", stepKey("topic_chosen", { runId: scope.runId })))
    .maybeSingle();
  if (error) return null;
  const pick = (data as { context?: { pick?: unknown } } | null)?.context?.pick;
  return TOPIC_PICKS.includes(pick as TopicPick) ? (pick as TopicPick) : null;
}

/** Say which topic this run writes, unless it has been said. Answers the pick that stands. */
export async function settlePick(db: SupabaseClient, scope: PickScope, pick: TopicPick, userId: string | null = null): Promise<TopicPick | null> {
  const wrote = await recordOnboardingStep(db, { ...scope, userId, step: "topic_chosen", props: { pick } });
  return wrote ? pick : readPick(db, scope);
}

/** Whether the owner asked this run for more time. Unread counts as no: the run goes on. */
async function moreTimeAsked(db: SupabaseClient, scope: Pick<PickScope, "runId" | "workspaceId">): Promise<boolean> {
  const { data, error } = await db
    .from("system_events")
    .select("id")
    .eq("id", stepEventId(scope.workspaceId, "topic_more_time", stepKey("topic_more_time", { runId: scope.runId })))
    .maybeSingle();
  return !error && Boolean(data);
}

export interface WaitDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Wait for the owner, up to `waitMs`, or `longMs` once they ask for more
 * time: looked up when the short wait runs out, not before. The index of the topic to write: theirs,
 * or 0, the run's own, when nobody picked or the pick could not be read.
 */
export async function awaitPick(db: SupabaseClient, scope: PickScope, count: number, waitMs: number, deps: WaitDeps = {}, longMs = waitMs): Promise<{ index: number; picked: boolean }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const began = now();
  let until = began + waitMs;
  let asked = longMs <= waitMs;
  let pick = await readPick(db, scope);
  while (!pick) {
    if (now() >= until) {
      if (asked || !(await moreTimeAsked(db, scope))) break;
      asked = true;
      until = began + longMs;
      continue;
    }
    await sleep(Math.min(TOPIC_CHOICE_LOOK_MS, Math.max(0, until - now())));
    pick = await readPick(db, scope);
  }
  // The clock ran out: said as `auto`, unless a click lands first.
  pick ??= await settlePick(db, scope, "auto");
  const index = pick && pick !== "auto" ? Number(pick) - 1 : -1;
  return index >= 0 && index < count ? { index, picked: true } : { index: 0, picked: false };
}

/**
 * Put the picked topic in the first article's place on the calendar. The
 * topic it replaces goes back among the ones held for the trial. False when
 * the entry was no longer there to change: the run then writes what it planned.
 */
export async function swapFirstTopic(
  db: SupabaseClient,
  workspaceId: string,
  from: { keywordId: string },
  to: { keywordId: string; term: string },
): Promise<boolean> {
  if (from.keywordId === to.keywordId) return true;
  const { data, error } = await db
    .from("calendar_entries")
    .update({ keyword_id: to.keywordId, keyword: to.term })
    .eq("workspace_id", workspaceId)
    .eq("keyword_id", from.keywordId)
    .eq("status", "queue")
    .is("article_id", null)
    .select("id");
  if (error || !(data ?? []).length) return false;
  await db.from("keywords").update({ status: "planned" }).eq("workspace_id", workspaceId).eq("id", to.keywordId);
  await db.from("keywords").update({ status: "new" }).eq("workspace_id", workspaceId).eq("id", from.keywordId).eq("status", "planned");
  return true;
}

export type ChooseAnswer = { ok: true; term: string } | { ok: false; message: string };

const TOO_LATE = "Your first article has already started, so its topic is settled. The other topics stay ready.";

type AskedRun = { id: string; account_id: string | null; status: string; phases: Array<{ phase: string; status: string; choices?: TopicChoice[]; choiceWindow?: ChoiceWindow }> | null };

/** The site's latest run and the topics it is waiting on, none when it is not waiting. */
async function waitingRun(db: SupabaseClient, workspaceId: string): Promise<{ run: AskedRun | null; choices: TopicChoice[]; window: ChoiceWindow | null } | null> {
  const { data, error } = await db
    .from("onboarding_runs")
    .select("id, account_id, status, phases")
    .eq("workspace_id", workspaceId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return null;
  const run = data as AskedRun | null;
  const planning = run?.phases?.find((p) => p.phase === "planning");
  const open = run?.status === "running" && planning?.status === "active";
  return { run, choices: open ? planning.choices ?? [] : [], window: open ? planning.choiceWindow ?? null : null };
}

const FAILED = "That did not go through. Try again.";

/** The owner's click. Service client: the action (app/actions/topic-choice.ts) has checked who is asking. */
export async function chooseTopic(db: SupabaseClient, input: { workspaceId: string; term: string; userId: string }): Promise<ChooseAnswer> {
  const waiting = await waitingRun(db, input.workspaceId);
  if (!waiting) return { ok: false, message: FAILED };
  const { run, choices } = waiting;
  const index = choices.findIndex((c) => c.term === input.term);
  if (!run || index < 0) return { ok: false, message: TOO_LATE };
  const mine = String(index + 1) as TopicPick;
  const stands = await settlePick(db, { runId: run.id, workspaceId: input.workspaceId, accountId: run.account_id }, mine, input.userId);
  if (stands === mine) return { ok: true, term: input.term };
  return { ok: false, message: stands ? TOO_LATE : FAILED };
}

export type MoreTimeAnswer = { ok: true } | { ok: false; message: string };

/** Whether asking would add enough to be worth asking for. A run that planned late has no more to give. */
export function canExtend(window: ChoiceWindow | null | undefined): boolean {
  return Boolean(window) && (window!.longSeconds - window!.seconds) * 1000 >= TOPIC_CHOICE_MIN_MS;
}

/** "I need more time": once per run, and only while it is still waiting and has time to give. */
export async function askMoreTime(db: SupabaseClient, input: { workspaceId: string; userId: string }): Promise<MoreTimeAnswer> {
  const waiting = await waitingRun(db, input.workspaceId);
  if (!waiting) return { ok: false, message: FAILED };
  const { run, choices, window } = waiting;
  if (!run || choices.length === 0) return { ok: false, message: TOO_LATE };
  const scope = { runId: run.id, workspaceId: input.workspaceId, accountId: run.account_id };
  if (await readPick(db, scope)) return { ok: false, message: TOO_LATE };
  // The invocation is what cannot be extended: past its share, asking would
  // promise time the run does not have.
  if (!canExtend(window)) return { ok: false, message: "We have to start soon, so please pick one now." };
  const wrote = await recordOnboardingStep(db, { ...scope, userId: input.userId, step: "topic_more_time" });
  if (!wrote) {
    return { ok: false, message: (await moreTimeAsked(db, scope)) ? "You already have the extra time. Please pick one soon." : FAILED };
  }
  // The run may have settled on its own pick while this was being kept.
  return (await readPick(db, scope)) ? { ok: false, message: TOO_LATE } : { ok: true };
}
