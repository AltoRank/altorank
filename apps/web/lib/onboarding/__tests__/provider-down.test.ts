import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/observability/record", () => ({ recordEvent: vi.fn(async () => undefined) }));
vi.mock("../run-dispatch", () => ({ dispatchWorker: vi.fn(async () => undefined) }));
const recordRunStarted = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
vi.mock("../step-events", () => ({ recordRunStarted: (...a: unknown[]) => recordRunStarted(...a) }));

import { initialOnboardingState, providerDown, reduceOnboarding, stateFromRun, type OnboardingRunRow } from "../events";
import { asksForCard, setupEnding } from "../setup-retry";
import { retryProviderDownRuns, PROVIDER_RETRY_AFTER_MS, PROVIDER_RETRY_WITHIN_MS } from "../provider-retry";
import { providerRetryWindowOpen } from "../provider-retry-window";
import { setupFailedFacts } from "../run-store";
import { renderSetupFailed } from "@/lib/email/lifecycle";

// A provider outage gets its own honest ending (UX audit 2026-10-12, #16):
// ours, not the site's, no paid retry button, no card, and an overnight
// retry that the spend gate bounds to once.

const NOW = Date.parse("2026-10-13T02:00:00.000Z");
const FINISHED = new Date(NOW - PROVIDER_RETRY_AFTER_MS - 60_000).toISOString();
const row = (over: Partial<OnboardingRunRow> = {}): OnboardingRunRow & { account_id: string } => ({
  id: "r1",
  workspace_id: "ws1",
  account_id: "acc1",
  status: "partial",
  phases: [
    { phase: "scanning", status: "done" },
    { phase: "keywords", status: "failed", cause: "provider", detail: "Our search-data provider did not answer, so no search was checked yet. That is a problem on our side, not your site." },
    { phase: "planning", status: "skipped", detail: "No keyword clear enough to plan yet." },
    { phase: "drafting", status: "skipped" },
  ],
  planned: [],
  keywords_found: 0,
  article_id: null,
  error: null,
  empty_pool: null,
  started_at: FINISHED,
  updated_at: FINISHED,
  finished_at: FINISHED,
  ...over,
});
const GATED = { hasArticle: false, writing: false, setupAllowed: true, firstAttempted: false };

// A proposal made because the provider answered nothing is both: a topic
// the owner can start now, and an outage the sweep still owes a look.
const PLAIN = { term: "garden office cost", angle: "What a garden office costs", why: "Its readers ask this first.", checked: false };
const UNANSWERED = { ...PLAIN, unanswered: true };
const proposed = (proposal: { term: string; angle: string; why: string; checked: boolean; unanswered?: boolean } = UNANSWERED) => row({
  phases: [
    { phase: "scanning", status: "done" },
    { phase: "keywords", status: "done" },
    { phase: "planning", status: "skipped", cause: "needs_owner_input", proposal },
    { phase: "drafting", status: "skipped" },
  ],
});

