import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Quota } from "../quota";
import { FREE_DRAFTS, spentUnderOldMonthlyRule } from "../quota";
import { TRIAL_HOLD_MESSAGE, TRIAL_SETUP_MESSAGE, TRIAL_SPEND_MESSAGE } from "../trial-refusal";

// ---------------------------------------------------------------------------
// The spend gate, branch by branch
// ---------------------------------------------------------------------------
//
// `canSpend` delegates the plan/operator/self-host/dunning resolution to
// getQuota, so the quota is stubbed and this file tests the decision the gate
// makes on top of it: which reasons allow, which refuse, what the refusal
// says, and that the pause outranks a paid plan.

const getQuota = vi.fn<(...args: unknown[]) => Promise<Quota>>();
vi.mock("@/lib/billing/quota", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../quota")>();
  return { ...actual, getQuota: (...args: unknown[]) => getQuota(...args) };
});

import { withSpendScope } from "../spend-scope";
const { canSpend } = await import("../spend-gate");

const quota = (over: Partial<Quota> = {}): Quota => ({
  limit: null,
  used: 0,
  remaining: null,
  reason: "plan",
  plan: "starter",
  ...over,
});

const freeTier = (used: number, over: Partial<Quota> = {}): Quota =>
  quota({
    limit: FREE_DRAFTS,
    used,
    remaining: Math.max(0, FREE_DRAFTS - used),
    reason: "no-plan",
    plan: null,
    monthUsed: used,
    ...over,
  });

/**
 * A client whose job is answering the workspace pause lookup, and the count
 * of the account's setup runs (onboarding_runs) for the pre-trial bound.
 */
import { STALE_RUN_ERROR } from "@/lib/onboarding/events";

function client(
  paused: { status: string; paused_until: string | null } | null = null,
  setupRuns: number | Record<string, unknown>[] = 0,
  siteAccount = "a",
): SupabaseClient {
  const runs = typeof setupRuns === "number" ? Array.from({ length: setupRuns }, () => ({ status: "partial", phases: [] })) : setupRuns;
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () =>
          table === "onboarding_runs"
            ? Promise.resolve({ data: runs, error: null })
            : {
                maybeSingle: async () => ({
                  data: { account_id: siteAccount, status: "active", paused_until: null, ...(paused ?? {}) },
                  error: null,
                }),
              },
      }),
    }),
  } as unknown as SupabaseClient;
}

beforeEach(() => getQuota.mockReset());

describe("canSpend — allowed", () => {
  it("self-host always spends: that install pays its own provider bills", async () => {
    getQuota.mockResolvedValue(quota({ reason: "self-host", plan: null }));
    const d = await canSpend(client(), "a", { action: "keyword-research" });
    expect(d).toMatchObject({ allowed: true, reason: "self-host", message: null });
  });

  it("an operator account is never metered", async () => {
    getQuota.mockResolvedValue(quota({ reason: "operator", plan: null }));
    expect(await canSpend(client(), "a")).toMatchObject({ allowed: true, reason: "operator" });
  });

  it("an active plan spends", async () => {
    getQuota.mockResolvedValue(quota({ limit: 100, used: 4, remaining: 96 }));
    expect(await canSpend(client(), "a")).toMatchObject({ allowed: true, reason: "plan" });
  });

  it("a paid account past its included volume still spends: the overage is the answer", async () => {
    // Refusing here would turn "the next article bills as overage" into a
    // paywall. The cron's own limit is what stops unattended writing.
    getQuota.mockResolvedValue(quota({ limit: 100, used: 100, remaining: 0 }));
    expect(await canSpend(client(), "a")).toMatchObject({ allowed: true, reason: "plan" });
  });

  it("past due inside the grace window keeps the paid tier", async () => {
    getQuota.mockResolvedValue(
      quota({ limit: 100, used: 1, remaining: 99, dunning: { state: "grace", graceEndsAt: "2026-09-14T00:00:00.000Z" } }),
    );
    const d = await canSpend(client(), "a");
    expect(d).toMatchObject({ allowed: true, reason: "grace" });
  });

  it("a free account with drafts left may research, audit and look things up", async () => {
    getQuota.mockResolvedValue(freeTier(3));
    for (const action of ["keyword-research", "site-audit", "serp-lookup", "draft"] as const) {
      expect(await canSpend(client(), "a", { action })).toMatchObject({
        allowed: true,
        reason: "free-allowance",
      });
    }
  });
});

