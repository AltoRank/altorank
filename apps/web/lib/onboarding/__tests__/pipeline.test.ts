import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";

const scrape = vi.fn();
const voice = vi.fn();
const analyse = vi.fn();
const generate = vi.fn();
const quota = vi.fn();
const creds = vi.fn();

// Reachability has its own tests; pipeline fixtures must not depend on public DNS.
vi.mock("@/lib/domain/reachable", () => ({
  checkDomainReachable: async () => ({ ok: true, verdict: "live", url: "https://example.com" }),
}));

vi.mock("../site-text", () => ({ readSiteText: async (...a: unknown[]) => { const text = (await scrape(...a)) as string; return { text, source: text ? "static" : "none", chars: text.length }; } }));
vi.mock("@/lib/voice/train", () => ({ trainVoiceProfile: (...a: unknown[]) => voice(...a) }));
// "Your best writing": none chosen unless a test says so.
const chosenText = vi.fn(async (_urls: string[]) => "");
vi.mock("@/lib/voice/examples", async () => {
  const real = await vi.importActual<typeof import("@/lib/voice/examples")>("@/lib/voice/examples");
  return { ...real, readExampleUrls: async () => ["https://example.com/blog/best"], readExampleArticles: (urls: string[]) => chosenText(urls) };
});
vi.mock("@/lib/audit/domain-analysis", () => ({ analyseDomain: (...a: unknown[]) => analyse(...a) }));
vi.mock("@/lib/content/generate", () => ({ generateArticle: (...a: unknown[]) => generate(...a) }));
// Only getQuota is faked. The refusal message is real: it is counted off
// FREE_DRAFTS, and a stub would have hidden the drift this fixes.
vi.mock("@/lib/billing/quota", async () => {
  const real = await vi.importActual<typeof import("@/lib/billing/quota")>("@/lib/billing/quota");
  return { ...real, getQuota: (...a: unknown[]) => quota(...a) };
});
vi.mock("@/lib/seo/client", () => ({
  hasDataForSEOCredentials: () => creds(),
}));
const recordSpendByDefault = vi.fn();
vi.mock("@/lib/billing/default-spend", () => ({ recordSpendByDefault: (e: unknown) => recordSpendByDefault(e), spendClient: () => null }));
// The first look's planner (../first-look-plan.ts) has its own tests; here
// only what the run does with what it returns.
type Entry = { keywordId: string; term: string; date: string };
const SUMMARY = { suggested: 20, rejected: {}, resultsRead: 4, resultsFailed: 0, noEvidence: 0, planned: 0, ready: 0, modelCalls: 1 };
const planned = (entries: Entry[], outcome?: string, summary: Record<string, unknown> = {}) => ({
  plan: entries,
  outcome: outcome ?? (entries.length ? "planned" : "none"),
  summary: { ...SUMMARY, planned: entries.length, ...summary },
  selection: new Map(entries.map((e) => [e.term, { reasons: NEXT.reasons, score: NEXT.score, difficulty: NEXT.difficulty, volume: NEXT.volume }])),
});
const plan = vi.fn(async (..._a: unknown[]): Promise<unknown> => planned([]));
vi.mock("../first-look-plan", () => ({ planFirstLook: (...a: unknown[]) => plan(...a) }));
const held = vi.fn(async () => ({ count: 0, dates: [] as string[] }));
const scheduled = vi.fn(async () => 0);
// The calendar's entries still waiting for an article, for a run that planned none.
const queued = vi.fn(async (): Promise<Entry[]> => []);
vi.mock("../plan", () => ({ heldTopics: () => held(), countScheduled: () => scheduled(), readPlannedEntries: () => queued(), fulfilPlannedEntry: vi.fn(async () => undefined) }));
// Whether the planner holds this account's calendar is the planner's own
// question (lib/billing/trial-hold.ts); the pipeline only words the screen
// from it. The draft-side predicate stays real.
// true/false are "held"/"open"; "spent" is passed as itself.
const planHold = vi.fn(async (): Promise<boolean | "open" | "held" | "spent"> => false);
vi.mock("@/lib/billing/trial-hold", async () => {
  const real = await vi.importActual<typeof import("@/lib/billing/trial-hold")>("@/lib/billing/trial-hold");
  const hold = async () => {
    const v = await planHold();
    return v === true ? "held" : v === false ? "open" : v;
  };
  return { ...real, planHold: hold, planHoldApplies: async () => (await hold()) !== "open" };
});
const fanOut = vi.fn(() => ({ dispatched: 0, settled: Promise.resolve() }));
vi.mock("@/lib/content/fan-out", async () => {
  const real = await vi.importActual<typeof import("@/lib/content/fan-out")>("@/lib/content/fan-out");
  return { ...real, fanOutDrafts: (...a: unknown[]) => fanOut(...(a as [])) };
});
// The week's related keywords, bought in one task before any draft is
// dispatched. Faked here because the real one is a paid provider call; what
// this suite pins is that it is called once and its rows reach the drafts.
const relatedBatch = vi.fn(async (_terms: string[], _locale: unknown) => new Map<string, unknown[]>());
vi.mock("@/lib/seo/brief-data", () => ({
  fetchRelatedKeywordsBatch: (terms: string[], locale: unknown) => relatedBatch(terms, locale),
}));
const detect = vi.fn(async () => ({ found: 0, added: 0 }));
vi.mock("@/lib/linking/detect", () => ({ detectLinks: (...a: unknown[]) => detect(...(a as [])) }));
// Mocked, and it has to be: the real one fetches robots.txt, a sitemap and up
// to forty pages of whatever domain the fixture names. A unit test that
// reaches the network is a unit test that fails on a train.
const assess = vi.fn(async () => ({ status: "done" as const, detail: "Read 12 pages. Found 30 technical issues on 9 of them.", summary: null }));
vi.mock("../site-assessment", () => ({ assessExistingPages: (...a: unknown[]) => assess(...(a as [])) }));
// The pages phase's deadlines, shortened: a phase that never answers ends in milliseconds here.
vi.mock("../time-limits", async () => ({ ...(await vi.importActual<typeof import("../time-limits")>("../time-limits")), PAGES_PHASE_MS: 40, LINK_POOL_MS: 40 }));

// The funnel event's shape is tested on its own (funnel-event.test.ts); here
// only that every run hands it over, and with what.
const recordFunnel = vi.fn(async (_e: unknown) => undefined);
const pick = vi.fn(async (..._a: unknown[]) => ({ index: 0, picked: false }));
const swap = vi.fn(async (..._a: unknown[]) => true);
vi.mock("../topic-choice", async () => ({ ...(await vi.importActual<typeof import("../topic-choice")>("../topic-choice")), awaitPick: (...a: unknown[]) => pick(...a), swapFirstTopic: (...a: unknown[]) => swap(...a) }));
vi.mock("../funnel-event", () => ({ recordPlanFunnel: (e: unknown) => recordFunnel(e) }));

import { runOnboarding } from "../pipeline";
import { BudgetRefusedError, claimSpend, currentSpendScope, withStage } from "@/lib/billing/spend-scope";
import { FIRST_DRAFT_MIN_USD, FIRST_LOOK_BUYER_TEST_ROOM_USD, FIRST_LOOK_QUALIFY_ROOM_USD, firstLookReserves } from "@/lib/billing/run-budget";
import type { OnboardingEvent } from "../events";
import type { FirstLook } from "@/lib/keyword-research/opportunity";
import type { Recovery } from "../recovery";
import { FIRST_LOOK_QUALIFY_MS } from "../time-limits";
import { currentDeadline } from "../deadline";