describe("a provider outage, as the screen decides it", () => {
  it("is read from the row's phases and from a pool left pending on provider errors", () => {
    expect(providerDown(stateFromRun(row(), null))).toBe(true);
    expect(providerDown({ emptyPool: { stage: "qualification", cause: null, keywords: 9, qualified: 0, rejected: {}, pending: { provider_error: 9 }, summary: "" } })).toBe(true);
    expect(providerDown(stateFromRun(row({ phases: [{ phase: "keywords", status: "failed", detail: "x" }] }), null))).toBe(false);
  });

  it("is not one failed results page among many judged: only a pool mostly left unanswered", () => {
    const pool = (pending: Record<string, number>, rejected: Record<string, number>, qualified = 0) =>
      ({ emptyPool: { stage: "qualification" as const, cause: null, keywords: 40, qualified, rejected, pending, summary: "" } });
    expect(providerDown(pool({ provider_error: 1 }, { too_hard: 30 }))).toBe(false);
    expect(providerDown(pool({ provider_error: 30 }, { too_hard: 2 }))).toBe(true);
    expect(providerDown(pool({}, { too_hard: 2 }))).toBe(false);
  });

  it("is carried by the reducer, and cleared by a later event that does not repeat it", () => {
    let s = reduceOnboarding(initialOnboardingState(), { phase: "keywords", status: "failed", cause: "provider", detail: "x" });
    expect(s.steps.find((x) => x.phase === "keywords")?.cause).toBe("provider");
    s = reduceOnboarding(s, { phase: "keywords", status: "done", detail: "y" });
    expect(s.steps.find((x) => x.phase === "keywords")?.cause).toBeUndefined();
  });

  it("ends on its own ending, ahead of the retry: no retry button, no card", () => {
    const ending = setupEnding(stateFromRun(row(), null), GATED);
    expect(ending).toBe("provider-down");
    expect(asksForCard(ending)).toBe(false);
    // An article, or one being written, still wins.
    expect(setupEnding(stateFromRun(row(), null), { ...GATED, hasArticle: true })).toBe("article");
  });

  it("shows the proposal, not the outage, when the provider answered nothing and a topic could still be proposed", () => {
    const state = stateFromRun(proposed(), null);
    expect(providerDown(state)).toBe(true);
    expect(setupEnding(state, GATED)).toBe("proposal");
    // Once the one article was attempted, the proposal is closed and no overnight promise replaces it.
    expect(setupEnding(state, { ...GATED, firstAttempted: true })).not.toMatch(/proposal|provider-down|recovering/);
    // A proposal the owner alone can settle is no outage.
    expect(providerDown(stateFromRun(proposed(PLAIN), null))).toBe(false);
  });

  it("promises the overnight retry only when the sweep will run it; otherwise the ordinary endings, with a way forward", () => {
    // Past the sweep's window (day four): the retry button, bounded by the gate.
    expect(setupEnding(stateFromRun(row(), null), { ...GATED, providerRetryOpen: false })).toBe("retry");
    // The spend gate would refuse the sweep: no promise, and the ordinary
    // ending for an account whose first article was attempted.
    expect(setupEnding(stateFromRun(row(), null), { ...GATED, setupAllowed: false, firstAttempted: true })).toBe("first-failed");
  });

  it("keeps the window to a night before the sweep ages a run out", () => {
    expect(providerRetryWindowOpen(new Date(NOW - 60_000).toISOString(), NOW)).toBe(true);
    expect(providerRetryWindowOpen(new Date(NOW - PROVIDER_RETRY_WITHIN_MS + 2 * 24 * 60 * 60_000).toISOString(), NOW)).toBe(true);
    expect(providerRetryWindowOpen(new Date(NOW - PROVIDER_RETRY_WITHIN_MS + 60 * 60_000).toISOString(), NOW)).toBe(false);
    expect(providerRetryWindowOpen(new Date(NOW - 4 * 24 * 60 * 60_000).toISOString(), NOW)).toBe(false);
    expect(providerRetryWindowOpen(null, NOW)).toBe(true);
  });

  it("the email says it is ours, promises the retry only when it will run, and offers no 'try again'", () => {
    const facts = setupFailedFacts("partial", row().phases);
    expect(facts.provider).toBe(true);
    const promised = renderSetupFailed({ domain: "acme-shop.example", ...facts, retryTonight: true });
    expect(promised.html).toContain("problem on our side, not with acme-shop.example");
    expect(promised.html).toContain("We try again automatically");
    expect(promised.html).toContain("If draft emails are on");
    expect(promised.html).not.toMatch(/Try again now|>Try again</);
    const notPromised = renderSetupFailed({ domain: "acme-shop.example", ...facts, retryTonight: false });
    expect(notPromised.html).not.toContain("We try again");
  });
});