describe("canSpend — refused", () => {
  it("refuses once the one-time free drafts are spent, and says what to do", async () => {
    getQuota.mockResolvedValue(freeTier(FREE_DRAFTS));
    const d = await canSpend(client(), "a", { action: "keyword-research" });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.reason).toBe("free-allowance-spent");
    expect(d.message).toContain("Keyword research needs a plan");
    expect(d.message).toContain("Billing page");
    // The read-only half of the product is named, because "everything is
    // locked" is the wrong thing to believe here.
    expect(d.message).toContain("Reading everything already on the account stays free");
  });

  it("names the noun of the action that was refused", async () => {
    getQuota.mockResolvedValue(freeTier(FREE_DRAFTS));
    const audit = await canSpend(client(), "a", { action: "site-audit" });
    const backlinks = await canSpend(client(), "a", { action: "backlink-lookup" });
    expect(audit.allowed || backlinks.allowed).toBe(false);
    if (audit.allowed || backlinks.allowed) return;
    expect(audit.message).toContain("Re-crawling the site");
    expect(backlinks.message).toContain("Checking backlinks");
  });

  it("a refused draft gets the quota sentence, not the generic one", async () => {
    getQuota.mockResolvedValue(freeTier(FREE_DRAFTS));
    const d = await canSpend(client(), "a", { action: "draft" });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.message).toContain(`All ${FREE_DRAFTS} free drafts are used`);
    // The old sentence offered "wait for Oct 1, when the allowance resets".
    // It does not reset any more, so the date must be gone.
    expect(d.message).not.toMatch(/resets|wait for/i);
  });

  it("past due beyond the grace window is a card problem, not a plan problem", async () => {
    getQuota.mockResolvedValue(
      freeTier(FREE_DRAFTS, { dunning: { state: "lapsed", graceEndsAt: "2026-09-01T00:00:00.000Z" } }),
    );
    // Only once the free allowance is gone too: see the ordering note in
    // spend-gate.ts. The test below pins the other half of that rule.
    const d = await canSpend(client(), "a", { action: "refresh" });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.reason).toBe("past-due");
    expect(d.message).toContain("renewal payment did not go through");
    expect(d.message).toContain("Update the card");
    expect(d.message).toContain("September 1");
    // Offering Checkout to somebody who already has a subscription is how an
    // account ends up paying twice (2026-09-06).
    expect(d.message).not.toMatch(/choose a plan/i);
  });

  it("honours the free tier a lapsed card is told it has fallen back to", async () => {
    // The dunning banner says "the account is on the free tier until the card
    // is updated". An account with drafts left really does keep them, or the
    // banner is describing a product that refuses everything.
    getQuota.mockResolvedValue(
      freeTier(2, { dunning: { state: "lapsed", graceEndsAt: "2026-09-01T00:00:00.000Z" } }),
    );
    expect(await canSpend(client(), "a", { action: "draft" })).toMatchObject({
      allowed: true,
      reason: "free-allowance",
    });
  });

  it("a cancelled subscription falls back to the free allowance, which its history has spent", async () => {
    // getQuota drops a cancelled account to `no-plan` with its lifetime count
    // intact, so `used` is far past the free limit.
    getQuota.mockResolvedValue(freeTier(0, { used: 412, remaining: 0, monthUsed: 0 }));
    const d = await canSpend(client(), "a", { action: "keyword-research" });
    expect(d).toMatchObject({ allowed: false, reason: "free-allowance-spent" });
  });

  it("a paused account is refused even on an active plan", async () => {
    // The pause is a two-sided promise: "Billing and article generation
    // pause". Paying nothing must mean costing nothing.
    getQuota.mockResolvedValue(quota({ limit: 100, used: 3, remaining: 97 }));
    const d = await canSpend(client({ status: "paused", paused_until: "2026-10-03" }), "a", {
      workspaceId: "w",
      action: "draft",
    });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.reason).toBe("paused");
    expect(d.message).toContain("October 3");
  });

  it("a site paused by hand is not an account pause and does not block", async () => {
    // `paused_until` without `status = 'paused'` is somebody pausing one site
    // from its own settings, which keeps its settings and is not billing's
    // business (the same pairing generate.ts uses).
    getQuota.mockResolvedValue(quota({ limit: 100, used: 3, remaining: 97 }));
    const d = await canSpend(client({ status: "on", paused_until: "2026-10-03" }), "a", { workspaceId: "w" });
    expect(d).toMatchObject({ allowed: true, reason: "plan" });
  });

  it("self-host is never blocked by a pause", async () => {
    getQuota.mockResolvedValue(quota({ reason: "self-host", plan: null }));
    const d = await canSpend(client({ status: "paused", paused_until: "2026-10-03" }), "a", { workspaceId: "w" });
    expect(d).toMatchObject({ allowed: true, reason: "self-host" });
  });

  it("never answers with a bare code or an empty string", async () => {
    getQuota.mockResolvedValue(freeTier(FREE_DRAFTS));
    for (const action of [
      "draft",
      "keyword-research",
      "keyword-scoring",
      "site-audit",
      "voice-training",
      "serp-lookup",
      "backlink-lookup",
      "refresh",
      "recommendations",
      "geo-probe",
      "scheduled-work",
    ] as const) {
      const d = await canSpend(client(), "a", { action });
      expect(d.allowed).toBe(false);
      if (d.allowed) continue;
      expect(d.message.length).toBeGreaterThan(60);
      expect(d.message).toMatch(/Billing page|self-host/);
      expect(d.message).not.toMatch(/^[0-9a-f]{8,}$/);
    }
  });
});