const WS = { id: "ws1", domain: "example.com", account_id: "ag1", language: "en" };
const NEXT = { term: "seo agent", reasons: ["27,100 searches/mo"], score: 35.5, difficulty: 19, volume: 27100 };
const FIRST: Entry = { keywordId: "k1", term: "seo agent", date: "2026-09-07" };
const SECOND: Entry = { keywordId: "k2", term: "seo tools", date: "2026-09-08" };

/** Enough client for the "already has a draft?" count. */
const client = (existing: number) =>
  ({ from: () => ({ select: () => ({ or: () => ({ eq: async () => ({ count: existing }) }) }) }) }) as never;

async function collect(existing = 0): Promise<OnboardingEvent[]> {
  const events: OnboardingEvent[] = [];
  // The rich client: a planned first article is looked up on the calendar
  // once it is written, which the thin one cannot answer.
  await runOnboarding(richClient(existing), WS, (e) => events.push(e));
  return events;
}

/** The worker's mode: the draft is chosen here and written elsewhere. */
async function collectDispatch(c: never = richClient(0)) {
  const events: OnboardingEvent[] = [];
  const result = await runOnboarding(c, WS, (e) => events.push(e), { firstDraft: "dispatch" });
  return { events, result };
}

const phases = (events: OnboardingEvent[]) =>
  events.map((e) => ("status" in e ? `${e.phase}:${e.status}` : e.phase));

/**
 * The events phase by phase, each phase's own in the order it emitted them.
 * The voice and the existing pages run beside the keyword phase, so the
 * interleaving across phases is the scheduler's; within one it is the run's.
 */
const RANK = ["scanning", "keywords", "pages", "planning", "drafting", "ready", "error"];
const byPhase = (events: OnboardingEvent[]) =>
  phases(events)
    .map((p, i) => ({ p, i, r: RANK.indexOf(p.split(":")[0]) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);

/**
 * A client that answers the whole run, not just the "already has a draft?"
 * count: the fan-out reads calendar_entries too, and a thin mock made that
 * branch untestable.
 */
const chain = (result: Record<string, unknown>): never => {
  const self: unknown = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return (res: (v: unknown) => void) => res(result);
      return () => self;
    },
  });
  return self as never;
};
const richClient = (existing: number) =>
  ({ from: (table: string) => (table === "articles" ? chain({ count: existing }) : chain({ data: [] })) }) as never;

beforeEach(() => {
  for (const m of [scrape, voice, analyse, generate, quota, creds, recordSpendByDefault]) m.mockReset();
  queued.mockReset();
  queued.mockResolvedValue([]);
  fanOut.mockReset();
  fanOut.mockReturnValue({ dispatched: 0, settled: Promise.resolve() });
  relatedBatch.mockReset();
  relatedBatch.mockResolvedValue(new Map());
  detect.mockReset();
  detect.mockResolvedValue({ found: 0, added: 0 });
  assess.mockReset();
  assess.mockResolvedValue({ status: "done", detail: "Read 12 pages. Found 30 technical issues on 9 of them.", summary: null });
  // Both of these are set per-test by the fan-out cases, and a leak into the
  // thin client below shows up as "not is not a function" three tests later.
  plan.mockReset();
  plan.mockResolvedValue(planned([FIRST]));
  scrape.mockResolvedValue("word ".repeat(80));
  voice.mockResolvedValue(undefined);
  creds.mockReturnValue(true);
  // `layers` is read now: the keywords phase quotes analyseDomain's own
  // reason when nothing was stored, so "we could not read your site" is not
  // reported as "nothing rankable found".
  analyse.mockResolvedValue({ keywordsFound: 94, layers: [] });
  quota.mockResolvedValue({ limit: 1, used: 0, remaining: 1, reason: "no-plan" });
  generate.mockResolvedValue({
    articleId: "a1", title: "What an SEO agent does", wordCount: 1200,
    factCheck: { verdict: "clean" },
  });
});

