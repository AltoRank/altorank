import { beforeEach, describe, expect, it, vi } from "vitest";
import { askMoreTime, awaitPick, chooseTopic, choiceWait, longChoiceWait, readPick, settlePick, swapFirstTopic, topicChoiceOn, TOPIC_CHOICE_LONG_MS, TOPIC_CHOICE_MS } from "../topic-choice";
import { initialOnboardingState, reduceOnboarding, stateFromRun, topicChoices, type OnboardingRunRow } from "../events";
import { withoutChecking } from "../run-store";
import { isClientStep } from "../step-names";

// The owner's pick of the first article: one pick a run whoever is first, a
// bounded wait, and nothing left on the row once planning settles.

const WS = "00000000-0000-4000-8000-0000000000a1";
const RUN = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SCOPE = { runId: RUN, workspaceId: WS, accountId: null };
const choice = (term: string) => ({ term, angle: `A guide to ${term}`, why: "Its readers ask this.", volume: null, difficulty: null });
const CHOICES = ["acme one", "acme two", "acme three"].map(choice);

type Event = { id: string; context: Record<string, unknown> };
function fakeDb(over: { run?: Record<string, unknown> | null; readFails?: boolean; writeFails?: boolean } = {}) {
  const events: Event[] = [];
  const updates: Array<{ table: string; patch: Record<string, unknown>; where: Record<string, unknown> }> = [];
  let entries = 1;
  const db = {
    from: (table: string) => {
      if (table === "system_events") {
        return {
          select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => (over.readFails ? { data: null, error: { message: "down" } } : { data: events.find((e) => e.id === id) ?? null, error: null }) }) }),
          upsert: (row: Event) => ({
            select: async () => {
              if (over.writeFails) return { data: null, error: { message: "down" } };
              if (events.some((e) => e.id === row.id)) return { data: [], error: null };
              events.push(row);
              return { data: [{ id: row.id }], error: null };
            },
          }),
        };
      }
      if (table === "onboarding_runs") {
        const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: over.run ?? null, error: null }) };
        return q;
      }
      return {
        update: (patch: Record<string, unknown>) => {
          const where: Record<string, unknown> = {};
          const q = {
            eq: (c: string, v: unknown) => { where[c] = v; return q; },
            is: (c: string, v: unknown) => { where[c] = v; return q; },
            select: async () => { updates.push({ table, patch, where }); return { data: entries ? [{ id: "c1" }] : [], error: null }; },
            then: (res: (v: unknown) => void) => { updates.push({ table, patch, where }); res({ error: null }); },
          };
          return q;
        },
      };
    },
  };
  return { db: db as never, events, updates, noEntry: () => { entries = 0; } };
}
/** A clock the wait's own sleeping moves. */
const clock = (onSleep: (at: number) => Promise<void> | void = () => undefined) => {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; await onSleep(t); } };
};
const run = (over: Record<string, unknown> = {}) => ({ id: RUN, account_id: null, status: "running", phases: [{ phase: "planning", status: "active", choices: CHOICES, choiceWindow: { seconds: 45, longSeconds: 120 } }], ...over });

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => undefined));

describe("the wait", () => {
  it("asks only when there is time for an answer", () => {
    expect(choiceWait(60_000)).toBe(TOPIC_CHOICE_MS);
    expect(choiceWait(210_000)).toBe(30_000);
    expect(choiceWait(225_000)).toBe(0);
    expect(topicChoiceOn({})).toBe(true);
    expect(topicChoiceOn({ FIRST_TOPIC_CHOICE: "0" })).toBe(false);
  });

  it("ends as soon as the owner picks", async () => {
    const { db } = fakeDb({ run: run() });
    const c = clock(async (at) => { if (at === 3_000) await chooseTopic(db, { workspaceId: WS, term: "acme two", userId: "u1" }); });
    expect(await awaitPick(db, SCOPE, 3, TOPIC_CHOICE_MS, c)).toEqual({ index: 1, picked: true });
    expect(c.now()).toBe(3_000);
  });

  it("starts on the run's own pick when nobody answers, and says so once", async () => {
    const { db, events } = fakeDb();
    const c = clock();
    expect(await awaitPick(db, SCOPE, 3, TOPIC_CHOICE_MS, c)).toEqual({ index: 0, picked: false });
    expect(c.now()).toBe(TOPIC_CHOICE_MS);
    expect(events.map((e) => e.context)).toEqual([expect.objectContaining({ step: "topic_chosen", pick: "auto", runId: RUN })]);
  });

  it("takes a click that lands as the clock runs out, never both", async () => {
    const { db, events } = fakeDb();
    await settlePick(db, SCOPE, "3", "u1");
    expect(await settlePick(db, SCOPE, "auto")).toBe("3");
    expect(await awaitPick(db, SCOPE, 3, 0, clock())).toEqual({ index: 2, picked: true });
    expect(events).toHaveLength(1);
  });

  it("still writes an article when the picks cannot be read or written, or name no topic offered", async () => {
    expect(await awaitPick(fakeDb({ readFails: true, writeFails: true }).db, SCOPE, 3, 10_000, clock())).toEqual({ index: 0, picked: false });
    const { db } = fakeDb();
    await settlePick(db, SCOPE, "3");
    expect(await awaitPick(db, SCOPE, 2, 10_000, clock())).toEqual({ index: 0, picked: false });
  });
});