describe("the mid-month rule change is explained, not silent", () => {
  it("tells an account that had drafts left under the monthly rule what changed", async () => {
    // Seven in August, seven in September: nothing left under the one-time
    // rule, one left under the old one. Locking that account without saying
    // why is a button that stopped working.
    getQuota.mockResolvedValue(freeTier(0, { used: 14, remaining: 0, monthUsed: 6 }));
    const d = await canSpend(client(), "a", { action: "draft" });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.message).toContain("used to refill on the 1st");
  });

  it("says nothing extra to an account that spent them under the current rule", async () => {
    getQuota.mockResolvedValue(freeTier(FREE_DRAFTS, { monthUsed: FREE_DRAFTS }));
    const d = await canSpend(client(), "a", { action: "draft" });
    expect(d.allowed).toBe(false);
    if (d.allowed) return;
    expect(d.message).not.toContain("used to refill");
  });

  it("spentUnderOldMonthlyRule is false for every paid and unmetered shape", () => {
    expect(spentUnderOldMonthlyRule(quota({ limit: 100, used: 100, monthUsed: 1 }))).toBe(false);
    expect(spentUnderOldMonthlyRule(quota({ reason: "self-host", limit: null, plan: null }))).toBe(false);
    expect(spentUnderOldMonthlyRule(freeTier(2))).toBe(false);
  });
});

