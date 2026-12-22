import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { asUser, fakeDb, type FakeDb } from "@/lib/onboarding/__tests__/fake-runs-client";

let db: FakeDb;
let user: { id: string } | null;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => asUser(db, user), createServiceClient: () => db.client }));
const fetched = vi.hoisted(() => vi.fn());
vi.mock("@/lib/public-tools/safe-fetch", async () => ({
  ...(await vi.importActual<typeof import("@/lib/public-tools/safe-fetch")>("@/lib/public-tools/safe-fetch")),
  safeFetch: (...a: unknown[]) => fetched(...a),
}));

import { GET } from "../tool-result/route";

const ask = (id = "ws1") => GET(new NextRequest(`http://localhost/api/onboard/tool-result?workspaceId=${id}`));
const signup = (tool: string) => ({ account_id: "a1", source: "signup", level: "info", created_at: new Date().toISOString(), context: { tool } });

beforeEach(() => {
  fetched.mockReset();
  user = { id: "u1" };
  db = fakeDb({
    workspaces: [{ id: "ws1", account_id: "a1", domain: "acme.example" }, { id: "ws2", account_id: "a1", domain: "acme.example" }],
    account_members: [{ id: "m1", account_id: "a1", user_id: "u1" }],
    workspace_metrics: [{ workspace_id: "ws1", measured_on: "2026-12-22", referring_domains: 7, authority: 3 }],
    system_events: [signup("backlink-checker")],
  });
});

describe("GET /api/onboard/tool-result", () => {
  it("answers a member with the check their signup came for", async () => {
    expect(await (await ask()).json()).toMatchObject({ state: "ready", result: { headline: "7 sites link to acme.example" } });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("refuses a stranger and somebody signed out", async () => {
    user = { id: "u2" };
    expect((await ask()).status).toBe(403);
    user = null;
    expect((await ask()).status).toBe(401);
  });

  it("has nothing to say to a signup that used no tool", async () => {
    db.tables.system_events = [];
    expect(await (await ask()).json()).toEqual({ state: "none" });
  });

  it("stops fetching the site after ten asks", async () => {
    db.tables.system_events = [signup("website-metadata-checker")];
    fetched.mockRejectedValue(new Error("no answer"));
    for (let i = 0; i < 13; i++) await ask("ws2");
    expect(fetched).toHaveBeenCalledTimes(10);
  });
});