describe("runOnboarding", () => {
  it("fills the link pool from the site's own sources before the first draft is written", async () => {
    const order: string[] = [];
    detect.mockImplementation(async () => { order.push("detect"); return { found: 28, added: 28 }; });
    generate.mockImplementation(async () => {
      order.push("generate");
      return { articleId: "a1", title: "T", wordCount: 1200, factCheck: { verdict: "clean" } };
    });
    await collect();
    expect(order).toEqual(["detect", "generate"]);
    expect(detect).toHaveBeenCalledWith(expect.anything(), "ws1");
  });

  it("still writes the draft when the sitemap cannot be read", async () => {
    detect.mockRejectedValue(new Error("Could not fetch the sitemap."));
    const events = await collect();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(phases(events)).toContain("drafting:done");
  });

  it("goes on without the pages when reading them never ends, and says so", async () => {
    // 2026-12-11: a run stopped inside this phase and stayed "running" for good.
    assess.mockImplementation(() => new Promise(() => undefined));
    detect.mockImplementation(() => new Promise(() => undefined));
    const events = await collect();
    expect(phases(events)).toContain("pages:skipped");
    expect(events.find((e) => e.phase === "pages" && e.status === "skipped")).toMatchObject({ detail: expect.stringMatching(/took too long.*nightly crawl/) });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(phases(events)).toContain("drafting:done");
  });

  it("does not look for a link pool when there is no domain", async () => {
    await runOnboarding(client(0), { ...WS, domain: null }, () => undefined);
    expect(detect).not.toHaveBeenCalled();
  });

  /**
   * Through the client it was handed, never through the server action: the
   * worker has no session, and the action's requireAuth failed every run's
   * first phase with "Not authenticated" until this was the rule.
   */
  it("trains the voice through the client it was given", async () => {
    const c = client(0);
    await runOnboarding(c, WS, () => undefined);
    expect(voice).toHaveBeenCalledWith(c, "ws1", expect.stringContaining("word"));
  });

  it("trains the voice from the articles the person chose first, then the site", async () => {
    chosenText.mockResolvedValueOnce("SOURCE https://example.com/blog/best\nchosen article text");
    const c = client(0);
    const events: OnboardingEvent[] = [];
    await runOnboarding(c, { ...WS, business_profile: { name: "Example", confirmedAt: "2026-10-16T10:00:00Z" } }, (e) => events.push(e));
    expect(chosenText).toHaveBeenCalledWith(["https://example.com/blog/best"]);
    const sample = voice.mock.calls[0][2] as string;
    expect(sample.startsWith("SOURCE https://example.com/blog/best\nchosen article text\n\nword")).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ phase: "scanning", status: "done", detail: "Learned how your site writes, starting from the articles you chose." }));
  });

  it("does not say the person chose the articles when the wizard started the run by itself", async () => {
    // An auto-started run saves the profile unconfirmed and the blog's own
    // articles as examples; nobody chose them.
    chosenText.mockResolvedValueOnce("SOURCE https://example.com/blog/best\nchosen article text");
    const events: OnboardingEvent[] = [];
    await runOnboarding(client(0), { ...WS, business_profile: { name: "Example", confirmedAt: null } }, (e) => events.push(e));
    expect(events).toContainEqual(expect.objectContaining({ phase: "scanning", status: "done", detail: "Learned how your site writes, from its articles." }));
  });

  it("emits every boundary of a full run, in order, ending in ready", async () => {
    const events = await collect();
    expect(byPhase(events)).toEqual([
      "scanning:active", "scanning:done",
      "keywords:active", "keywords:done",
      "pages:active", "pages:done",
      "planning:active", "planning:done",
      "drafting:active", "drafting:done",
      "ready",
    ]);
    const done = events.find((e) => e.phase === "drafting" && "status" in e && e.status === "done");
    expect(done).toMatchObject({ article: { id: "a1", keyword: "seo agent", wordCount: 1200, verdict: "clean" } });
    expect(events.find((e) => e.phase === "keywords" && "keywordsFound" in e)).toMatchObject({ keywordsFound: 94 });
  });

  /**
   * The reliability fix in one assertion: the draft is awaited inside the run,
   * so by the time `ready` is emitted it has been written. The old after()
   * version returned before generateArticle ran at all.
   */
  it("has written the draft before it says ready", async () => {
    const order: string[] = [];
    generate.mockImplementation(async () => { order.push("generate"); return { articleId: "a1", title: "T", wordCount: 1, factCheck: { verdict: "clean" } }; });
    await runOnboarding(client(0), WS, (e) => { if (e.phase === "ready") order.push("ready"); });
    expect(order).toEqual(["generate", "ready"]);
  });

  /**
   * The longest silence in the run is the model writing. onResearch is the one
   * boundary inside it, and it must surface as the same phase still active -
   * a progress note, not a second start and not a premature done.
   */
  it("reports research inside the draft phase without changing its status", async () => {
    generate.mockImplementation(async (opts: { onResearch?: (r: unknown) => void }) => {
      opts.onResearch?.({ competitors: [1, 2, 3], peopleAlsoAsk: [1, 2] });
      return { articleId: "a1", title: "T", wordCount: 900, factCheck: { verdict: "review" } };
    });
    const events = await collect();
    const drafting = events.filter((e) => e.phase === "drafting");
    expect(phases(drafting)).toEqual(["drafting:active", "drafting:active", "drafting:done"]);
    expect(drafting[1]).toMatchObject({ detail: expect.stringMatching(/3 ranking pages.*2 questions/) });
  });

  /**
   * FREE_DRAFTS went 1 -> 7 on 2026-09-06 and this message still said "your
   * free draft". It is counted off the quota's own limit now, so it cannot
   * drift again. It named a reset date until 2026-09-07; the allowance is
   * one-time since migration 083, so it no longer does.
   */
  it("skips the draft, and does not fail the run, when the budget refuses a claim part-way through it", async () => {
    generate.mockRejectedValue(new BudgetRefusedError("claude-sonnet-5", "draft", 0.42));
    const events = await collect();
    const drafting = events.find((e) => e.phase === "drafting" && "status" in e && e.status !== "active");
    expect(drafting).toMatchObject({ status: "skipped" });
    expect((drafting as { detail: string }).detail).toContain("A person picks the first article up.");
    expect(events.some((e) => "status" in e && e.status === "failed")).toBe(false);
    expect(events.at(-1)).toEqual({ phase: "ready" });
  });

  it("buys no related keywords and dispatches no draft that the run's budget cannot write", async () => {
    // A run whose research used its room: the draft stage has $0.10 left.
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = { upsert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: 0.1, error: null }) } as never;
    plan.mockResolvedValue(planned([FIRST]));
    const events: OnboardingEvent[] = [];
    const result = await runOnboarding(db, WS, (e) => events.push(e), { firstDraft: "dispatch", runId: "run-7" });
    expect(relatedBatch).not.toHaveBeenCalled();
    expect(result.pendingDraft).toBeNull();
    expect(events.find((e) => e.phase === "drafting" && "status" in e && e.status === "skipped"))
      .toMatchObject({ detail: expect.stringContaining("budget has $0.10 left") });
    expect(events.at(-1)).toEqual({ phase: "ready" });
  });

  describe("the owner's pick of the first article", () => {
    const CHOICES = [FIRST, SECOND].map((e) => ({ term: e.term, angle: `On ${e.term}`, why: "Readers ask.", volume: 90, difficulty: 9, keywordId: e.keywordId }));
    const dbWithRoom = (room: number) => {
      const base = richClient(0) as unknown as { from: (t: string) => unknown };
      const budgetTable = { upsert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      return { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: room, error: null }) } as never;
    };
    const go = async (room = 5, over: Record<string, unknown> = {}) => {
      const events: OnboardingEvent[] = [];
      const result = await runOnboarding(dbWithRoom(room), WS, (e) => events.push(e), { firstDraft: "dispatch", runId: "run-c", ...over });
      const offered = events.filter((e) => e.phase === "planning" && "choices" in e && e.choices);
      return { events, result, offered };
    };
    beforeEach(() => {
      pick.mockReset(); swap.mockReset();
      pick.mockResolvedValue({ index: 0, picked: false });
      swap.mockResolvedValue(true);
      planHold.mockResolvedValue(true);
      const p = planned([FIRST]);
      p.selection.set(SECOND.term, { reasons: ["theirs"], score: 20, difficulty: 9, volume: 90 });
      plan.mockResolvedValue({ ...p, choices: CHOICES, reads: [], asked: { suggested: [], secondAsk: [] } });
    });
    afterEach(() => planHold.mockResolvedValue(false));

    it("writes the topic they picked, and says so on the calendar", async () => {
      pick.mockResolvedValue({ index: 1, picked: true });
      const { events, result, offered } = await go();
      expect((plan.mock.calls.at(-1)![2] as { choices?: number }).choices).toBe(3);
      expect(offered).toHaveLength(1);
      // The keyword's row id is ours, not the screen's.
      expect(JSON.stringify(offered[0])).not.toContain("keywordId");
      expect(result.pendingDraft).toMatchObject({ term: SECOND.term, keywordId: SECOND.keywordId, selection: { reasons: ["theirs"] } });
      expect(events.find((e) => e.phase === "planning" && "status" in e && e.status === "done")).toMatchObject({ planned: [{ term: SECOND.term, date: FIRST.date }] });
    });

    it("writes its own pick when nobody answers, or when the calendar changed under it", async () => {
      expect((await go()).result.pendingDraft?.term).toBe(FIRST.term);
      expect(swap).not.toHaveBeenCalled();
      pick.mockResolvedValue({ index: 1, picked: true });
      swap.mockResolvedValue(false);
      expect((await go()).result.pendingDraft?.term).toBe(FIRST.term);
    });

    it("does not ask when the answer could not be written, or the account is not before its trial", async () => {
      expect((await go(0.1)).offered).toHaveLength(0);
      planHold.mockResolvedValue(false);
      expect((await go()).offered).toHaveLength(0);
      expect((plan.mock.calls.at(-1)![2] as { choices?: number }).choices).toBeUndefined();
      expect(pick).not.toHaveBeenCalled();
    });
  });

  it("buys no related list in the worker for a dispatched draft, whatever the room: the draft route decides from its own", async () => {
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = { upsert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: FIRST_DRAFT_MIN_USD + 0.01, error: null }) } as never;
    plan.mockResolvedValue(planned([FIRST]));
    const result = await runOnboarding(db, WS, () => undefined, { firstDraft: "dispatch", runId: "run-8" });
    expect(relatedBatch).not.toHaveBeenCalled();
    expect(result.pendingDraft).toMatchObject({ term: NEXT.term });
    expect(result.pendingDraft?.relatedKeywords).toBeUndefined();
  });

  it("blames the budget, not the site, when discovery's buyer test was refused and nothing was stored", async () => {
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = { upsert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    // Every claim refused: the buyer test inside discovery buys nothing.
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: null, error: null }) } as never;
    analyse.mockImplementation(async () => {
      await claimSpend("keyword-research/buyer-fit", 0.05).catch(() => null);
      return { keywordsFound: 0, layers: [] };
    });
    const events: OnboardingEvent[] = [];
    await runOnboarding(db, WS, (e) => events.push(e), { firstDraft: "dispatch", runId: "run-6" });
    const keywords = events.find((e) => e.phase === "keywords" && "status" in e && e.status === "skipped");
    expect((keywords as { detail: string }).detail).toMatch(/budget ran out before its keyword research finished/);
    expect(plan).not.toHaveBeenCalled();
  });

  it("blames the budget, not a provider, when the refused buyer test leaves the keyword layer failed", async () => {
    // What analyseDomain really returns after a refused claim: the judge
    // gave no verdicts, so the keywords layer is "failed" (review,
    // 2026-10-12). That is the budget, not an outage: no cause, no
    // overnight retry, no "our provider is down".
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = { upsert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: null, error: null }) } as never;
    analyse.mockImplementation(async () => {
      await claimSpend("keyword-research/buyer-fit", 0.05).catch(() => null);
      return { keywordsFound: 0, layers: [{ id: "keywords", status: "failed", detail: "the buyer test returned no verdicts" }] };
    });
    const events: OnboardingEvent[] = [];
    await runOnboarding(db, WS, (e) => events.push(e), { firstDraft: "dispatch", runId: "run-6b" });
    const keywords = events.find((e) => e.phase === "keywords" && "status" in e && e.status !== "active");
    expect(keywords).toMatchObject({ status: "skipped" });
    expect(keywords).not.toHaveProperty("cause");
    expect((keywords as { detail: string }).detail).toMatch(/budget ran out before its keyword research finished/);
    expect(JSON.stringify(events)).not.toContain("problem on our side");
  });

  it("leaves the plan its room: discovery and its buyer test cannot spend the planner's money", async () => {
    // The run's budget held in memory (its row cannot be written here).
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = { upsert: async () => ({ error: { message: "no table" } }) };
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)) } as never;
    const granted: Array<number | null> = [];
    analyse.mockImplementation(async () => {
      // Discovery tries to take everything, then the buyer test does.
      granted.push(await claimSpend("/dataforseo_labs/google/ranked_keywords/live", 1, { minUsd: 0.01 }).then((c) => c.grantedUsd, () => null));
      granted.push(await withStage("buyer_fit", () => claimSpend("keyword-research/buyer-fit", 1, { minUsd: 0.01 }).then((c) => c.grantedUsd, () => null)));
      return { keywordsFound: 94, layers: [] };
    });
    let judgeRoom: number | null = null;
    plan.mockImplementation(async () => {
      judgeRoom = await currentSpendScope()!.budget!.room("judge");
      return planned([]);
    });
    await runOnboarding(db, WS, () => undefined, { firstDraft: "dispatch", runId: "run-9" });
    const research = 1 - (firstLookReserves(1).draft ?? 0) - (firstLookReserves(1).outline_swap ?? 0);
    expect(granted[0]).toBeCloseTo(research - FIRST_LOOK_QUALIFY_ROOM_USD - FIRST_LOOK_BUYER_TEST_ROOM_USD, 6);
    expect(granted[1]).toBeCloseTo(FIRST_LOOK_BUYER_TEST_ROOM_USD, 6);
    expect(judgeRoom).toBeCloseTo(FIRST_LOOK_QUALIFY_ROOM_USD, 6);
  });

  it("skips the draft, with the reason, when the free allowance is used", async () => {
    quota.mockResolvedValue({ limit: 7, used: 7, remaining: 0, reason: "no-plan" });
    const events = await collect();
    expect(generate).not.toHaveBeenCalled();
    expect(events.find((e) => e.phase === "drafting" && "status" in e && e.status !== "active"))
      .toMatchObject({
        status: "skipped",
        // `quotaExceededMessage` verbatim: this used to be a second copy of
        // that sentence, and the paid half of it drifted into telling a paid
        // account at its limit to upgrade "to keep drafting" - which is not
        // what happens, since the next one bills as overage.
        detail:
          "All 7 free drafts are used. Choose a plan on the Billing page to keep going, or self-host AltoRank free.",
      });
    expect(events.at(-1)).toEqual({ phase: "ready" });
  });

  it("says \"is\" for an allowance of one and names the plan's volume for a paid account", async () => {
    quota.mockResolvedValue({ limit: 1, used: 1, remaining: 0, reason: "no-plan" });
    const one = await collect();
    expect(one.find((e) => e.phase === "drafting" && "status" in e && e.status === "skipped"))
      .toMatchObject({ detail: expect.stringContaining("All 1 free draft is used") });

    quota.mockResolvedValue({ limit: 100, used: 100, remaining: 0, reason: "plan", plan: "starter" });
    const paid = await collect();
    expect(paid.find((e) => e.phase === "drafting" && "status" in e && e.status === "skipped"))
      .toMatchObject({ detail: expect.stringContaining("This month's included 100 articles are used") });
    expect(paid.find((e) => e.phase === "drafting" && "status" in e && e.status === "skipped"))
      .toMatchObject({ detail: expect.stringContaining("New article on the Articles page") });
  });

  /**
   * The fan-out note used to be emitted as `drafting:active`, which reset the
   * finished step to a spinner and replaced "Wrote 1,200 words on X" with a
   * sentence about the other six. It is a note, so it carries the status the
   * phase already settled on.
   */
  it("announces that the rest of the week waits for the person, and does not write it", async () => {
    plan.mockResolvedValue(planned([FIRST, SECOND]));
    const events: OnboardingEvent[] = [];
    await runOnboarding(richClient(0), WS, (e) => events.push(e));
    const last = events.filter((e) => e.phase === "drafting").at(-1);
    expect(last).toMatchObject({ status: "done" });
    expect((last as { detail: string }).detail).toBe(
      'Wrote 1,200 words on "seo agent". 1 more article is planned. They start once you have read this one.',
    );
    expect(fanOut).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ phase: "ready" });
  });

  it("keeps a skipped draft skipped, with no note about a week that is not coming", async () => {
    plan.mockResolvedValue(planned([FIRST, SECOND]));
    quota.mockResolvedValue({ limit: 7, used: 7, remaining: 0, reason: "no-plan" });
    const events: OnboardingEvent[] = [];
    await runOnboarding(richClient(0), WS, (e) => events.push(e));
    expect(events.filter((e) => e.phase === "drafting").at(-1)).toMatchObject({ status: "skipped" });
    expect(fanOut).not.toHaveBeenCalled();
  });

  it("does not write a second draft into a workspace that has one", async () => {
    const events = await collect(1);
    expect(generate).not.toHaveBeenCalled();
    expect(phases(events)).toContain("drafting:skipped");
  });

  it("reads the voice beside the keyword phase, and the existing pages beside the buyer test, and plans only once both are in", async () => {
    const order: string[] = [];
    let release!: () => void;
    const buyerTest = new Promise<void>((r) => { release = r; });
    scrape.mockImplementation(async () => { order.push("voice:start"); await buyerTest; order.push("voice:end"); return "word ".repeat(80); });
    assess.mockImplementation(async () => { order.push("pages"); return { status: "done", detail: "Read 3 pages.", summary: null }; });
    analyse.mockImplementation(async (opts: { onRead?: (r: { ranked: unknown[] }) => void }) => {
      order.push("keywords:start");
      // The site is read: the pages may start while the buyer test runs.
      opts.onRead?.({ ranked: [] });
      await new Promise((r) => setTimeout(r, 5));
      order.push("buyer-test");
      release();
      return { keywordsFound: 0, layers: [] };
    });
    plan.mockImplementation(async () => { order.push("plan"); return planned([]); });
    await collect();
    // Both started before either finished.
    expect(order.indexOf("keywords:start")).toBeLessThan(order.indexOf("voice:end"));
    // The pages ran during the keyword phase, not after it.
    expect(order.indexOf("pages")).toBeLessThan(order.indexOf("buyer-test"));
    expect(assess).toHaveBeenCalledTimes(1);
  });

  it("still reads the existing pages, once, when the keyword phase never got as far as the site", async () => {
    creds.mockReturnValue(false);
    await collect();
    expect(assess).toHaveBeenCalledTimes(1);
  });

  /** One phase breaking must not cost the account the phases after it. */
  it("carries on to the draft when keyword analysis throws, and writes the topic already on the calendar", async () => {
    analyse.mockRejectedValue(new Error("DataForSEO 40101"));
    queued.mockResolvedValue([FIRST]);
    const events: OnboardingEvent[] = [];
    await runOnboarding(richClient(0), WS, (e) => events.push(e));
    expect(plan).not.toHaveBeenCalled();
    expect(byPhase(events)).toEqual([
      "scanning:active", "scanning:done",
      "keywords:active", "keywords:failed",
      "pages:active", "pages:done",
      "planning:active", "planning:skipped",
      "drafting:active", "drafting:done",
      "ready",
    ]);
    expect(events.find((e) => e.phase === "keywords" && "detail" in e)).toMatchObject({ detail: "DataForSEO 40101" });
  });

  it("says a provider that did not answer is ours, not the site's: a failed phase with its cause, never 'nothing rankable'", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "keywords", status: "failed", detail: "DataForSEO 402: payment required" }] });
    const events = await collect();
    const keywords = events.find((e) => e.phase === "keywords" && "status" in e && e.status !== "active");
    expect(keywords).toMatchObject({ status: "failed", cause: "provider" });
    expect((keywords as { detail?: string }).detail).toContain("problem on our side, not your site");
    expect((keywords as { detail?: string }).detail).not.toMatch(/DataForSEO|402/);
    expect(JSON.stringify(events)).not.toContain("Nothing rankable found");
  });

  it("skips voice when the site has too little text, and keeps going", async () => {
    scrape.mockResolvedValue("just a few words");
    const events = await collect();
    expect(voice).not.toHaveBeenCalled();
    expect(byPhase(events)[1]).toBe("scanning:skipped");
    expect(events.at(-1)).toEqual({ phase: "ready" });
  });

  it("skips keyword research on an install without DataForSEO", async () => {
    creds.mockReturnValue(false);
    const events = await collect();
    expect(analyse).not.toHaveBeenCalled();
    expect(phases(events)).toContain("keywords:skipped");
  });

  /**
   * Discovery is the expensive phase and it ran with no reporter armed, so its
   * DataForSEO rows fell through to the unattributed default: fourteen rows
   * from one onboarding, none with a workspace_id. Then the reporter was a
   * process global, and a concurrent run billed this one's calls. Every call
   * in the run now sees the run's spend scope - its workspace, and the stage
   * it is in - and nothing outside the run does.
   */
  it("attributes every call in the run to the workspace and its stage, and nothing outside the run", async () => {
    const seen: Array<ReturnType<typeof currentSpendScope>> = [];
    scrape.mockImplementation(async () => { seen.push(currentSpendScope()); return "word ".repeat(80); });
    voice.mockImplementation(async () => { seen.push(currentSpendScope()); });
    analyse.mockImplementation(async () => { seen.push(currentSpendScope()); return { keywordsFound: 0, layers: [] }; });
    await collect();
    expect(seen.map((s) => `${s?.workspaceId}:${s?.stage}`).sort()).toEqual(["ws1:discovery", "ws1:voice", "ws1:voice"]);
    expect(currentSpendScope()).toBeUndefined();
  });

  it("skips everything that needs a domain when there is none", async () => {
    const events: OnboardingEvent[] = [];
    await runOnboarding(client(0), { ...WS, domain: null }, (e) => events.push(e));
    expect(scrape).not.toHaveBeenCalled();
    expect(analyse).not.toHaveBeenCalled();
    expect(phases(events).slice(0, 4)).toEqual(["scanning:active", "scanning:skipped", "keywords:active", "keywords:skipped"]);
  });

  /**
   * Under the worker the draft is not written here. The phase is left
   * `active` with the keyword named, `ready` is not emitted - the draft route
   * settles the row - and the caller gets the keyword and its gates' verdict
   * back to dispatch after its final write.
   */
  describe("firstDraft: dispatch", () => {
    it("chooses and gates the draft, returns it, and does not write or say ready", async () => {
      const { events, result } = await collectDispatch();
      expect(generate).not.toHaveBeenCalled();
      expect(result.pendingDraft).toEqual({
        term: "seo agent",
        keywordId: "k1",
        selection: { reasons: ["27,100 searches/mo"], score: 35.5, difficulty: 19, volume: 27100 },
      });
      expect(byPhase(events)).toEqual([
        "scanning:active", "scanning:done",
        "keywords:active", "keywords:done",
        "pages:active", "pages:done",
        "planning:active", "planning:done",
        "drafting:active", "drafting:active",
      ]);
      expect(events.at(-1)).toMatchObject({ detail: 'Writing "seo agent" now. It lands in your review queue when it is done.' });
    });

    it("still says ready when there is no draft to dispatch", async () => {
      plan.mockResolvedValue(planned([]));
      const { events, result } = await collectDispatch();
      expect(result.pendingDraft).toBeNull();
      expect(phases(events)).toContain("drafting:skipped");
      expect(events.at(-1)).toEqual({ phase: "ready" });
    });

    it("gates the dispatched draft on the quota, with the same sentence", async () => {
      quota.mockResolvedValue({ limit: 7, used: 7, remaining: 0, reason: "no-plan" });
      const { events, result } = await collectDispatch();
      expect(result.pendingDraft).toBeNull();
      expect(events.find((e) => e.phase === "drafting" && "status" in e && e.status === "skipped"))
        .toMatchObject({ detail: expect.stringContaining("All 7 free drafts are used") });
      expect(events.at(-1)).toEqual({ phase: "ready" });
    });

    /**
     * The first draft has no article yet when the fan-out is computed, so its
     * plan entry still reads as unwritten; without this it would be dispatched
     * twice - once as the first draft, once as "the rest of the week".
     */
    /**
     * `keywords_for_keywords` is billed per task and takes twenty seeds. Seven
     * drafts each buying their own was $0.63 of a measured $1.929 signup
     * (round4 §4, W2), so the run buys the week once and carries each draft's
     * share to the invocation that writes it.
     */
    it("leaves the related keywords to the draft, off the way to its gate", async () => {
      plan.mockResolvedValue(planned([FIRST, SECOND]));
      relatedBatch.mockResolvedValue(new Map([["seo agent", [{ keyword: "seo agents", searchVolume: 100, competition: null }]]]));
      const { result } = await collectDispatch();
      expect(relatedBatch).not.toHaveBeenCalled();
      expect(result.pendingDraft?.relatedKeywords).toBeUndefined();
      expect(fanOut).not.toHaveBeenCalled();
    });

    it("carries on when the shared lookup fails: each draft buys its own, as before", async () => {
      plan.mockResolvedValue(planned([FIRST]));
      relatedBatch.mockRejectedValue(new Error("rate limited"));
      const { result } = await collectDispatch();
      expect(result.pendingDraft?.term).toBe("seo agent");
      expect(result.pendingDraft?.relatedKeywords).toBeUndefined();
    });

    it("hands the draft the results page the plan read for its topic, and keeps the planned topics' questions off the way to the gate", async () => {
      const PAGE = { organic: [{ rank: 1, title: "A guide", url: "https://guide.example/a", description: "", domain: "guide.example", wordCount: null }], peopleAlsoAsk: [], aiOverview: null };
      let questions: unknown = null;
      plan.mockImplementation(async (...a: unknown[]) => {
        const opts = a[2] as { firstLook: { serps: Map<string, unknown> }; questionsInBackground?: (p: Promise<unknown>) => void };
        opts.firstLook.serps.set("seo agent", PAGE);
        questions = opts.questionsInBackground;
        opts.questionsInBackground?.(new Promise((r) => setTimeout(r, 5)));
        return planned([FIRST]);
      });
      const { result } = await collectDispatch();
      expect(result.pendingDraft?.serp).toEqual(PAGE);
      expect(typeof questions).toBe("function");
      // The questions are the run's tail, kept alive, not waited for.
      await expect(result.tailSettled).resolves.toBeUndefined();
    });

    it("dispatches exactly one draft, the first", async () => {
      plan.mockResolvedValue(planned([FIRST, SECOND]));
      const { result } = await collectDispatch();
      expect(result.pendingDraft?.keywordId).toBe("k1");
      expect(fanOut).not.toHaveBeenCalled();
    });

    it("tells the still-active draft that the rest waits", async () => {
      plan.mockResolvedValue(planned([FIRST, SECOND]));
      const { events } = await collectDispatch();
      const last = events.filter((e) => e.phase === "drafting").at(-1) as { detail?: string };
      expect(last.detail).toContain("start once you have read this one");
      expect(fanOut).not.toHaveBeenCalled();
    });
  });
});

