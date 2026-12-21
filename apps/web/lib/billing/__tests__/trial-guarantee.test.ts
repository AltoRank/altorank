import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { update, retrieve, email, recorded } = vi.hoisted(() => ({
  update: vi.fn(async (..._a: unknown[]) => ({})),
  retrieve: vi.fn(),
  email: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  recorded: vi.fn(async (..._a: unknown[]) => true),
}));
vi.mock("@/lib/stripe", async (original) => ({
  ...(await original<typeof import("@/lib/stripe")>()),
  getStripe: () => ({ subscriptions: { update, retrieve } }),
}));
vi.mock("@/lib/email/lifecycle", () => ({ notifyTrialGuaranteeExtended: (...a: unknown[]) => email(...a) }));
vi.mock("@/lib/observability/record", () => ({ recordEvent: (...a: unknown[]) => recorded(...a) }));

import { guaranteedArticles, honourTrialGuarantee, sweepTrialGuarantee } from "../trial-guarantee";

const NOW = new Date("2026-12-05T10:00:00Z");
const DAY = 86_400;
const at = (days: number) => Math.floor(NOW.getTime() / 1000) + days * DAY;
const iso = (days: number) => new Date(at(days) * 1000).toISOString();

type Row = Record<string, unknown>;
/** Applies the filters the guarantee uses, so the counting is tested and not only called. */
function database(tables: Record<string, Row[]>, failing?: string) {
  const updates: Row[] = [];
  const db = {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q: Record<string, unknown> = {};
      const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return q; };
      Object.assign(q, {
        select: () => q,
        order: () => q,
        update: (patch: Row) => { updates.push(patch); return q; },
        eq: (k: string, v: unknown) => keep((r) => r[k] === v),
        in: (k: string, v: unknown[]) => keep((r) => v.includes(r[k])),
        not: (k: string) => keep((r) => r[k] != null),
        gt: (k: string, v: number) => keep((r) => Number(r[k]) > v),
        gte: (k: string, v: string) => keep((r) => String(r[k]) >= v),
        lte: (k: string, v: string) => keep((r) => String(r[k]) <= v),
        limit: (n: number) => { rows = rows.slice(0, n); return q; },
        then: (resolve: (v: unknown) => unknown) => resolve(failing === table ? { data: null, error: { message: "down" } } : { data: rows, error: null }),
      });
      return q;
    },
  };
  return { db: db as unknown as SupabaseClient, updates };
}

const site = (over: Row = {}): Row => ({ id: "w1", account_id: "a1", auto_generate: true, status: "active", auto_generate_weekly_limit: 14, ...over });
const article = (n: number, over: Row = {}): Row => ({ id: `art${n}`, workspace_id: "w1", status: "review", word_count: 1200, created_at: iso(-3), ...over });
const articles = (n: number) => Array.from({ length: n }, (_, i) => article(i));
const sub = (over: Row = {}) => ({
  id: "sub_1", status: "trialing", trial_start: at(-4), start_date: at(-4), trial_end: at(3), cancel_at: null, cancel_at_period_end: false, metadata: {}, items: { data: [] }, ...over,
}) as unknown as Stripe.Subscription;
const ask = (db: SupabaseClient, s = sub()) => honourTrialGuarantee(db, { accountId: "a1", sub: s, plan: "starter", now: NOW });

beforeEach(() => { vi.clearAllMocks(); });

