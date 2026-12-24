import { beforeEach, describe, expect, it, vi } from "vitest";

// What an account without a plan may do free, and how often. The database's
// count is take_spend_door's (supabase/tests/116_spend_doors.rls.sql); here the
// same limits hold in memory.

const getQuota = vi.hoisted(() => vi.fn());
vi.mock("../quota", async (original) => ({ ...(await original<object>()), getQuota }));
vi.mock("../default-spend", () => ({ spendClient: () => null, recordSpendByDefault: vi.fn() }));

import { freeAuditOpen, freePreviewIncludes, takeFreeAudit, takeFreeUse } from "../free-limits";
import { resetDoorMemory, type FreeDoor } from "../spend-doors";
import type { SpendDecision } from "../spend-gate";

const db = {} as never;
const who = { accountId: "acc", userEmail: "owner@client.example", workspaceId: "ws" };

beforeEach(() => {
  resetDoorMemory();
  getQuota.mockReset().mockResolvedValue({ reason: "no-plan" });
});

describe("takeFreeUse", () => {
  it.each<[FreeDoor, number]>([
    ["free-report", 2],
    ["free-link-detection", 3],
    ["free-improvement-check", 3],
    ["free-invite", 5],
    ["free-feedback", 10],
  ])("%s: %i, then a refusal that names the number", async (door, limit) => {
    for (let i = 0; i < limit; i++) expect((await takeFreeUse(db, door, who)).ok).toBe(true);
    const refused = await takeFreeUse(db, door, who);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining(`${limit} `), trial: true });
    // Another account is counted apart.
    expect((await takeFreeUse(db, door, { ...who, accountId: "other" })).ok).toBe(true);
  });

  it.each(["plan", "operator", "self-host"])("never counts an account on %s", async (reason) => {
    getQuota.mockResolvedValue({ reason });
    for (let i = 0; i < 30; i++) expect(await takeFreeUse(db, "free-report", who)).toMatchObject({ ok: true, counted: false });
  });

  it("gives a use back when the work failed", async () => {
    for (let i = 0; i < 5; i++) {
      const use = await takeFreeUse(db, "free-report", who);
      expect(use.ok).toBe(true);
      if (use.ok) await use.giveBack();
    }
  });
});

it("says what the preview holds with the limits' own numbers", () => {
  expect(freePreviewIncludes()).toBe("One draft and one CMS delivery, plus 1 site audit and 2 reports every 30 days");
});

describe("the monthly site audit", () => {
  const refusal = (reason: string, quota = "no-plan") => ({ allowed: false, reason, quota: { reason: quota }, message: "" }) as unknown as SpendDecision;

  it("is open to an account without a plan, and not past a pause or a failed card", () => {
    expect(freeAuditOpen(refusal("trial-required"))).toBe(true);
    expect(freeAuditOpen(refusal("no-plan"))).toBe(true);
    expect(freeAuditOpen(refusal("paused"))).toBe(false);
    expect(freeAuditOpen(refusal("past-due"))).toBe(false);
    expect(freeAuditOpen(refusal("trial-required", "plan"))).toBe(false);
  });

  it("is one, and the next points at the trial", async () => {
    expect((await takeFreeAudit(who)).ok).toBe(true);
    expect(await takeFreeAudit(who)).toMatchObject({ ok: false, used: true, error: expect.stringContaining("1 every 30 days") });
  });

  it("is given back when the site could not be read, three times a day", async () => {
    for (let i = 0; i < 3; i++) {
      const audit = await takeFreeAudit(who);
      expect(audit.ok).toBe(true);
      if (audit.ok) await audit.giveBack();
    }
    // Out of tries for today, with the month's audit still there.
    expect(await takeFreeAudit(who)).toMatchObject({ ok: false, used: false, error: expect.stringContaining("could not read your site") });
  });
});