describe("more time", () => {
  it("moves the end of the wait, once, for the run it was asked of", async () => {
    const { db, events } = fakeDb({ run: run() });
    const c = clock(async (at) => {
      if (at === 40_500) expect(await askMoreTime(db, { workspaceId: WS, userId: "u1" })).toEqual({ ok: true });
      if (at === 90_000) await chooseTopic(db, { workspaceId: WS, term: "acme two", userId: "u1" });
    });
    expect(await awaitPick(db, SCOPE, 3, TOPIC_CHOICE_MS, c, TOPIC_CHOICE_LONG_MS)).toEqual({ index: 1, picked: true });
    expect(c.now()).toBe(90_000);
    expect(events.map((e) => e.context.step)).toEqual(["topic_more_time", "topic_chosen"]);
  });

  it("still ends: at the long limit when asked, at the short one when not", async () => {
    const asked = fakeDb({ run: run() });
    await askMoreTime(asked.db, { workspaceId: WS, userId: "u1" });
    const long = clock();
    expect(await awaitPick(asked.db, SCOPE, 3, TOPIC_CHOICE_MS, long, TOPIC_CHOICE_LONG_MS)).toEqual({ index: 0, picked: false });
    expect(long.now()).toBe(TOPIC_CHOICE_LONG_MS);
    const short = clock();
    await awaitPick(fakeDb().db, SCOPE, 3, TOPIC_CHOICE_MS, short, TOPIC_CHOICE_LONG_MS);
    expect(short.now()).toBe(TOPIC_CHOICE_MS);
  });

  it("never outlives the worker", () => {
    expect(longChoiceWait(60_000)).toBe(TOPIC_CHOICE_LONG_MS);
    expect(longChoiceWait(150_000)).toBe(90_000);
    expect(longChoiceWait(210_000)).toBe(30_000);
  });

  it("is refused when it could not be given: picked already, moved on, too close to the end, not kept", async () => {
    const ask = (d: ReturnType<typeof fakeDb>) => askMoreTime(d.db, { workspaceId: WS, userId: "u1" });
    const picked = fakeDb({ run: run() });
    await settlePick(picked.db, SCOPE, "auto");
    expect(await ask(picked)).toMatchObject({ ok: false });
    expect(await ask(fakeDb({ run: run({ status: "partial" }) }))).toMatchObject({ ok: false });
    expect(await ask(fakeDb({ run: null }))).toMatchObject({ ok: false });
    const late = run({ phases: [{ phase: "planning", status: "active", choices: CHOICES, choiceWindow: { seconds: 40, longSeconds: 40 } }] });
    const none = fakeDb({ run: late });
    expect(await ask(none)).toMatchObject({ ok: false, message: expect.stringContaining("pick one now") });
    expect(none.events).toHaveLength(0);
    // Asked again, after a reload: nothing is added, and it says so.
    const twice = fakeDb({ run: run() });
    await ask(twice);
    expect(await ask(twice)).toMatchObject({ ok: false, message: expect.stringContaining("already have the extra time") });
    expect(await ask(fakeDb({ run: run(), writeFails: true }))).toMatchObject({ ok: false });
  });
});