describe("the trial gate and the first plan", () => {
  beforeEach(() => {
    planHold.mockReset().mockResolvedValue(false);
    scheduled.mockReset().mockResolvedValue(0);
  });
  it("reports what the trial opens, for an account that will be asked for a card", async () => {
    planHold.mockResolvedValue(true);
    quota.mockResolvedValue({ limit: 7, used: 0, remaining: 7, reason: "no-plan", trialEligible: true });
    plan.mockResolvedValue(planned([{ keywordId: "k1", term: "seo agent", date: "2026-09-21" }]));
    held.mockResolvedValue({ count: 3, dates: ["2026-09-23", "2026-09-25", "2026-09-27"] });
    const events = await collect();
    const planning = events.find((e) => e.phase === "planning" && e.status === "done") as { detail?: string };
    // The cap is the planner's (it plans the one article for a held account
    // whatever it is asked for); the pipeline no longer passes a hold.
    expect(plan.mock.calls[0][2]).toMatchObject({ maxEntries: 5 });
    expect(planning.detail).toContain("Scheduled your first article. 3 more topics are ready");
  });
  it("plans the month for everyone else", async () => {
    held.mockClear();
    quota.mockResolvedValue({ limit: null, used: 0, remaining: null, reason: "self-host" });
    plan.mockResolvedValue(planned([{ keywordId: "k1", term: "seo agent", date: "2026-09-21" }]));
    await collect();
    expect(plan.mock.calls[0][2]).toMatchObject({ maxEntries: 5 });
    expect(held).not.toHaveBeenCalled();
  });
  it("says the first article is already planned when a held account runs again, not that nothing qualifies", async () => {
    planHold.mockResolvedValue(true);
    scheduled.mockResolvedValue(1);
    quota.mockResolvedValue({ limit: 7, used: 1, remaining: 6, reason: "no-plan", trialEligible: true });
    plan.mockResolvedValue(planned([], "full"));
    const events = await collect();
    const planning = events.filter((e) => e.phase === "planning").at(-1) as { status: string; detail?: string };
    expect(planning.status).toBe("skipped");
    expect(planning.detail).toContain("Your first article is already on the calendar; the rest of the plan opens with the trial.");
    // That site has a plan: it is not an empty pool.
    expect(planning).not.toHaveProperty("emptyPool");
  });
  it("writes nothing more for a held account that already has its article, and buys no research for it", async () => {
    quota.mockResolvedValue({ limit: 7, used: 1, remaining: 6, reason: "no-plan", trialEligible: true });
    plan.mockResolvedValue(planned([], "spent"));
    const events = await collect();
    const drafting = events.filter((e) => e.phase === "drafting").at(-1) as { status: string; detail?: string };
    expect(drafting.status).toBe("skipped");
    expect(drafting.detail).toMatch(/^Waiting for your trial to start\./);
    expect(generate).not.toHaveBeenCalled();
  });
  it("still writes the first article of a held account", async () => {
    quota.mockResolvedValue({ limit: 7, used: 0, remaining: 7, reason: "no-plan", trialEligible: true });
    generate.mockResolvedValue({ articleId: "a1", title: "T", wordCount: 900, factCheck: { verdict: "clean" } });
    await collect();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ keyword: "seo agent", keywordId: "k1" });
  });
  it("writes the calendar's waiting first article when this run planned none", async () => {
    quota.mockResolvedValue({ limit: 7, used: 0, remaining: 7, reason: "no-plan", trialEligible: true });
    plan.mockResolvedValue(planned([], "full"));
    queued.mockResolvedValue([FIRST]);
    await runOnboarding(richClient(0), WS, () => undefined);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({ keyword: "seo agent", keywordId: "k1" });
  });
  it("writes nothing for a site added after the trial was cancelled, and buys no research for it", async () => {
    const TRIAL_END = "2026-10-06T12:00:00.000Z";
    quota.mockResolvedValue({ limit: 100, used: 5, remaining: 95, reason: "plan", plan: "starter", trial: { endsAt: TRIAL_END, daysLeft: 5, cancelsAt: TRIAL_END } });
    plan.mockResolvedValue(planned([], "spent"));
    const events = await collect();
    const drafting = events.filter((e) => e.phase === "drafting").at(-1) as { status: string; detail?: string };
    expect(drafting.status).toBe("skipped");
    expect(drafting.detail).toMatch(/^Your trial is cancelled, so nothing new is drafted\./);
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("runOnboarding: the first look's event", () => {
  beforeEach(() => recordFunnel.mockReset());

  it("writes down what the planner did and the chosen topic's score, with the run and the account", async () => {
    const chosen = { term: "seo agent", score: { total: 71.5, fit: 0.75, demand: 0.88, reach: 0.6, page: 1, demandMeasured: true, pageRead: true }, volume: 27100, line: "71.5/100" };
    plan.mockResolvedValue(planned([FIRST], "planned", { rejected: { brand: 2 }, chosen }));
    // The run's budget row, as the worker opened it and the run spent it.
    const ROW = { ceiling_usd: 1, committed_usd: 0.42, refused: 2, stages: { discovery: { spent: 0.3, calls: 5, committed: 0.3 }, judge: { spent: 0.12, calls: 4, refused: 2, committed: 0.12 } } };
    const opened: unknown[] = [];
    const base = richClient(0) as unknown as { from: (t: string) => unknown };
    const budgetTable = {
      upsert: async (row: unknown) => { opened.push(row); return { error: null }; },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: ROW, error: null }) }) }),
    };
    const db = { from: (t: string) => (t === "run_budgets" ? budgetTable : base.from(t)), rpc: async () => ({ data: 0.01, error: null }) } as never;
    await runOnboarding(db, WS, () => undefined, { firstDraft: "dispatch", runId: "run-9" });
    expect(opened).toEqual([{ run_id: "run-9", workspace_id: "ws1", ceiling_usd: 1, reserves: firstLookReserves() }]);
    expect(recordFunnel).toHaveBeenCalledOnce();
    expect(recordFunnel).toHaveBeenCalledWith(expect.objectContaining({
      runId: "run-9", workspaceId: "ws1", accountId: "ag1", funnel: null,
      firstLook: expect.objectContaining({ planned: 1, rejected: { brand: 2 }, chosen }),
      spend: { ceilingUsd: 1, committedUsd: 0.42, refused: 2, stages: { discovery: { spent: 0.3, calls: 5, committed: 0.3, refused: 0 }, judge: { spent: 0.12, calls: 4, refused: 2, committed: 0.12 } } },
      draftIncluded: false,
      timings: null,
    }));
  });

  it("still writes it when the planner throws, with the failure as the reason", async () => {
    plan.mockRejectedValue(new Error("Start your trial to keep going."));
    await runOnboarding(richClient(0), WS, () => undefined, { firstDraft: "dispatch" });
    expect(recordFunnel).toHaveBeenCalledWith(expect.objectContaining({ runId: null, funnel: null, firstLook: null, planningDetail: "Start your trial to keep going." }));
  });

  it("writes a run whose site could not be read as one the planner never read", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "crawl", status: "failed", detail: "HTTP 403" }] });
    await runOnboarding(richClient(0), WS, () => undefined, { firstDraft: "dispatch" });
    expect(plan).not.toHaveBeenCalled();
    expect(recordFunnel).toHaveBeenCalledWith(expect.objectContaining({ funnel: null, firstLook: null, planningDetail: "Nothing to schedule until there are keywords." }));
  });
});

