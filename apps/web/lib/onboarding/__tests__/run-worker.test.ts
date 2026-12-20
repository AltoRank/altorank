import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeDb } from "./fake-runs-client";
import { executeRun, STOP_LOOK_MS } from "../run-worker";
import { STOPPED_TO_CHANGE } from "../stop-to-change";
import type { OnboardingEvent, OnboardingRunRow } from "../events";
import type { runOnboarding } from "../pipeline";

vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => { throw new Error("the test hands the worker its client"); } }));

const EVENTS: OnboardingEvent[] = [
  { phase: "scanning", status: "active" },
  { phase: "scanning", status: "done", detail: "Learned how your site writes." },
  { phase: "keywords", status: "active" },
  { phase: "keywords", status: "done", detail: "Found 94 keywords worth tracking.", keywordsFound: 94 },
  { phase: "planning", status: "active" },
  { phase: "planning", status: "done", detail: "Planned 2 articles.", planned: [{ term: "seo agent", date: "2026-09-07" }, { term: "seo tools", date: "2026-09-08" }] },
  { phase: "drafting", status: "active" },
];

const PENDING = { term: "seo agent", keywordId: "k1", selection: { reasons: ["r"], score: 1, difficulty: 10, volume: 100 } };

function db() {
  return fakeDb({
    onboarding_runs: [{ id: "r1", workspace_id: "ws1", account_id: "ag1", status: "running", phases: [], planned: [] }],
    workspaces: [{ id: "ws1", domain: "example.com", account_id: "ag1", language: "en", location_code: null, auto_generate_weekly_limit: 7 }],
  });
}

/** A pipeline that emits the fixed sequence and answers with `result`. */
const pipeline = (result: { pendingDraft: typeof PENDING | null }, extra: OnboardingEvent[] = []) =>
  vi.fn(async (_s, _w, emit) => {
    for (const e of [...EVENTS, ...extra]) emit(e);
    return { ...result, fanOutSettled: Promise.resolve() };
  }) as unknown as typeof runOnboarding;

let dispatch: ReturnType<typeof vi.fn>;
let announce: ReturnType<typeof vi.fn>;
beforeEach(() => {
  dispatch = vi.fn(() => ({ request: Promise.resolve(new Response("{}", { status: 200 })) }));
  announce = vi.fn(async () => "1 draft, emailed 1");
});