describe("the owner's click", () => {
  it("is kept with who made it, and the first one stands", async () => {
    const { db, events } = fakeDb({ run: run() });
    expect(await chooseTopic(db, { workspaceId: WS, term: "acme three", userId: "u1" })).toEqual({ ok: true, term: "acme three" });
    expect(events[0].context).toMatchObject({ pick: "3", userId: "u1" });
    expect(await chooseTopic(db, { workspaceId: WS, term: "acme three", userId: "u1" })).toMatchObject({ ok: true });
    expect(await chooseTopic(db, { workspaceId: WS, term: "acme one", userId: "u1" })).toMatchObject({ ok: false });
    expect(await readPick(db, SCOPE)).toBe("3");
  });

  it("is refused for a topic not offered, a run that moved on, and no run", async () => {
    const refused = async (r: Record<string, unknown> | null, term = "acme one") => {
      const { db, events } = fakeDb({ run: r });
      expect(await chooseTopic(db, { workspaceId: WS, term, userId: "u1" })).toMatchObject({ ok: false });
      expect(events).toHaveLength(0);
    };
    await refused(run(), "another search");
    await refused(run({ status: "partial" }));
    await refused(run({ phases: [{ phase: "planning", status: "done", choices: CHOICES }] }));
    await refused(null);
  });

  it("does not say it worked when it was not kept", async () => {
    const { db } = fakeDb({ run: run(), writeFails: true });
    expect(await chooseTopic(db, { workspaceId: WS, term: "acme one", userId: "u1" })).toEqual({ ok: false, message: "That did not go through. Try again." });
  });

  it("cannot be recorded by the browser on its own", () => {
    expect(isClientStep("topic_chosen")).toBe(false);
    expect(isClientStep("topic_more_time")).toBe(false);
  });
});

describe("the calendar", () => {
  it("puts the pick in the first article's place and frees the topic it replaces", async () => {
    const { db, updates } = fakeDb();
    expect(await swapFirstTopic(db, WS, { keywordId: "k1" }, { keywordId: "k2", term: "acme two" })).toBe(true);
    expect(updates[0]).toMatchObject({ table: "calendar_entries", patch: { keyword_id: "k2", keyword: "acme two" }, where: { workspace_id: WS, keyword_id: "k1", status: "queue", article_id: null } });
    expect(updates.slice(1).map((u) => [u.where.id, u.patch.status])).toEqual([["k2", "planned"], ["k1", "new"]]);
  });

  it("changes no topic when the entry is gone", async () => {
    const { db, updates, noEntry } = fakeDb();
    noEntry();
    expect(await swapFirstTopic(db, WS, { keywordId: "k1" }, { keywordId: "k2", term: "acme two" })).toBe(false);
    expect(updates).toHaveLength(1);
  });
});

describe("the choices on the row", () => {
  it("are whole, three at most, and never a choice of one", () => {
    expect(topicChoices([...CHOICES, choice("acme four")])).toHaveLength(3);
    expect(topicChoices([CHOICES[0], { term: "acme two" }])).toBeNull();
    expect(topicChoices([CHOICES[0], { ...CHOICES[1], volume: "90", difficulty: 12 }])?.[1]).toMatchObject({ volume: null, difficulty: 12 });
    expect(topicChoices("no")).toBeNull();
  });

  it("are there while planning waits, and gone once it settles or the run is closed", () => {
    const waiting = reduceOnboarding(initialOnboardingState(), { phase: "planning", status: "active", choices: CHOICES });
    const planning = (steps: Array<{ phase: string }>) => steps.find((s) => s.phase === "planning");
    expect(planning(waiting.steps)).toMatchObject({ choices: CHOICES });
    expect(planning(reduceOnboarding(waiting, { phase: "planning", status: "done", planned: [] }).steps)).not.toHaveProperty("choices");
    const row = { id: RUN, workspace_id: WS, status: "running", planned: [], keywords_found: 1, article_id: null, error: null, started_at: "2026-12-21T00:00:00Z", updated_at: "2026-12-21T00:00:00Z", finished_at: null, phases: waiting.steps } as unknown as OnboardingRunRow;
    expect(planning(stateFromRun(row, null).steps)).toMatchObject({ choices: CHOICES });
    expect(planning(stateFromRun({ ...row, status: "error" }, null).steps)).not.toHaveProperty("choices");
    expect(JSON.stringify(withoutChecking(row.phases))).not.toContain("acme two");
  });
});
