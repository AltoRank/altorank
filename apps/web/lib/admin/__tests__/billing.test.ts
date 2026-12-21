import { describe, expect, it } from "vitest";
import { cancellationReasonRows, countSince, offerRows, planName, planRows, standing, trialsEnding, type BillingAccount } from "../billing";

const account = (over: Partial<BillingAccount> = {}): BillingAccount => ({
  id: "a1", name: "Shop", plan: null, plan_status: null, trial_ends_at: null, cancels_at: null, payment_failed_at: null, ...over,
});

describe("where accounts stand", () => {
  it("reads a live plan only when Stripe mirrored both a tier and a live status", () => {
    expect(standing(account({ plan: "starter", plan_status: "trialing" }))).toBe("trialing");
    expect(standing(account({ plan: "growth", plan_status: "past_due" }))).toBe("past_due");
    expect(standing(account({ plan: "starter", plan_status: "canceled" }))).toBe("none");
    expect(standing(account({ plan: null, plan_status: "active" }))).toBe("none");
    expect(standing(account({ plan: "enterprise", plan_status: "active" }))).toBe("none");
  });

  it("lists every standing, with rows that add up to the accounts", () => {
    const rows = planRows([
      account({ plan: "starter", plan_status: "trialing" }),
      account({ plan: "growth", plan_status: "active" }),
      account({ plan: "starter", plan_status: "inactive" }),
      account(),
    ]);
    expect(rows.map((r) => [r.standing, r.total])).toEqual([["trialing", 1], ["active", 1], ["past_due", 0], ["none", 2]]);
    expect(rows[0].byPlan).toMatchObject({ starter: 1, growth: 0 });
    expect(rows[3].byPlan).toMatchObject({ starter: 0, growth: 0 });
    expect(rows.reduce((n, r) => n + r.total, 0)).toBe(4);
  });

  it("orders running trials by when they end and says who is already leaving", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const trials = trialsEnding([
      account({ id: "late", plan: "starter", plan_status: "trialing", trial_ends_at: "2026-12-27T00:00:00Z" }),
      account({ id: "soon", plan: "growth", plan_status: "trialing", trial_ends_at: "2026-12-22T12:00:00Z", cancels_at: "2026-12-22T12:00:00Z" }),
      account({ id: "over", plan: "starter", plan_status: "trialing", trial_ends_at: "2026-12-20T00:00:00Z" }),
      account({ id: "paying", plan: "starter", plan_status: "active", trial_ends_at: "2026-12-25T00:00:00Z" }),
    ], now);
    expect(trials.map((t) => [t.id, t.daysLeft, t.leaving])).toEqual([["soon", 2, true], ["late", 6, false]]);
  });
});

describe("cancellations", () => {
  it("counts an account once, under its latest pick, and lists every reason", () => {
    const rows = cancellationReasonRows([
      { account_id: "a", reason: "price", detail: null, plan: "starter", created_at: "2026-12-01T00:00:00Z" },
      { account_id: "a", reason: "quality", detail: "too generic", plan: "starter", created_at: "2026-12-02T00:00:00Z" },
      { account_id: "b", reason: "price", detail: null, plan: "growth", created_at: "2026-12-03T00:00:00Z" },
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.reason, r]));
    expect(by.quality).toMatchObject({ accounts: 1, share: 0.5 });
    expect(by.price).toMatchObject({ accounts: 1, share: 0.5 });
    expect(by.no_results).toMatchObject({ accounts: 0, share: 0 });
    expect(cancellationReasonRows([]).every((r) => r.accounts === 0 && r.share === null)).toBe(true);
  });

  it("says how often each win-back offer was taken, with nothing to divide as null", () => {
    const rows = offerRows([{ kind: "discount", outcome: "accepted" }, { kind: "discount", outcome: "declined" }]);
    expect(rows).toEqual([
      { kind: "trial_extension", label: "A longer trial", shown: 0, accepted: 0, share: null },
      { kind: "discount", label: "A discount", shown: 2, accepted: 1, share: 0.5 },
    ]);
  });

  it("counts within a window and names a plan", () => {
    expect(countSince(["2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z"], "2026-12-10T00:00:00Z")).toBe(1);
    expect(countSince(["2026-12-01T00:00:00Z"], null)).toBe(1);
    expect(planName("starter")).toBe("Managed");
    expect(planName(null)).toBe("—");
  });
});
