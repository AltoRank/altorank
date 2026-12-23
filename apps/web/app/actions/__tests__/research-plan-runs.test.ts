import { beforeEach, describe, expect, it, vi } from "vitest";

// Each research the drawer starts is one of the plan's runs for the month,
// whichever tab or chat turn started it. One that bought nothing is handed back.

const h = vi.hoisted(() => ({
  canSpend: vi.fn(),
  find: vi.fn(),
  generate: vi.fn(),
  chat: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "gte"]) q[m] = () => q;
  q.limit = async () => ({ data: [], error: null });
  q.maybeSingle = async () => ({ data: null, error: null });
  q.then = (resolve: (v: unknown) => void) => resolve({ data: [], count: 0, error: null });
  return { createClient: async () => ({ from: () => q }), createServiceClient: () => ({ from: () => q }) };
});
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth: async () => ({ user: { id: "u1", email: "o@site.example" }, accountId: "acc", role: "owner" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/billing/spend-gate", async (real) => ({ ...(await real<object>()), canSpend: h.canSpend }));
vi.mock("@/lib/billing/default-spend", () => ({ spendClient: () => null, recordSpendByDefault: vi.fn() }));
vi.mock("@/lib/keyword-research/pipeline", async (real) => ({
  ...(await real<object>()),
  loadResearchWorkspace: async () => ({ id: "w1", domain: "site.example", profile: { competitors: [], audiences: [] } }),
  researchFind: h.find,
  researchGenerate: h.generate,
}));
vi.mock("@/lib/keyword-research/chat", () => ({ runResearchChat: h.chat }));
vi.mock("@/lib/keyword-research/availability", async (real) => ({ ...(await real<object>()), hasModelCredentials: () => true }));

import { resetDoorMemory } from "@/lib/billing/spend-doors";
import { chatResearch, runFind } from "../keyword-research";

const bought = { runId: "run-1", candidates: [], trace: [], funnel: {}, note: null };
const plan = (name: string) => h.canSpend.mockResolvedValue({ allowed: true, reason: "plan", quota: { reason: "plan", plan: name }, message: null });

beforeEach(() => {
  resetDoorMemory();
  plan("solo");
  h.find.mockReset().mockResolvedValue(bought);
  h.generate.mockReset().mockResolvedValue(bought);
  h.chat.mockReset();
});

describe("the plan's research runs", () => {
  it("stops at five on Solo, in words, and buys nothing more", async () => {
    for (let i = 0; i < 5; i++) expect((await runFind("w1", "running shoes")).runId).toBe("run-1");
    const refused = await runFind("w1", "running shoes");
    expect(refused.runId).toBeNull();
    expect(refused.note).toContain("This month's 5 keyword research runs on Solo are used");
    expect(h.find).toHaveBeenCalledTimes(5);
  });

  it("does not count a run that bought nothing, or one that failed", async () => {
    h.find.mockResolvedValue({ ...bought, runId: null });
    for (let i = 0; i < 8; i++) await runFind("w1", "");
    h.find.mockRejectedValue(new Error("provider down"));
    for (let i = 0; i < 8; i++) await expect(runFind("w1", "x")).rejects.toThrow("provider down");
    h.find.mockResolvedValue(bought);
    expect((await runFind("w1", "running shoes")).runId).toBe("run-1");
  });

  it("counts the research a chat turn starts, and not the talking", async () => {
    h.chat.mockResolvedValue({ text: "hi", proposals: [], trace: [] });
    for (let i = 0; i < 8; i++) await chatResearch("w1", [{ role: "user", text: "hello" }], []);
    h.chat.mockImplementation(async (_ctx, _history, _known, exec) => {
      await exec.generate("audience", 10);
      return { text: "done", proposals: [], trace: [] };
    });
    for (let i = 0; i < 6; i++) await chatResearch("w1", [{ role: "user", text: "find some" }], []);
    expect(h.generate).toHaveBeenCalledTimes(5);
  });

  it("gives Managed fifty", async () => {
    plan("starter");
    for (let i = 0; i < 51; i++) await runFind("w1", "running shoes");
    expect(h.find).toHaveBeenCalledTimes(50);
  });
});