// Ranked, not filtered (2026-10-25): a first look that read the site plans a
// first article. Nothing planned is left to what is ours (the model or the
// search data not answering) and to a site that could not be read, and the
// run never carries an empty pool, so it never ends as `nothing_planned`.
describe("nothing planned", () => {
  beforeEach(() => {
    planHold.mockReset().mockResolvedValue(false);
    scheduled.mockReset().mockResolvedValue(0);
  });
  const planningEvent = (events: OnboardingEvent[]) => events.filter((e) => e.phase === "planning").at(-1) as { status: string; detail?: string; cause?: string; emptyPool?: unknown };

  it("still plans when discovery stored nothing but the site was read: its readers are not only buyers", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [] });
    const events = await collect();
    expect(plan).toHaveBeenCalledTimes(1);
    expect(planningEvent(events)).toMatchObject({ status: "done" });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("says a topic with no reported volume was chosen on fit, not dressed up as measured", async () => {
    plan.mockResolvedValue({ ...planned([FIRST]), plan: [{ ...FIRST, brief: { status: "qualified", demand: "unmeasured" } }] });
    const events = await collect();
    expect(planningEvent(events).detail).toContain("No search volume is reported for it in your market yet (unmeasured), so it was chosen for how well it fits your readers.");
  });

  it("carries no empty pool when nothing could be planned", async () => {
    plan.mockResolvedValue(planned([], "none"));
    const events = await collect();
    expect(planningEvent(events)).toMatchObject({ status: "skipped" });
    expect(planningEvent(events).detail).toContain("names a business, looks for one site or is outside what your site covers");
    expect(planningEvent(events)).not.toHaveProperty("emptyPool");
    expect(JSON.stringify(events)).not.toMatch(/24 hours|follows? up/);
  });

  // Thin or unread sites (2026-11-16): a site we know the business of is
  // planned for whatever the research stored, and one we know nothing of
  // asks its owner instead of ending on "nothing to schedule".
  const THIN = { keywordsFound: 0, layers: [{ id: "keywords", status: "unavailable", detail: "too little readable text on the site to research" }] };
  const run = async (workspace: Record<string, unknown>) => {
    const events: OnboardingEvent[] = [];
    await runOnboarding(richClient(0), workspace as never, (e) => events.push(e));
    return events;
  };

  it("plans from the profile when the site had too little text and research stored nothing", async () => {
    analyse.mockResolvedValue(THIN);
    const events = await run({ ...WS, business_profile: { name: "Example", description: "Example fits garden offices for homeowners who work from home." } });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(planningEvent(events)).toMatchObject({ status: "done" });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("makes a profile its owner gave only as lists usable, from their own words", async () => {
    analyse.mockResolvedValue(THIN);
    const events = await run({ ...WS, business_profile: { name: "", description: "", offerings: ["wedding cakes"], audiences: ["couples planning a wedding"] } });
    // The research and the planner both get a description built from the lists.
    const profile = (analyse.mock.calls[0][0] as { profile: { description: string } }).profile;
    expect(profile.description).toBe("example.com offers wedding cakes to couples planning a wedding.");
    expect(plan).toHaveBeenCalledTimes(1);
    expect(planningEvent(events)).toMatchObject({ status: "done" });
  });

  it("asks the owner what they sell when neither the site nor a profile says, and plans nothing", async () => {
    analyse.mockResolvedValue(THIN);
    const events = await run({ ...WS, business_profile: null });
    expect(plan).not.toHaveBeenCalled();
    expect(planningEvent(events)).toMatchObject({ status: "skipped", cause: "needs_business" });
    expect(planningEvent(events).detail).toMatch(/Tell us what you sell and who buys it/);
    expect(generate).not.toHaveBeenCalled();
  });

  it("does not plan from the profile when the crawl failed: that keeps its own ending", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "crawl", status: "failed", detail: "HTTP 403" }] });
    const blocked = await run({ ...WS, business_profile: { description: "Example fits garden offices for homeowners who work from home." } });
    expect(plan).not.toHaveBeenCalled();
    expect(planningEvent(blocked)).toMatchObject({ status: "skipped", detail: "Nothing to schedule until there are keywords." });
    expect(planningEvent(blocked).cause).toBeUndefined();
  });

  // The site was read and only our search data did not answer: the planner
  // needs the profile, not the keywords, so it still runs and can propose.
  it("still plans from the profile when only our search data did not answer, and shows what the planner proposed", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "keywords", status: "failed", detail: "DataForSEO 402: payment required" }] });
    const proposal = { term: "garden office cost", angle: "What a garden office costs", why: "Its readers ask this first.", reader: "Homeowners", job: "Budget for one", offering: "Design visit", shape: "explainer", volume: null, difficulty: null, score: { total: 40, fit: 0.75, demand: 0.5, reach: 0.6, page: 0, demandMeasured: false, pageRead: false }, checked: false, organicUrls: [], unanswered: true };
    plan.mockResolvedValue({ ...planned([], "needs_owner_input", { proposed: true }), proposal });
    const events = await run({ ...WS, business_profile: { description: "Example fits garden offices for homeowners who work from home." } });
    expect(plan).toHaveBeenCalledTimes(1);
    // The outage is still said, on the phase it happened in.
    expect(events.find((e) => e.phase === "keywords" && "status" in e && e.status === "failed")).toMatchObject({ cause: "provider" });
    const planning = planningEvent(events) as { status: string; detail?: string; cause?: string; proposal?: { term: string; unanswered?: boolean } };
    expect(planning).toMatchObject({ status: "skipped", cause: "needs_owner_input" });
    expect(planning.proposal).toMatchObject({ term: "garden office cost", unanswered: true });
    expect(planning.detail).toMatch(/We could not check its search results.*did not start it without you/);
    expect(generate).not.toHaveBeenCalled();
  });

  it("does not ask what the site sells when our search data did not answer and no profile says: that is not the owner's to fix", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "keywords", status: "failed", detail: "DataForSEO 402: payment required" }] });
    const events = await run({ ...WS, business_profile: null });
    expect(plan).not.toHaveBeenCalled();
    expect(planningEvent(events).cause).toBeUndefined();
  });

  it("shows the proposed topic and starts no draft when nothing could be planned with evidence", async () => {
    const proposal = { term: "garden office cost", angle: "What a garden office costs", why: "Its readers ask this first.", reader: "Homeowners", job: "Budget for one", offering: "Design visit", shape: "explainer", volume: null, difficulty: null, score: { total: 49, fit: 0.75, demand: 0.5, reach: 0.6, page: 0, demandMeasured: false, pageRead: true }, checked: true, organicUrls: [] };
    plan.mockResolvedValue({ ...planned([], "needs_owner_input", { proposed: true }), proposal });
    const events = await collect();
    const planning = planningEvent(events) as { status: string; detail?: string; cause?: string; proposal?: { term: string } };
    expect(planning).toMatchObject({ status: "skipped", cause: "needs_owner_input" });
    expect(planning.proposal).toMatchObject({ term: "garden office cost", why: "Its readers ask this first." });
    // Said as lower confidence, and as waiting for the owner, not as a failure.
    expect(planning.detail).toMatch(/"garden office cost".*lower confidence.*did not start it without you/);
    const drafting = events.filter((e) => e.phase === "drafting").at(-1) as { status: string; detail?: string };
    expect(drafting).toMatchObject({ status: "skipped", detail: "Waiting for your go-ahead on the proposed topic." });
    expect(generate).not.toHaveBeenCalled();
    expect(recordFunnel).toHaveBeenCalledWith(expect.objectContaining({ firstLook: expect.objectContaining({ proposed: true }) }));
  });

  it("says when the article it was checked against ranks for a related search", async () => {
    plan.mockResolvedValue({ ...planned([FIRST], "planned", { rung: "related_evidence", floor: true }), plan: [{ ...FIRST, brief: { status: "qualified", confidence: "lower", evidenceFrom: "seo agents" } }] });
    const events = await collect();
    expect(planningEvent(events).detail).toMatch(/lower confidence/);
    expect(planningEvent(events).detail).toMatch(/ranks for a closely related search, not this exact one/);
  });

  it("says a provider that did not answer is ours, with its cause", async () => {
    plan.mockResolvedValue(planned([], "provider"));
    const events = await collect();
    expect(planningEvent(events)).toMatchObject({ status: "skipped", cause: "provider" });
    expect(planningEvent(events).detail).toContain("a problem on our side, not your site");
  });

  it("does not plan when the site could not be read: that setup fell short", async () => {
    analyse.mockResolvedValue({ keywordsFound: 0, layers: [{ id: "crawl", status: "failed", detail: "HTTP 403" }] });
    const events = await collect();
    expect(plan).not.toHaveBeenCalled();
    expect(planningEvent(events)).toMatchObject({ status: "skipped" });
    expect(planningEvent(events)).not.toHaveProperty("emptyPool");
  });

  it("does not plan when keyword research is not configured", async () => {
    creds.mockReturnValue(false);
    const events = await collect();
    expect(plan).not.toHaveBeenCalled();
    expect(planningEvent(events)).not.toHaveProperty("emptyPool");
  });

  it("says the first article was written when the trial hold is spent", async () => {
    planHold.mockResolvedValue("spent");
    plan.mockResolvedValue(planned([], "spent"));
    const events = await collect();
    expect(planningEvent(events).detail).toBe("Your first article was already written; the rest of the plan opens with the trial.");
    expect(planningEvent(events)).not.toHaveProperty("emptyPool");
  });
});

