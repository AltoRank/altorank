import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Solo plan: what it includes, what it stops at, and that the other plans,
// a self-hosted install and an operator are not held to any of it. The
// database's count is take_spend_door's (supabase/tests/116_spend_doors.rls.sql);
// here the same limits hold in memory.

const getQuota = vi.hoisted(() => vi.fn());
vi.mock("../quota", async (original) => ({ ...(await original<object>()), getQuota }));
vi.mock("../default-spend", () => ({ spendClient: () => null, recordSpendByDefault: vi.fn() }));

import { fakeSupabase, type Row } from "@/lib/agent/__tests__/fake-supabase";
import { addPrompts, setTracking } from "@/lib/geo/setup";
import { selectTrackedKeywords } from "@/lib/seo/tracked-keywords";
import { siteNotCovered } from "../covered-sites";
import { forecastWorkspace } from "../forecast";
import { monthWindowSeconds, planUseRefusal, takePlanUse } from "../plan-uses";
import { geoQuestionCap, trackedKeywordCap } from "../plan-volumes";
import { OVERAGE_CENTS } from "../quota";
import { canSpend } from "../spend-gate";
import { resetDoorMemory } from "../spend-doors";
import { PLAN_WORKSPACE_LIMITS, workspaceLimitMessage } from "../workspaces";

const onPlan = (plan: string) => ({ reason: "plan", plan, limit: 10, used: 0, remaining: 10 }) as never;
const who = { accountId: "acc", workspaceId: "w1" };
const at = (iso: string) => ({ now: () => Date.parse(iso) });

