import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/plan/__tests__/fake-postgrest";

// The month's free audit, seen from the button: the route counts it, and its
// refusal leaves no broken audit in the list.

const { canSpend, state } = vi.hoisted(() => ({ canSpend: vi.fn(), state: { db: null as unknown as { client: never } } }));
vi.mock("@/lib/billing/spend-gate", () => ({ canSpend }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.client }));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth: async () => ({ accountId: "acc", user: { id: "u", email: "o@client.example" } }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));

import { startDomainAudit } from "../audit";

const refusal = (reason: string) => ({ allowed: false, reason, quota: { reason: "no-plan" }, message: "Start the trial." });
const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
const audits = () => (state.db as unknown as FakeDb).rows("domain_audits");

beforeEach(() => {
  state.db = new FakeDb({ workspaces: [{ id: "ws", account_id: "acc", domain: "a.example" }] }) as never;
  canSpend.mockReset().mockResolvedValue(refusal("trial-required"));
});

describe("startDomainAudit without a plan", () => {
  it("starts the month's free one", async () => {
    answer(202, {});
    expect(await startDomainAudit("ws")).toMatchObject({ ok: true });
    expect(audits()).toHaveLength(1);
  });

  it("offers the trial once it is used, and keeps no failed row", async () => {
    answer(402, { error: "You have used your free site audit: 1 every 30 days.", reason: "free-limit" });
    expect(await startDomainAudit("ws")).toMatchObject({ ok: false, trial: true, error: expect.stringContaining("free site audit") });
    expect(audits()).toHaveLength(0);
  });

  it("does not offer a trial for a site that could not be read today", async () => {
    answer(402, { error: "We could not read your site.", reason: "free-tries" });
    expect(await startDomainAudit("ws")).toMatchObject({ ok: false, trial: false });
  });

  it("does not reach the route for a paused site", async () => {
    answer(202, {});
    canSpend.mockResolvedValue(refusal("paused"));
    expect(await startDomainAudit("ws")).toEqual({ ok: false, error: "Start the trial." });
    expect(fetch).not.toHaveBeenCalled();
  });
});