describe("executeRun", () => {
  it.each(["current", "newer", "other-site", "other-account", "late-article", "expired"])("checks recovery after the worker claim (%s)", async (variant) => {
    const d = db();
    const at = Date.now();
    d.tables.onboarding_runs[0].started_at = new Date(at).toISOString();
    const previous = {
      id: "previous", workspace_id: variant === "other-site" ? "ws2" : "ws1",
      account_id: variant === "other-account" ? "ag2" : "ag1", status: "partial",
      phases: [{ phase: "planning", status: "skipped", cause: "provider" }],
      started_at: new Date(at - 4 * 86400000).toISOString(),
      finished_at: new Date(at - (variant === "expired" ? 4 * 86400000 : 3600000)).toISOString(),
    };
    d.tables.onboarding_runs.push(previous);
    if (variant === "newer") d.tables.onboarding_runs.push({ ...previous, id: "later", started_at: new Date(at - 1800000).toISOString() });
    if (variant === "late-article") d.tables.articles.push({ workspace_id: "ws1", status: "review", id: "saved" });
    const run = pipeline({ pendingDraft: PENDING });
    const result = await executeRun("r1", { previousId: "previous", supabase: d.client, run, dispatch: dispatch as never, canDispatch: () => true });
    await result.keepAlive;
    if (variant === "current") {
      expect(run).toHaveBeenCalledWith(d.client, expect.anything(), expect.anything(),
        expect.objectContaining({ recovery: { source: previous, stage: "planning" } }));
      expect(dispatch).toHaveBeenCalledOnce();
    } else {
      expect(run).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    }
  });

  it("claims the row and persists every phase before dispatching the draft, then leaves it running", async () => {
    const d = db();
    const run = pipeline({ pendingDraft: PENDING }, [{ phase: "drafting", status: "active", detail: 'Writing "seo agent" now.' }]);
    const r = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    await r.keepAlive;

    expect(r.outcome).toBe("awaiting-draft");
    expect(run).toHaveBeenCalledWith(d.client, expect.objectContaining({ id: "ws1", domain: "example.com" }), expect.any(Function), expect.objectContaining({ firstDraft: "dispatch", runId: "r1", clock: expect.any(Object) }));
    const row = d.tables.onboarding_runs[0] as unknown as OnboardingRunRow;
    expect(row.status).toBe("running");
    expect(row.phases.map((p) => `${p.phase}:${p.status}`)).toEqual(["scanning:done", "keywords:done", "pages:pending", "planning:done", "drafting:active"]);
    expect(row.keywords_found).toBe(94);
    expect(row.planned).toHaveLength(2);
    // One write per event (the claim is separate), each in order.
    const phaseWrites = d.updates.filter((u) => u.table === "onboarding_runs" && "phases" in u.patch);
    expect(phaseWrites).toHaveLength(1 + EVENTS.length + 1);
    // The draft went out with the run id, after the last write.
    expect(dispatch).toHaveBeenCalledWith({ workspaceId: "ws1", runId: "r1", keyword: "seo agent", keywordId: "k1", selection: PENDING.selection });
    expect(dispatch.mock.invocationCallOrder[0]).toBeGreaterThan(0);
  });

  it("finishes the row itself when there is no draft to dispatch", async () => {
    const d = db();
    const run = pipeline({ pendingDraft: null }, [{ phase: "drafting", status: "skipped", detail: "No keyword clear enough to write to yet." }, { phase: "ready" }]);
    const r = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    expect(r.outcome).toBe("ran");
    expect(dispatch).not.toHaveBeenCalled();
    const row = d.tables.onboarding_runs[0] as unknown as OnboardingRunRow;
    expect(row.status).toBe("partial");
    expect(row.finished_at).not.toBeNull();
  });

  it("runs the draft inline when the install cannot self-invoke", async () => {
    const d = db();
    const run = pipeline({ pendingDraft: null }, [{ phase: "drafting", status: "done", detail: "Wrote 1,200 words.", article: { id: "a1", title: "T", keyword: "seo agent", wordCount: 1200, verdict: "clean" } }, { phase: "ready" }]);
    const r = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => false });
    expect(run).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.any(Function), expect.objectContaining({ firstDraft: "inline", runId: "r1" }));
    expect(r.outcome).toBe("ran");
    const row = d.tables.onboarding_runs[0] as unknown as OnboardingRunRow;
    expect(row.status).toBe("done");
    expect(row.article_id).toBe("a1");
  });

  it("a pipeline that throws marks the row error with the reason, keeping the phases so far", async () => {
    const d = db();
    const run = vi.fn(async (_s, _w, emit) => {
      emit(EVENTS[0]);
      emit(EVENTS[1]);
      throw new Error("Supabase unreachable");
    }) as unknown as typeof runOnboarding;
    const r = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    expect(r.outcome).toBe("failed");
    const row = d.tables.onboarding_runs[0] as unknown as OnboardingRunRow;
    expect(row.status).toBe("error");
    expect(row.error).toBe("Supabase unreachable");
    expect(row.phases[0]).toMatchObject({ phase: "scanning", status: "done" });
  });

  it("a draft request that never lands closes the run as a failed draft", async () => {
    const d = db();
    dispatch.mockReturnValue({ request: Promise.reject(new Error("ECONNREFUSED")) });
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    await r.keepAlive;
    const row = d.tables.onboarding_runs[0] as unknown as OnboardingRunRow;
    expect(row.status).toBe("partial");
    expect(row.phases.find((p) => p.phase === "drafting")).toEqual({ phase: "drafting", status: "failed", detail: "The draft could not be started: ECONNREFUSED" });
  });

  it("a draft request the route refused closes the run too, unless the route already settled it", async () => {
    const d = db();
    dispatch.mockReturnValue({ request: Promise.resolve(new Response("{}", { status: 404 })) });
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    await r.keepAlive;
    expect(d.tables.onboarding_runs[0]).toMatchObject({ status: "partial" });

    // The route's own 500 has already stamped the row; the late guard is a no-op.
    const d2 = db();
    dispatch.mockReturnValue({
      request: (async () => {
        Object.assign(d2.tables.onboarding_runs[0], { status: "partial", phases: [{ phase: "drafting", status: "failed", detail: "Model timed out." }] });
        return new Response("{}", { status: 500 });
      })(),
    });
    const r2 = await executeRun("r1", { supabase: d2.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    await r2.keepAlive;
    expect((d2.tables.onboarding_runs[0] as unknown as OnboardingRunRow).phases[0]).toMatchObject({ detail: "Model timed out." });
  });

  it("a second worker for the same run finds it claimed and leaves", async () => {
    const d = db();
    const run = pipeline({ pendingDraft: PENDING });
    await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    const again = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    expect(again.outcome).toBe("already-running");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("answers not-found and already-finished without running anything", async () => {
    const d = fakeDb({ onboarding_runs: [{ id: "r1", workspace_id: "ws1", status: "done", phases: [], planned: [] }] });
    const run = pipeline({ pendingDraft: null });
    expect((await executeRun("nope", { supabase: d.client, run, announce: announce as never })).outcome).toBe("not-found");
    expect((await executeRun("r1", { supabase: d.client, run, announce: announce as never })).outcome).toBe("already-finished");
    expect(run).not.toHaveBeenCalled();
  });

  it("a run whose workspace is gone is closed as an error", async () => {
    const d = fakeDb({ onboarding_runs: [{ id: "r1", workspace_id: "ws-gone", status: "running", phases: [], planned: [] }] });
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: null }), canDispatch: () => true, announce: announce as never });
    expect(r.outcome).toBe("failed");
    expect(d.tables.onboarding_runs[0]).toMatchObject({ status: "error", error: "The workspace no longer exists." });
  });
});