describe("a trial-gated account spends on setup and nothing after it", () => {
  // Every paid door outside drafting asked this gate, and for an account
  // that had not started its trial it answered "free allowance, six left":
  // the editor's whole-article rewrite, keyword suggestions over the agent
  // API and a re-crawl all ran before the trial.
  const gated = (used: number) => freeTier(used, { trialEligible: true });

  it.each([0, 1])("blocks optional spend even when the preview has used %i drafts", async (used) => {
    vi.stubEnv("FREE_PREVIEW_ENABLED", "1");
    try {
      getQuota.mockResolvedValue(gated(used));
      for (const action of ["draft", "keyword-research", "keyword-scoring", "site-audit", "voice-training",
        "serp-lookup", "backlink-lookup", "refresh", "recommendations", "geo-probe", "scheduled-work"] as const) {
        expect(await canSpend(client(), "a", { action })).toMatchObject({ allowed: false, reason: "trial-required" });
      }
      const budget = { runId: "run", claim: vi.fn(), settle: vi.fn(), room: vi.fn() };
      await withSpendScope({ job: "onboarding", budget, runId: budget.runId, workspaceId: "w" }, async () => {
        for (const workspaceId of ["w", "other"]) {
          const result = await canSpend(client(), "a", { action: "keyword-research", workspaceId });
          expect(result.allowed).toBe(used === 0 && workspaceId === "w");
        }
      });
      for (const action of ["wizard-read", "setup"] as const) {
        expect((await canSpend(client(), "a", { action })).allowed).toBe(used === 0);
      }
      getQuota.mockResolvedValue(quota({ reason: "plan", limit: 30, remaining: 29 }));
      expect((await canSpend(client(), "a", { action: "keyword-research" })).allowed).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows the setup run's own research, and nobody else's, with the preview off", async () => {
    // Off used to mean open: with no article yet, every paid action answered
    // "free allowance" to whoever asked.
    getQuota.mockResolvedValue(gated(0));
    const budget = { runId: "run", claim: vi.fn(), settle: vi.fn(), room: vi.fn() };
    await withSpendScope({ job: "onboarding", budget, runId: "run", workspaceId: "w" }, async () => {
      expect(await canSpend(client(), "a", { action: "keyword-research", workspaceId: "w" })).toMatchObject({ allowed: true, reason: "free-allowance" });
    });
    for (const action of ["keyword-research", "keyword-scoring", "site-audit", "voice-training", "serp-lookup",
      "backlink-lookup", "refresh", "recommendations", "geo-probe", "scheduled-work"] as const) {
      const d = await canSpend(client(), "a", { action, workspaceId: "w" });
      expect(d).toMatchObject({ allowed: false, reason: "trial-required" });
      if (!d.allowed) expect(d.message).toContain("Finish setup first");
    }
    for (const action of ["setup", "wizard-read", "draft"] as const) {
      expect((await canSpend(client(), "a", { action })).allowed).toBe(true);
    }
  });

  it("refuses everything once the first article exists, in the trial's words", async () => {
    getQuota.mockResolvedValue(gated(1));
    for (const action of ["keyword-research", "site-audit", "refresh"] as const) {
      expect(await canSpend(client(), "a", { action })).toMatchObject({ allowed: false, reason: "trial-required", message: TRIAL_SPEND_MESSAGE });
    }
    // Setup's own sentence, true whether the first draft was written or failed.
    expect(await canSpend(client(), "a", { action: "setup" })).toMatchObject({ allowed: false, reason: "trial-required", message: TRIAL_SETUP_MESSAGE });
    expect(await canSpend(client(), "a", { action: "draft" })).toMatchObject({ allowed: false, reason: "trial-required", message: TRIAL_HOLD_MESSAGE });
  });

  it("allows a second setup run, for one that failed, and refuses a third", async () => {
    // Round-4 review: a setup that ended without attempting a draft left
    // `used` at 0, so the site read and the research (about $0.22) were
    // bought again each time the last run finished.
    getQuota.mockResolvedValue(gated(0));
    expect(await canSpend(client(null, 1), "a", { action: "setup" })).toMatchObject({ allowed: true });
    expect(await canSpend(client(null, 2), "a", { action: "setup" })).toMatchObject({
      allowed: false,
      reason: "trial-required",
      message: TRIAL_SETUP_MESSAGE,
    });
    // The bound is on setup only: the draft inside the second run still asks
    // the draft counter.
    expect(await canSpend(client(null, 2), "a", { action: "draft" })).toMatchObject({ allowed: true });
  });

  it("does not count a run a provider outage cut short, up to two of them", async () => {
    // A signup on 2026-11-13: the search-data balance was empty, the first
    // look and the overnight retry both planned nothing, and that was the
    // account's two free runs.
    getQuota.mockResolvedValue(gated(0));
    const outage = { status: "partial", phases: [{ phase: "planning", status: "skipped", cause: "provider" }] };
    const failed = { status: "partial", phases: [{ phase: "keywords", status: "skipped", detail: "Your site could not be read." }] };
    expect(await canSpend(client(null, [outage, outage]), "a", { action: "setup" })).toMatchObject({ allowed: true });
    expect(await canSpend(client(null, [outage, outage, failed]), "a", { action: "setup" })).toMatchObject({ allowed: true });
    // The third outage counts, and with a run of the person's own that is two.
    expect(await canSpend(client(null, [outage, outage, outage, failed]), "a", { action: "setup" })).toMatchObject({
      allowed: false,
      message: TRIAL_SETUP_MESSAGE,
    });
    // Four outages and nothing else: two excused, two counted.
    expect(await canSpend(client(null, [outage, outage, outage, outage]), "a", { action: "setup" })).toMatchObject({ allowed: false });
  });

  it("does not count one run that stopped responding and was closed with nothing made", async () => {
    // A worker that died is ours: with one retry that failed for any other
    // reason, it left the person no setup run and no article.
    getQuota.mockResolvedValue(gated(0));
    const hung = { status: "error", error: STALE_RUN_ERROR, phases: [{ phase: "pages", status: "active" }] };
    const before = { ...hung, error: "This run stopped responding. Everything it finished is kept, and tonight's run picks up the rest." };
    const failed = { status: "error", error: "The workspace no longer exists.", phases: [] };
    expect(await canSpend(client(null, [hung, failed]), "a", { action: "setup" })).toMatchObject({ allowed: true });
    expect(await canSpend(client(null, [before, failed]), "a", { action: "setup" })).toMatchObject({ allowed: true });
    // One is excused, not every one: a site that hangs each run buys one more read.
    expect(await canSpend(client(null, [hung, hung, failed]), "a", { action: "setup" })).toMatchObject({ allowed: false, message: TRIAL_SETUP_MESSAGE });
  });

  it("does not bound setup runs for an account that is not trial-gated", async () => {
    getQuota.mockResolvedValue(freeTier(0, { trialEligible: false }));
    expect(await canSpend(client(null, 9), "a", { action: "setup" })).toMatchObject({ allowed: true });
  });

  it("leaves a no-plan account that already had its trial on the allowance", async () => {
    getQuota.mockResolvedValue(freeTier(1, { trialEligible: false }));
    expect(await canSpend(client(), "a", { action: "keyword-research" })).toMatchObject({ allowed: true, reason: "free-allowance" });
  });

  it("follows the kill switch", async () => {
    vi.stubEnv("TRIAL_GATE_DISABLED", "1");
    try {
      getQuota.mockResolvedValue(gated(1));
      expect(await canSpend(client(), "a", { action: "keyword-research" })).toMatchObject({ allowed: true, reason: "free-allowance" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("canSpend — whose account", () => {
  // Round-4 review: the editor, scoring, research, voice, refresh and audit
  // passed `requireAuth`'s account, and for a person in a paying account and
  // a never-trialed one that was often not the account of the site they were
  // working on. The site's own account is what the gate answers for.
  it("answers for the account that owns the site, not the one the caller passed", async () => {
    getQuota.mockImplementation(async (_c: unknown, accountId: unknown) =>
      accountId === "paying" ? quota() : freeTier(1, { trialEligible: true }),
    );
    const d = await canSpend(client(null, 0, "paying"), "own-gated-account", { workspaceId: "w", action: "keyword-research" });
    expect(getQuota.mock.calls[0][1]).toBe("paying");
    expect(d).toMatchObject({ allowed: true, reason: "plan" });
  });

  it("refuses to answer for a site the caller cannot read", async () => {
    const hidden = {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    } as unknown as SupabaseClient;
    await expect(canSpend(hidden, "a", { workspaceId: "someone-elses" })).rejects.toThrow(/not found/);
  });
});
