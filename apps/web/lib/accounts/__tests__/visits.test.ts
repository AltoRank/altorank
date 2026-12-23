import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/plan/__tests__/fake-postgrest";

const { getQuota, catchUp } = vi.hoisted(() => ({ getQuota: vi.fn(), catchUp: vi.fn() }));
vi.mock("@/lib/billing/quota", () => ({ getQuota }));
vi.mock("@/lib/google/sync", () => ({ catchUpAnalytics: catchUp }));

import { idleFreeAccounts, recordVisit, visited } from "../visits";

const NOW = new Date("2026-12-23T10:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  getQuota.mockImplementation(async (_db: unknown, id: string) => ({ reason: id.startsWith("paid") ? "plan" : "no-plan" }));
});

describe("recordVisit", () => {
  it("starts a row, then moves it once a day", async () => {
    const db = new FakeDb();
    expect(await recordVisit(db.client, "a", NOW)).toBeNull();
    expect(db.rows("account_visits")).toMatchObject([{ account_id: "a", last_at: NOW.toISOString() }]);
    expect(await recordVisit(db.client, "a", new Date("2026-12-23T23:00:00Z"))).toBeNull();
    expect(db.updates).toHaveLength(0);
    expect(await recordVisit(db.client, "a", new Date("2026-12-24T01:00:00Z"))).toBe(NOW.toISOString());
  });

  it("tells only one of two loads at once that it was the return", async () => {
    const db = new FakeDb({ account_visits: [{ account_id: "a", last_at: ago(40) }] });
    const both = await Promise.all([recordVisit(db.client, "a", NOW), recordVisit(db.client, "a", new Date(NOW.getTime() + 5))]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });
});

describe("idleFreeAccounts", () => {
  it("names the free accounts nobody has used for 30 days, and no others", async () => {
    const db = new FakeDb({
      account_visits: [
        { account_id: "gone", last_at: ago(31) },
        { account_id: "here", last_at: ago(29) },
        { account_id: "paid", last_at: ago(90) },
        { account_id: "by-key", last_at: ago(90) },
      ],
      api_keys: [{ id: "k", account_id: "by-key", last_used_at: ago(2) }, { id: "old", account_id: "gone", last_used_at: ago(60) }],
    });
    // "new" has no row yet.
    expect([...(await idleFreeAccounts(db.client, ["gone", "here", "paid", "by-key", "new", "gone"], NOW))]).toEqual(["gone"]);
  });

  it("calls nobody idle when it cannot tell", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = { from: () => ({ select: () => ({ in: () => ({ lt: async () => ({ data: null, error: { message: "no table" } }) }) }) }) } as never;
    expect((await idleFreeAccounts(failing, ["a"], NOW)).size).toBe(0);
    warn.mockRestore();
  });
});

describe("visited", () => {
  const seed = (days: number) => new FakeDb({
    account_visits: [{ account_id: "a", last_at: ago(days) }],
    workspaces: [{ id: "w1", account_id: "a" }, { id: "w2", account_id: "a" }, { id: "x", account_id: "b" }],
  });

  it("fetches the missed days of every site after a month away, once", async () => {
    const db = seed(45);
    await visited(db.client, "a", NOW);
    await visited(db.client, "a", NOW);
    expect(catchUp.mock.calls.map((c) => c[1])).toEqual(["w1", "w2"]);
  });

  it("fetches nothing for someone who was here last week", async () => {
    await visited(seed(7).client, "a", NOW);
    expect(catchUp).not.toHaveBeenCalled();
  });
});