describe("runOnboarding: the plan's deadline", () => {
  it("gives reading the results pages one deadline, from the start of planning", async () => {
    const started = Date.now();
    await collectDispatch();
    const look = (plan.mock.calls[0][2] as { firstLook: FirstLook }).firstLook;
    expect(look.deadline).toBeGreaterThanOrEqual(started + FIRST_LOOK_QUALIFY_MS);
    expect(look.deadline).toBeLessThanOrEqual(Date.now() + FIRST_LOOK_QUALIFY_MS);
  });
  it("says it was the time, not the site, when the deadline ended the reading and nothing was planned", async () => {
    plan.mockImplementation(async (...a: unknown[]) => {
      (a[2] as { firstLook: FirstLook }).firstLook.timedOut = true;
      return planned([], "provider");
    });
    const { events } = await collectDispatch();
    const planning = events.filter((e) => e.phase === "planning").at(-1) as { status: string; detail?: string };
    expect(planning.status).toBe("skipped");
    expect(planning.detail).toBe("Checking the search results took longer than a first look allows, so nothing was planned yet: a problem on our side, not your site.");
  });
});

describe("runOnboarding: stopped to change what it was started on (./stop-to-change.ts)", () => {
  it("asks once, after the searches are found and before planning, and stops there with nothing planned or drafted", async () => {
    const events: OnboardingEvent[] = [];
    const asked: string[] = [];
    const stillWanted = vi.fn(async () => {
      asked.push(phases(events).join(","));
      return false;
    });
    const result = await runOnboarding(richClient(0), WS, (e) => events.push(e), { firstDraft: "dispatch", stillWanted });
    expect(stillWanted).toHaveBeenCalledTimes(1);
    // Asked with the keyword phase settled: the stop it answers for was decided before that.
    expect(asked[0]).toContain("keywords:done");
    expect(plan).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(result.pendingDraft).toBeNull();
    const seen = phases(events);
    expect(seen.some((p) => p.startsWith("planning") || p.startsWith("drafting"))).toBe(false);
    expect(seen).not.toContain("ready");
  });

  it("plans and drafts as before when the run is still wanted", async () => {
    const result = await runOnboarding(richClient(0), WS, () => undefined, { firstDraft: "dispatch", stillWanted: async () => true });
    expect(plan).toHaveBeenCalledTimes(1);
    expect(result.pendingDraft).toMatchObject({ term: NEXT.term });
  });

  it("bounds the run's provider calls by the stop signal", async () => {
    const stop = new AbortController();
    let seen: AbortSignal | null = null;
    analyse.mockImplementation(async () => {
      seen = currentDeadline();
      return { keywordsFound: 94, layers: [] };
    });
    await runOnboarding(richClient(0), WS, () => undefined, { firstDraft: "dispatch", stop: stop.signal, stillWanted: async () => false });
    expect(seen).not.toBeNull();
    stop.abort();
    expect(seen!.aborted).toBe(true);
  });
});

