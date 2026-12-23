/**
 * The nightly jobs pass over free accounts nobody has opened for a month, and
 * keep working for everyone else (lib/accounts/visits.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/plan/__tests__/fake-postgrest";

const { google, bing, refreshed, state } = vi.hoisted(() => ({
  google: vi.fn(), bing: vi.fn(), refreshed: [] as string[],
  state: { db: null as unknown as { client: never }, idle: new Set<string>() },
}));
vi.mock("@/lib/cron-auth", () => ({ isAuthorizedCron: () => true }));
vi.mock("@/lib/observability/cron", () => ({ observedCron: (_name: string, fn: unknown) => fn }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => state.db.client }));
vi.mock("@/lib/accounts/visits", () => ({
  idleFreeAccounts: async (_db: unknown, ids: string[]) => new Set(ids.filter((id) => state.idle.has(id))),
}));
vi.mock("@/lib/google/sync", () => ({ syncDates: () => ["2026-12-22"], syncWorkspaceAnalytics: google }));
vi.mock("@/lib/bing/sync", () => ({ syncBingWorkspace: bing }));
vi.mock("@/lib/onboarding/run-store", () => ({ reapStaleRuns: async () => ({ reaped: 0, runIds: [] }) }));
vi.mock("@/lib/onboarding/provider-retry", () => ({ retryProviderDownRuns: async () => [] }));
vi.mock("@/lib/onboarding/left-setup", () => ({ startLeftSetups: async () => [] }));
vi.mock("@/lib/onboarding/plan", () => ({ monthlyTarget: () => 0, schedulePlan: async () => [] }));
vi.mock("@/lib/seo/recommendations", () => ({ recommendKeywords: async () => [], pickNextKeyword: () => null }));
vi.mock("@/lib/audit/profile-refresh", async (original) => ({
  ...(await original<object>()),
  refreshTopicalProfile: async (_db: unknown, id: string) => { refreshed.push(id); return { status: "refreshed" }; },
}));

const analytics = await import("../analytics/route");
const analyze = await import("../analyze/route");
const request = () => new Request("http://localhost/api/cron");

beforeEach(() => {
  google.mockReset().mockResolvedValue({ gsc: 1, ga4: 0 });
  bing.mockReset().mockResolvedValue({ rows: 1 });
  refreshed.length = 0;
  state.idle = new Set(["idle"]);
});

describe("cron/analytics", () => {
  it("syncs neither Google nor Bing for an idle free account", async () => {
    const row = (id: string, integration: string, account: string) => ({
      id, integration_id: integration, tokens: { encrypted: "x" }, needs_reconnect: false, workspace: { id: `ws-${account}`, domain: "a.example", account_id: account },
    });
    state.db = new FakeDb({
      workspace_integrations: [row("1", "gsc", "idle"), row("2", "gsc", "here"), row("3", "bing", "idle"), row("4", "bing", "here")],
    }) as never;
    const body = await (await analytics.GET(request())).json();
    expect(google.mock.calls.map((c) => c[1].id)).toEqual(["2"]);
    expect(bing.mock.calls.map((c) => c[1].id)).toEqual(["4"]);
    expect(body).toMatchObject({ success: true, idleAccounts: 1 });
  });
});

describe("cron/analyze's profile refresh", () => {
  const site = (n: number, account: string) => ({
    id: `s${String(n).padStart(3, "0")}`, account_id: account, domain: `s${n}.example`, status: "active", auto_generate: false,
    first_analysed_at: "2026-01-01", built: null, "topical_profile->>builtAt": null,
  });

  it("reaches the sites behind a whole page of idle ones", async () => {
    state.db = new FakeDb({ workspaces: [...Array.from({ length: 60 }, (_, i) => site(i, "idle")), site(70, "here"), site(71, "here")] }) as never;
    await analyze.GET(request());
    expect(refreshed).toEqual(["s070", "s071"]);
  });

  it("still refreshes no more than a night's three", async () => {
    state.db = new FakeDb({ workspaces: Array.from({ length: 10 }, (_, i) => site(i, "here")) }) as never;
    await analyze.GET(request());
    expect(refreshed).toHaveLength(3);
  });
});