describe("honourTrialGuarantee", () => {
  it("moves the charge a week when the trial wrote nothing, and tells the owner and the operators", async () => {
    // Its only article is the free one, written before the card.
    const { db, updates } = database({ workspaces: [site()], articles: [article(0, { created_at: iso(-4.01) })] });
    const out = await ask(db);
    expect(out).toMatchObject({ extended: true, written: 0, wants: 5, extensions: 1, endsAt: iso(10) });
    expect(update).toHaveBeenCalledWith(
      "sub_1",
      { trial_end: at(10), proration_behavior: "none", metadata: { guarantee_extensions: "1" } },
      { idempotencyKey: `trial-guarantee:sub_1:${at(3)}` },
    );
    expect(updates).toEqual([{ trial_ends_at: iso(10) }]);
    expect(email).toHaveBeenCalledWith(expect.anything(), "a1", expect.objectContaining({ written: 0, wants: 5, endsAt: iso(10), planPrice: "€69" }), "sub_1");
    expect(recorded.mock.calls[0][0]).toMatchObject({ level: "warn", workspaceId: "w1" });
  });

  it("charges a trial that was delivered, and moves one that is an article short", async () => {
    expect(await ask(database({ workspaces: [site()], articles: articles(5) }).db)).toMatchObject({ extended: false, reason: "delivered" });
    expect(update).not.toHaveBeenCalled();
    expect(await ask(database({ workspaces: [site()], articles: articles(4) }).db)).toMatchObject({ extended: true, written: 4 });
  });

  it("does not count a draft that failed, is still being written or has no text", async () => {
    const rows = [...articles(3), article(7, { status: "error" }), article(8, { status: "drafting" }), article(9, { word_count: 0 })];
    expect(await ask(database({ workspaces: [site()], articles: rows }).db)).toMatchObject({ extended: true, written: 3 });
  });

  it("leaves alone a trial that is not due, is cancelled or is over", async () => {
    const { db } = database({ workspaces: [site()], articles: [] });
    expect(await ask(db, sub({ trial_end: at(5) }))).toMatchObject({ reason: "not-due" });
    expect(await ask(db, sub({ cancel_at_period_end: true }))).toMatchObject({ reason: "ending-anyway" });
    expect(await ask(db, sub({ cancel_at: at(3) }))).toMatchObject({ reason: "ending-anyway" });
    expect(await ask(db, sub({ status: "active" }))).toMatchObject({ reason: "not-trialing" });
    expect(await ask(db, sub({ trial_end: at(-1) }))).toMatchObject({ reason: "not-trialing" });
    expect(update).not.toHaveBeenCalled();
  });

  it("promises nothing where the owner stopped the writing, and less where they slowed it", () => {
    expect(guaranteedArticles([])).toBe(0);
    expect(guaranteedArticles([{ id: "a", auto_generate: false }, { id: "b", status: "paused" }, { id: "c", auto_generate_weekly_limit: 0 }])).toBe(0);
    expect(guaranteedArticles([{ id: "a", auto_generate_weekly_limit: 2 }])).toBe(2);
    expect(guaranteedArticles([{ id: "a", auto_generate_weekly_limit: 2 }, { id: "b", auto_generate_weekly_limit: 21 }])).toBe(5);
  });

  it("counts from the trial's start, so a second short week moves the charge again, louder", async () => {
    const { db } = database({ workspaces: [site()], articles: articles(2) });
    const out = await ask(db, sub({ metadata: { guarantee_extensions: "1" } }));
    expect(out).toMatchObject({ extended: true, extensions: 2 });
    expect(recorded.mock.calls[0][0]).toMatchObject({ level: "error" });
  });

  it("throws rather than let the charge through on a read that failed or a refusal from Stripe", async () => {
    await expect(ask(database({ workspaces: [site()] }, "articles").db)).rejects.toThrow(/could not count/);
    await expect(ask(database({ workspaces: [site()] }, "workspaces").db)).rejects.toThrow(/could not read/);
    update.mockRejectedValueOnce(new Error("stripe down"));
    await expect(ask(database({ workspaces: [site()], articles: [] }).db)).rejects.toThrow("stripe down");
    expect(email).not.toHaveBeenCalled();
  });

  it("stands when the email fails: the charge has already moved", async () => {
    email.mockRejectedValueOnce(new Error("resend down"));
    expect(await ask(database({ workspaces: [site()], articles: [] }).db)).toMatchObject({ extended: true });
  });
});

describe("sweepTrialGuarantee", () => {
  it("checks every Stripe trial about to be charged, skips Shopify's, and goes on past a failure", async () => {
    const account = (id: string, over: Row = {}): Row => ({ id, plan: "starter", plan_status: "trialing", stripe_subscription_id: `sub_${id}`, billing_provider: "stripe", trial_ends_at: iso(2), ...over });
    const { db } = database({
      accounts: [account("a0"), account("a1"), account("shop", { billing_provider: "shopify" }), account("later", { trial_ends_at: iso(6) }), account("paid", { plan_status: "active" })],
      workspaces: [site()],
      articles: [],
    });
    retrieve.mockImplementation(async (id: string) => { if (id === "sub_a0") throw new Error("no such subscription"); return sub({ id }); });
    const out = await sweepTrialGuarantee(db, NOW);
    expect(out).toMatchObject({ checked: 2, extended: 1 });
    expect(out.results).toEqual([{ accountId: "a0", status: "error", error: expect.stringContaining("no such subscription") }, { accountId: "a1", status: "ok" }]);
  });
});