describe("the overnight retry", () => {
  /** Just enough of the client for the sweep's reads. */
  function client(rows: ReturnType<typeof row>[], opts: { latest?: string; articles?: number | null; articleError?: boolean } = {}) {
    const chain = (result: unknown) => {
      const c: Record<string, unknown> = {};
      for (const k of ["select", "eq", "neq", "lte", "gte", "order", "limit", "range", "in"]) c[k] = () => c;
      c.maybeSingle = async () => result;
      c.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      return c;
    };
    let runsCalls = 0;
    return {
      from(table: string) {
        if (table === "onboarding_runs") {
          runsCalls += 1;
          return runsCalls === 1 ? chain({ data: rows, error: null }) : chain({ data: { id: opts.latest ?? rows[0]?.id } });
        }
        if (table === "articles") return chain({ count: opts.articles === undefined ? 0 : opts.articles, error: opts.articleError ? { message: "offline" } : null });
        return chain({ data: null });
      },
    } as never;
  }

  it.each([{ articles: null }, { articleError: true }])("skips an unreadable draft count (%o)", async (opts) => {
    const start = vi.fn();
    const dispatch = vi.fn();
    const result = await retryProviderDownRuns(client([row()], opts), NOW, { allowed: async () => true, start, dispatch });
    expect(result).toEqual([{ workspaceId: "ws1", skipped: "could not verify articles" }]);
    expect(start).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { change: { articles: 1 }, reason: "has an article" },
    { change: { latest: "new" }, reason: "newer run" },
    { change: { articleError: true }, reason: "could not verify articles" },
  ])("rechecks before spending when state changes to $reason", async ({ change, reason }) => {
    const site = { articles: 0 };
    const dispatch = vi.fn();
    const result = await retryProviderDownRuns(client([row()], site), NOW, {
      allowed: async () => true,
      start: async (_db, _workspace, _now, opts) => {
        Object.assign(site, change);
        const refused = await opts?.mayCreate?.();
        return refused ? { refused } : { created: true, runId: "duplicate" };
      },
      dispatch,
    });
    expect(result).toEqual([{ workspaceId: "ws1", skipped: reason }]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("starts one run for a provider-down first look the gate allows, and dispatches it", async () => {
    const start = vi.fn(async () => ({ runId: "r2", created: true }));
    const dispatch = vi.fn(async () => undefined);
    const out = await retryProviderDownRuns(client([row()]), NOW, { allowed: async () => true, start: start as never, dispatch });
    expect(out).toEqual([{ workspaceId: "ws1", runId: "r2" }]);
    expect(dispatch).toHaveBeenCalledWith("r2", "r1");
    // The funnel says this run was the overnight retry, not the person (onboarding.step).
    expect(recordRunStarted).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ workspaceId: "ws1", runId: "r2", userId: null, trigger: "provider_retry" }));
  });

  it("continues an interrupted plan or saved draft, while leaving decisions and refusals alone", async () => {
    const planned = [{ term: "first", date: "2026-10-13" }];
    const interrupted = row({ planned, phases: [{ phase: "planning", status: "done" }, { phase: "drafting", status: "failed" }] });
    const dispatch = vi.fn(async () => undefined);
    const start = vi.fn(async () => ({ runId: "retry", created: true as const }));
    const attempt = (r: ReturnType<typeof row>) => retryProviderDownRuns(client([r]), NOW, {
      allowed: async () => true, start, dispatch, balance: async () => null,
    });
    expect(setupEnding(stateFromRun(interrupted, null), GATED)).toBe("recovering");
    expect(asksForCard("recovering")).toBe(false);
    await attempt(interrupted);
    await attempt(row({ status: "error", error: "timeout", phases: [{ phase: "planning", status: "active" }] }));
    await attempt(row({ phases: [{ phase: "planning", cause: "needs_owner_input", status: "skipped" }] }));
    await attempt(row({ planned, phases: [{ phase: "planning", status: "done" }, { phase: "drafting", status: "skipped" }] }));
    await attempt(row({ article_id: "owed" }));
    expect(dispatch).toHaveBeenCalledTimes(2);
    // The one proposal the sweep does pick up: made because the provider answered nothing.
    await attempt(proposed());
    expect(dispatch).toHaveBeenCalledTimes(3);
    await attempt(proposed(PLAIN));
    expect(dispatch).toHaveBeenCalledTimes(3);
    const facts = { domain: "example.com", transient: false, line: "Failed", recovery: "drafting" as const, beforeTrial: true };
    expect(renderSetupFailed({ ...facts, retryTonight: true }).html).toContain("last saved step");
    const help = renderSetupFailed({ ...facts, retryTonight: false }).html;
    expect(help).toContain("reply with your website address");
    expect(help).not.toMatch(/overnight|Try again/);
  });

  it("starts nothing while the search-data balance is empty, and goes on when it is not or is unknown", async () => {
    // 2026-11-14: the retry ran into the empty balance it was retrying.
    const start = vi.fn(async () => ({ runId: "r2", created: true }));
    const deps = { allowed: async () => true, start: start as never, dispatch: vi.fn(async () => undefined) };
    expect(await retryProviderDownRuns(client([row()]), NOW, { ...deps, balance: async () => ({ balance: -0.04, low: true, empty: true }) })).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    expect(await retryProviderDownRuns(client([row()]), NOW, { ...deps, balance: async () => ({ balance: 4, low: true, empty: false }) })).toHaveLength(1);
    expect(await retryProviderDownRuns(client([row()]), NOW, { ...deps, balance: async () => null })).toHaveLength(1);
  });

  it("starts nothing the spend gate refuses, for a site with an article, or for a run that is not the site's latest", async () => {
    const start = vi.fn(async () => ({ runId: "r2", created: true }));
    expect(await retryProviderDownRuns(client([row()]), NOW, { allowed: async () => false, start: start as never, dispatch: vi.fn() })).toEqual([{ workspaceId: "ws1", skipped: "not allowed" }]);
    expect(await retryProviderDownRuns(client([row()], { articles: 1 }), NOW, { allowed: async () => true, start: start as never, dispatch: vi.fn() })).toEqual([{ workspaceId: "ws1", skipped: "has an article" }]);
    expect(await retryProviderDownRuns(client([row()], { latest: "r9" }), NOW, { allowed: async () => true, start: start as never, dispatch: vi.fn() })).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  it("finds a provider-down run behind a full page of other partial runs", async () => {
    // Fifty partial runs that are not outages, oldest first, then the one
    // that is: the old 30-row read never reached it.
    const others = Array.from({ length: 50 }, (_, i) => row({ id: `p${i}`, workspace_id: `wsp${i}`, phases: [{ phase: "keywords", status: "failed", detail: "Your site could not be read (timeout)." }] }));
    const target = row({ id: "r1", workspace_id: "ws1" });
    let page = 0;
    const chain = (result: unknown) => {
      const c: Record<string, unknown> = {};
      for (const k of ["select", "eq", "neq", "lte", "gte", "order", "limit", "in"]) c[k] = () => c;
      c.range = () => c;
      c.maybeSingle = async () => result;
      c.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      return c;
    };
    let runsCalls = 0;
    const db = {
      from(table: string) {
        if (table === "onboarding_runs") {
          runsCalls += 1;
          // The first two reads are the two pages; after that, the latest-run check.
          if (runsCalls <= 2) {
            const rows = page++ === 0 ? others : [target];
            return chain({ data: rows, error: null });
          }
          return chain({ data: { id: "r1" } });
        }
        if (table === "articles") return chain({ count: 0 });
        return chain({ data: null });
      },
    } as never;
    const start = vi.fn(async () => ({ runId: "r2", created: true }));
    const out = await retryProviderDownRuns(db, NOW, { allowed: async () => true, start: start as never, dispatch: vi.fn(async () => undefined) });
    expect(out).toEqual([{ workspaceId: "ws1", runId: "r2" }]);
  });

  it("leaves a run that fell short for any other reason alone", async () => {
    const start = vi.fn();
    const other = row({ phases: [{ phase: "keywords", status: "failed", detail: "Your site could not be read (timeout)." }] });
    expect(await retryProviderDownRuns(client([other]), NOW, { allowed: async () => true, start: start as never, dispatch: vi.fn() })).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });
});