beforeEach(() => {
  resetDoorMemory();
  getQuota.mockReset().mockResolvedValue(onPlan("solo"));
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("what Solo includes", () => {
  it("is one site, and says so in the singular", () => {
    expect(PLAN_WORKSPACE_LIMITS.solo).toBe(1);
    expect(workspaceLimitMessage({ limit: 1, used: 1, plan: "solo" } as never)).toContain("one workspace and it is in use");
    expect(workspaceLimitMessage({ limit: 1, used: 3, plan: "solo" } as never)).toContain("one workspace and 3 are in use");
  });

  it("caps keywords and questions; every other account keeps the product's own ceiling", () => {
    expect([trackedKeywordCap(onPlan("solo")), geoQuestionCap(onPlan("solo"))]).toEqual([50, 5]);
    for (const holder of [onPlan("starter"), onPlan("growth"), onPlan("scale"), { reason: "operator", plan: "solo" }, { reason: "self-host", plan: null }, null]) {
      expect([trackedKeywordCap(holder as never), geoQuestionCap(holder as never)]).toEqual([200, 25]);
    }
  });

  it("is what the operator's forecast counts", () => {
    const site = { id: "w", domain: "x.test", trackedKeywords: 200, autoGenerate: false, weeklyLimit: null, geoTracking: true, enabledPrompts: 20, needsFirstLook: false };
    const solo = forecastWorkspace({ ...site, plan: "solo" }).monthly;
    const managed = forecastWorkspace({ ...site, plan: "starter" }).monthly;
    expect(solo.serp).toBeCloseTo(managed.serp / 4, 6);
    expect(solo.geo).toBeCloseTo(managed.geo / 4, 6);
  });

  it("charges an extra article at its own rate", () => {
    expect(OVERAGE_CENTS).toMatchObject({ solo: 200, starter: 60, growth: 45 });
  });
});

describe("research runs and AI edits, by the month", () => {
  it.each([
    ["research", "solo", 5],
    ["research", "starter", 50],
    ["research", "growth", 200],
    ["ai-edit", "solo", 100],
    ["ai-edit", "starter", 500],
  ] as const)("%s on %s: %i, then a refusal", async (kind, plan, limit) => {
    const deps = at("2026-12-10T10:00:00Z");
    for (let i = 0; i < limit; i++) expect((await takePlanUse(kind, onPlan(plan), who, deps)).ok).toBe(true);
    expect(await takePlanUse(kind, onPlan(plan), who, deps)).toMatchObject({ ok: false, error: expect.stringContaining(`This month's ${limit} `) });
    // Counted for the account, whichever site it was pressed on; another account is apart.
    expect((await takePlanUse(kind, onPlan(plan), { ...who, workspaceId: "w2" }, deps)).ok).toBe(false);
    expect((await takePlanUse(kind, onPlan(plan), { ...who, accountId: "other" }, deps)).ok).toBe(true);
  });

  it("refills on the 1st, UTC", async () => {
    for (let i = 0; i < 5; i++) await takePlanUse("research", onPlan("solo"), who, at("2026-12-31T23:50:00Z"));
    expect((await takePlanUse("research", onPlan("solo"), who, at("2026-12-31T23:59:59Z"))).ok).toBe(false);
    expect((await takePlanUse("research", onPlan("solo"), who, at("2027-01-01T00:00:05Z"))).ok).toBe(true);
    expect(monthWindowSeconds(Date.parse("2027-01-01T00:00:00Z"))).toBe(1);
  });

  it("gives a use back when the work did not happen", async () => {
    for (let i = 0; i < 12; i++) {
      const use = await takePlanUse("research", onPlan("solo"), who);
      expect(use.ok).toBe(true);
      if (use.ok) await use.giveBack();
    }
  });

  it.each([{ reason: "self-host", plan: null }, { reason: "operator", plan: "solo" }, { reason: "plan", plan: "scale" }])("never counts %o", async (holder) => {
    for (let i = 0; i < 20; i++) expect((await takePlanUse("research", holder as never, who)).ok).toBe(true);
  });

  it("names the number, the refill date and the plan with more", () => {
    const now = Date.parse("2026-12-10T10:00:00Z");
    expect(planUseRefusal("research", "solo", now)).toBe("This month's 5 keyword research runs on Solo are used. They refill on Jan 1. Managed includes 50.");
    expect(planUseRefusal("ai-edit", "starter", now)).toContain("Agency includes 2,000.");
    expect(planUseRefusal("ai-edit", "growth", now)).toContain("hello@altorank.co");
  });
});

describe("an account that comes down to Solo with more than it includes", () => {
  const site = (id: string, day: number, over: Row = {}): Row => ({ id, account_id: "acc", status: "active", created_at: `2026-0${day}-01`, paused_until: null, ...over });
  const db = (rows: Row[], more: Record<string, Row[]> = {}) => fakeSupabase({ workspaces: rows, ...more }) as never;

  it("goes on with its oldest site, and says why the others stopped", async () => {
    const sites = db([site("w2", 2), site("w1", 1), site("w3", 3)]);
    expect(await siteNotCovered(sites, onPlan("solo"), who)).toBeNull();
    expect(await siteNotCovered(sites, onPlan("solo"), { ...who, workspaceId: "w2" })).toMatch(/Solo covers one site.*stays here to read and edit/);
    expect(await siteNotCovered(sites, onPlan("starter"), { ...who, workspaceId: "w3" })).toBeNull();
    expect(await siteNotCovered(sites, { reason: "operator", plan: "solo" }, { ...who, workspaceId: "w3" })).toBeNull();
  });

  it("hands the place to the next site when the owner pauses the first", async () => {
    const sites = db([site("w1", 1, { status: "paused" }), site("w2", 2), site("w3", 3)]);
    expect(await siteNotCovered(sites, onPlan("solo"), { ...who, workspaceId: "w2" })).toBeNull();
    expect(await siteNotCovered(sites, onPlan("solo"), { ...who, workspaceId: "w3" })).not.toBeNull();
  });

  it("refuses to spend on a site outside the plan, and not on the covered one", async () => {
    const sites = db([site("w1", 1), site("w2", 2)]);
    const ask = (workspaceId: string) => canSpend(sites, "acc", { userEmail: null, workspaceId, action: "scheduled-work" });
    expect(await ask("w1")).toMatchObject({ allowed: true });
    expect(await ask("w2")).toMatchObject({ allowed: false, reason: "site-not-covered", message: expect.stringContaining("one site") });
    getQuota.mockResolvedValue(onPlan("starter"));
    expect(await ask("w2")).toMatchObject({ allowed: true });
  });

  it("keeps every keyword and ranks 50, published terms first", async () => {
    const keywords = Array.from({ length: 120 }, (_, i): Row => ({ id: `k${i}`, workspace_id: "w1", term: `term ${i}`, status: i >= 110 ? "shipped" : "planned", source: null, created_at: `2026-01-01T00:${String(59 - Math.floor(i / 2)).padStart(2, "0")}:00Z` }));
    const sites = db([site("w1", 1)], { keywords, articles: [] });
    const { keywords: ranked } = await selectTrackedKeywords(sites, "w1", 50);
    expect(ranked).toHaveLength(50);
    expect(ranked.slice(0, 10).every((k) => (k.status as string) === "shipped")).toBe(true);
    expect((await selectTrackedKeywords(sites, "w1")).keywords).toHaveLength(120);
  });

  it("adds no question past five, and says the number", async () => {
    const prompts = Array.from({ length: 5 }, (_, i): Row => ({ id: `p${i}`, workspace_id: "w1", prompt: `question ${i}` }));
    const sites = db([site("w1", 1)], { geo_prompts: prompts });
    const res = await addPrompts(sites, "acc", "w1", ["what is the best running shoe for flat feet"], null);
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("Up to 5 questions a site on your plan") });
  });

  it("does not switch weekly questions on for a site outside the plan", async () => {
    const sites = db([site("w1", 1), site("w2", 2)]);
    expect(await setTracking(sites, "acc", "w2", true, null)).toMatchObject({ ok: false, error: expect.stringContaining("one site") });
  });
});