/**
 * Who tells the account about what a run wrote. Before any of this, nothing on
 * the signup path sent anything at all - a real signup finished the wizard,
 * got seven drafts inside the hour, and was never told any of it. A draft the
 * worker writes itself is announced from here; a dispatched one by the draft
 * route, when it lands.
 */
describe("executeRun: announcing the batch", () => {
  /**
   * A dispatched draft is announced by the draft route, the moment it stamps
   * the row ready (app/api/internal/draft). The worker used to announce it
   * from `keepAlive`, waiting on the draft request inside its own mostly
   * spent budget; when the platform cut it off, the email waited for the
   * cron's sweep, 42 minutes after the draft existed (2026-09-22).
   */
  it("leaves a dispatched draft's email to the route that marks it ready", async () => {
    const d = db();
    let firstDraftLanded = false;
    dispatch.mockReturnValue({
      request: Promise.resolve().then(() => {
        firstDraftLanded = true;
        return new Response("{}", { status: 200 });
      }),
    });
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, canDispatch: () => true, announce: announce as never });
    await r.keepAlive;
    expect(firstDraftLanded).toBe(true);
    expect(announce).not.toHaveBeenCalled();
  });

  it("announces the run that wrote its draft inline too", async () => {
    const d = db();
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: null }), dispatch: dispatch as never, canDispatch: () => false, announce: announce as never });
    await r.keepAlive;
    expect(announce).toHaveBeenCalledTimes(1);
  });

  /** Six drafts that did land are still news, even when the seventh never started. */
  it("announces what the fan-out wrote even when the first draft could not be dispatched", async () => {
    const d = db();
    dispatch.mockReturnValue({ skipped: "no-secret" });
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, canDispatch: () => true, announce: announce as never });
    expect(r.outcome).toBe("failed");
    await r.keepAlive;
    expect(announce).toHaveBeenCalledTimes(1);
  });

  /** A mail problem must never surface as a failed onboarding run. */
  it("does not let the email break the run", async () => {
    const d = db();
    announce.mockRejectedValue(new Error("Resend is down"));
    const r = await executeRun("r1", { supabase: d.client, run: pipeline({ pendingDraft: PENDING }), dispatch: dispatch as never, canDispatch: () => true, announce: announce as never });
    await expect(r.keepAlive).resolves.toBeUndefined();
  });
});

describe("executeRun: stopped to change what it was started on (../stop-to-change.ts)", () => {
  type Opts = { stillWanted: () => Promise<boolean>; stop: AbortSignal };

  it("answers stillWanted from its row, after its own writes have landed", async () => {
    const d = db();
    const answers: boolean[] = [];
    let flushedFirst = false;
    const run = vi.fn(async (_s, _w, emit, opts: Opts) => {
      for (const e of EVENTS.slice(0, 4)) emit(e);
      answers.push(await opts.stillWanted());
      // The look came after "the searches are found" reached the row.
      flushedFirst = (d.tables.onboarding_runs[0].phases as { phase: string; status: string }[]).some((p) => p.phase === "keywords" && p.status === "done");
      // The owner stops it.
      Object.assign(d.tables.onboarding_runs[0], { status: "error", error: STOPPED_TO_CHANGE });
      answers.push(await opts.stillWanted());
      expect(opts.stop.aborted).toBe(true);
      return { pendingDraft: null, fanOutSettled: Promise.resolve() };
    }) as unknown as typeof runOnboarding;
    const r = await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
    expect(answers).toEqual([true, false]);
    expect(flushedFirst).toBe(true);
    expect(r.outcome).toBe("ran");
    // The stop's reason stands: finish() leaves a row it no longer owns.
    expect(d.tables.onboarding_runs[0]).toMatchObject({ status: "error", error: STOPPED_TO_CHANGE });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("aborts the run's calls within one look once the row is closed under it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const d = db();
      let signal: AbortSignal | null = null;
      const run = vi.fn(async (_s, _w, _emit, opts: Opts) => {
        signal = opts.stop;
        await vi.advanceTimersByTimeAsync(STOP_LOOK_MS);
        expect(opts.stop.aborted).toBe(false);
        Object.assign(d.tables.onboarding_runs[0], { status: "error", error: STOPPED_TO_CHANGE });
        await vi.advanceTimersByTimeAsync(STOP_LOOK_MS);
        return { pendingDraft: null, fanOutSettled: Promise.resolve() };
      }) as unknown as typeof runOnboarding;
      await executeRun("r1", { supabase: d.client, run, dispatch: dispatch as never, announce: announce as never, canDispatch: () => true });
      expect(signal!.aborted).toBe(true);
      // And stops looking once the pipeline has returned.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