describe("resuming unfinished setup", () => {
  const recover = (stage: Recovery["stage"]): Recovery => ({
    stage,
    source: {
      id: "source", workspace_id: WS.id, status: "partial", started_at: "", updated_at: "", finished_at: "",
      keywords_found: 20, error: null, article_id: null, planned: stage === "drafting" ? [FIRST] : [],
      phases: [{ phase: "scanning", status: "done" }, { phase: "pages", status: "done" }],
    },
  });
  const resume = (stage: Recovery["stage"], existing = 0) => runOnboarding(richClient(existing), WS, () => undefined,
    { firstDraft: "dispatch", recovery: recover(stage) });

  it("retries discovery without retraining a saved voice or rechecking pages", async () => {
    await resume("keywords");
    expect(analyse).toHaveBeenCalledOnce();
    expect(assess).not.toHaveBeenCalled();
    expect(voice).not.toHaveBeenCalled();
  });

  it("continues after discovery and rechecks the topics", async () => {
    expect((await resume("planning")).pendingDraft?.term).toBe(FIRST.term);
    expect(plan).toHaveBeenCalledWith(expect.anything(), WS.id, expect.objectContaining({ previousRunId: "source" }));
    expect(analyse).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
  });

  it("drafts only the saved first topic and still respects the quota and existing article", async () => {
    queued.mockResolvedValue([FIRST]);
    expect((await resume("drafting")).pendingDraft?.term).toBe(FIRST.term);
    expect((await resume("drafting", 1)).pendingDraft).toBeNull();
    quota.mockResolvedValue({ limit: 1, used: 1, remaining: 0, reason: "no-plan" });
    expect((await resume("drafting")).pendingDraft).toBeNull();
    expect(analyse).not.toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
  });

  it("stops if the calendar was changed, even when another topic is available", async () => {
    queued.mockResolvedValue([SECOND]);
    await expect(resume("drafting")).rejects.toThrow("saved plan has changed");
    expect(plan).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
});
