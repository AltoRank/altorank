import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// The Stripe webhook, with Stripe and Supabase both faked
// ---------------------------------------------------------------------------
//
// The bug these exist for: `checkout.session.completed` wrote the customer id,
// the subscription id and plan_status and never wrote `plan`. Because
// accounts.plan is `not null default 'starter'`, a EUR 199 Agency buyer stayed
// on Managed's row - badged "Managed plan" and metered at 100 articles instead
// of 400. Every assertion below is about which columns reach the database.

type Row = Record<string, unknown>;
type Filter = [string, string, unknown];

/** Every `.update(row).eq(col, val)` this request made, per table. */
const writes: { table: string; row: Row; col: string; val: unknown; filters: Filter[] }[] = [];
let workspaceRows: Row[] = [];
/** When set, the webhook's write of what a checkout owes each site fails. */
let oweFails = false;
/** When set, the checkout's write to `accounts` fails with this message. */
let accountWriteFails: string | null = null;
/** The one account row any single-row read of `accounts` returns; null = no match. */
let accountRow: Row | null = null;
/** When set, every read of `accounts` fails with this message. */
let accountReadFails: string | null = null;
/** When set, the read of the account's sites fails with this message. */
let sitesReadFails: string | null = null;
/** When set, the write of a site's pace fails with this message. */
let paceWriteFails: string | null = null;
/** When set, a write of `payment_failed_at` alone (the grace window's start) fails. */
let graceWriteFails: string | null = null;
/** When set, the lookup of the account whose pause ended (`select("id")`) fails. */
let pauseTargetReadFails: string | null = null;

/**
 * A chainable fake of the PostgREST builder: filters are recorded, the
 * terminal `await` resolves. Reads of `accounts` with `.single()` /
 * `.maybeSingle()` return `accountRow`; reads of `workspaces` return
 * `workspaceRows`; updates are recorded and, when `.select()`ed, report
 * `workspaceRows` back as the touched rows.
 */
function query(table: string, op: "select" | "update", row?: Row, columns?: string) {
  const filters: Filter[] = [];
  let single = false;
  const q = {
    eq: (c: string, v: unknown) => (filters.push([c, "eq", v]), q),
    is: (c: string, v: unknown) => (filters.push([c, "is", v]), q),
    not: (c: string, o: string, v: unknown) => (filters.push([c, `not ${o}`, v]), q),
    or: (expr: string) => (filters.push(["or", "or", expr]), q),
    select: () => q,
    single: () => ((single = true), q),
    maybeSingle: () => ((single = true), q),
    then: (resolve: (v: unknown) => unknown) => {
      if (op === "update") {
        if (accountWriteFails && table === "accounts") {
          return resolve({ data: null, error: { message: accountWriteFails } });
        }
        if (graceWriteFails && table === "accounts" && row && Object.keys(row).join() === "payment_failed_at") {
          return resolve({ data: null, error: { message: graceWriteFails } });
        }
        if (paceWriteFails && table === "workspaces" && row && "auto_generate_weekly_limit" in row) {
          return resolve({ data: null, error: { message: paceWriteFails } });
        }
        if (oweFails && table === "workspaces" && row && "trial_resume_key" in row) {
          return resolve({ data: null, error: { message: "column workspaces.trial_resume_key does not exist" } });
        }
        writes.push({ table, row: row!, col: filters[0]?.[0], val: filters[0]?.[2], filters });
        return resolve({ data: workspaceRows, error: null });
      }
      if (table === "accounts") {
        if (pauseTargetReadFails && columns === "id") return resolve({ data: null, error: { message: pauseTargetReadFails } });
        if (accountReadFails) return resolve({ data: null, error: { message: accountReadFails } });
        return resolve({ data: single ? accountRow : accountRow ? [accountRow] : [], error: null });
      }
      if (sitesReadFails && table === "workspaces") return resolve({ data: null, error: { message: sitesReadFails } });
      return resolve({ data: workspaceRows, error: null });
    },
  };
  return q;
}

const { topUp } = vi.hoisted(() => ({ topUp: vi.fn(async (..._a: unknown[]) => [] as unknown[]) }));
vi.mock("@/lib/onboarding/plan", () => ({ schedulePlan: (...a: unknown[]) => topUp(...a) }));
const { trialStarted, order } = vi.hoisted(() => ({ order: [] as string[], trialStarted: vi.fn(async (..._a: unknown[]) => { order.push("email"); return { sent: 1, skipped: 0, failed: 0 }; }) }));
// What the checkout opens is handed to its own invocation from `after()`
// (lib/plan/resume-dispatch.ts). `after()` needs a request scope; here it
// queues the callback, so a test can tell "during the request" from "after
// Stripe had its answer".
const { deferred, resume } = vi.hoisted(() => ({
  deferred: [] as Array<() => unknown>,
  resume: vi.fn<(...a: unknown[]) => Promise<void>>(async () => { order.push("resume"); }),
}));
vi.mock("next/server", async () => {
  const real = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...real, after: (fn: () => unknown) => { deferred.push(fn); } };
});
vi.mock("@/lib/plan/resume-dispatch", () => ({ dispatchResume: (...a: unknown[]) => resume(...a) }));
const recordTrial = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
const lifecycle = vi.hoisted(() => vi.fn());
vi.mock("@/lib/onboarding/step-events", () => ({ recordOnboardingStep: lifecycle, recordTrialStarted: (...a: unknown[]) => recordTrial(...a) }));
async function runDeferred() {
  while (deferred.length) await deferred.shift()!();
}
const { trialEnding, cancelledEmail, planChangedEmail, paymentFailedEmail } = vi.hoisted(() => ({
  trialEnding: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  cancelledEmail: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  planChangedEmail: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  paymentFailedEmail: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
}));
vi.mock("@/lib/email/lifecycle", async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyTrialStarted: (...a: unknown[]) => trialStarted(...a),
  notifyTrialEnding: (...a: unknown[]) => trialEnding(...a),
  notifySubscriptionCancelled: (...a: unknown[]) => cancelledEmail(...a),
  notifyPlanChanged: (...a: unknown[]) => planChangedEmail(...a),
  notifyPaymentFailed: (...a: unknown[]) => paymentFailedEmail(...a),
}));

/** The check before the first charge (lib/billing/trial-guarantee.ts), tested on its own. */
const guarantee = vi.hoisted(() => vi.fn(async (..._a: unknown[]): Promise<{ extended: boolean }> => ({ extended: false })));
vi.mock("@/lib/billing/trial-guarantee", () => ({ honourTrialGuarantee: (...a: unknown[]) => guarantee(...a) }));

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => ({
      update: (row: Row) => query(table, "update", row),
      select: (columns?: string) => query(table, "select", undefined, columns),
    }),
  }),
}));

const { constructEvent, retrieveSubscription, pendingItems, createInvoice, finalizeInvoice } = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieveSubscription: vi.fn(),
  pendingItems: vi.fn(),
  createInvoice: vi.fn(),
  finalizeInvoice: vi.fn(),
}));

vi.mock("@/lib/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...actual,
    getStripe: () => ({
      webhooks: { constructEvent },
      // Stripe's subscription always carries its own id; the fixtures below
      // leave it out, so it is filled in from the id that was asked for.
      subscriptions: {
        retrieve: async (id: string, ...rest: unknown[]) => ({ id, ...(await retrieveSubscription(id, ...rest)) }),
      },
      invoiceItems: { list: pendingItems },
      invoices: { create: createInvoice, finalizeInvoice },
    }),
  };
});

const STARTER = "price_starter_month";
const GROWTH = "price_growth_month";
const GROWTH_YEARLY = "price_growth_year";

function post() {
  return new Request("https://app.altorank.co/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": "sig" },
    body: "{}",
  });
}

async function deliver(event: unknown) {
  constructEvent.mockReturnValue(event);
  const { POST } = await import("../route");
  return POST(post());
}

/** The one row written to `accounts`. */
function accountWrite(): { row: Row; col: string; val: unknown } {
  const found = writes.filter((w) => w.table === "accounts");
  expect(found).toHaveLength(1);
  return found[0];
}

function checkoutCompleted(overrides: Record<string, unknown> = {}) {
  return {
    type: "checkout.session.completed",
    data: {
      object: {
        customer: "cus_1",
        subscription: "sub_1",
        metadata: { account_id: "account-1", plan: "growth", interval: "month" },
        ...overrides,
      },
    },
  };
}

function subscriptionEvent(
  type: "created" | "updated" | "deleted",
  overrides: Record<string, unknown> = {},
  previousAttributes?: Record<string, unknown>,
) {
  return {
    type: `customer.subscription.${type}`,
    created: 1_790_000_000,
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        items: { data: [{ price: { id: GROWTH } }] },
        metadata: { account_id: "account-1" },
        cancel_at_period_end: false,
        pause_collection: null,
        ...overrides,
      },
      ...(previousAttributes ? { previous_attributes: previousAttributes } : {}),
    },
  };
}

function invoiceEvent(type: "payment_failed" | "paid", overrides: Record<string, unknown> = {}) {
  return {
    type: `invoice.${type}`,
    created: 1_790_000_000,
    data: {
      object: {
        id: "in_1",
        customer: "cus_1",
        created: 1_789_000_000,
        parent: { subscription_details: { subscription: "sub_1", metadata: { account_id: "account-1" } } },
        ...overrides,
      },
    },
  };
}

beforeEach(() => {
  lifecycle.mockClear();
  writes.length = 0;
  workspaceRows = [];
  oweFails = false;
  accountRow = null;
  accountReadFails = null;
  sitesReadFails = null;
  paceWriteFails = null;
  graceWriteFails = null;
  pauseTargetReadFails = null;
  accountWriteFails = null;
  cancelledEmail.mockClear();
  planChangedEmail.mockClear();
  paymentFailedEmail.mockClear();
  constructEvent.mockReset();
  retrieveSubscription.mockReset();
  retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: GROWTH } }] } });
  pendingItems.mockReset().mockResolvedValue({ data: [] });
  createInvoice.mockReset().mockResolvedValue({ id: "in_final" });
  finalizeInvoice.mockReset().mockResolvedValue({ id: "in_final" });
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.STRIPE_PRICE_STARTER = STARTER;
  process.env.STRIPE_PRICE_STARTER_YEARLY = "price_starter_year";
  process.env.STRIPE_PRICE_GROWTH = GROWTH;
  process.env.STRIPE_PRICE_GROWTH_YEARLY = GROWTH_YEARLY;
});

describe("checkout attempt outcomes", () => {
  it("can close an expired attempt without activating anything", async () => {
    const event = checkoutCompleted({ id: "cs_test_expired1000" });
    event.type = "checkout.session.expired";
    expect((await deliver(event)).status).toBe(200);
    await runDeferred();
    expect(lifecycle).toHaveBeenCalledWith(expect.anything(), {
      step: "checkout_expired", checkoutId: "cs_test_expired1000", accountId: "account-1", workspaceId: null, userId: null,
    });
    expect(recordTrial).not.toHaveBeenCalled();
    expect(trialStarted).not.toHaveBeenCalled();
  });

  it("keeps a completed session distinct from a confirmed trial", async () => {
    const event = checkoutCompleted({ id: "cs_test_completed10", subscription: null });
    expect((await deliver(event)).status).toBe(200);
    await runDeferred();
    expect(lifecycle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ step: "checkout_completed", checkoutId: "cs_test_completed10" }));
    expect(recordTrial).not.toHaveBeenCalled();
  });
});

describe("checkout.session.completed", () => {
  it("hands the month's top-up to its own invocation, keyed by the checkout, and answers Stripe first", async () => {
    topUp.mockClear();
    resume.mockClear();
    deferred.length = 0;
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7 }];
    const res = await deliver(checkoutCompleted());
    expect(res.status).toBe(200);
    // Nothing paid runs inside the request Stripe is waiting on.
    expect(topUp).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    // What the checkout owes each site is written before Stripe gets its
    // answer, so a hand-off or a resume that is cut off leaves a record the
    // scheduled writer finishes from (lib/plan/resume-sweep.ts).
    const owed = writes.filter((w) => w.table === "workspaces" && "trial_resume_key" in w.row);
    expect(owed).toHaveLength(1);
    expect(owed[0].row).toEqual({ trial_resume_key: "sub_1", trial_resume_claimed_at: null, trial_resumed_at: null });
    expect(owed[0].filters[0]).toEqual(["account_id", "eq", "account-1"]);
    await runDeferred();
    // No trial on this checkout: the month is topped up, and drafting keeps
    // the scheduled writer's pace, as it always did.
    expect(resume).toHaveBeenCalledWith({ accountId: "account-1", key: "sub_1", draftWeek: false });
  });

  it("answers 500 when it cannot write what the checkout owes, so Stripe delivers the event again", async () => {
    resume.mockClear();
    deferred.length = 0;
    oweFails = true;
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7 }];
    await expect(deliver(checkoutCompleted())).rejects.toThrow(/could not record what the checkout opens/);
    // The plan and its status were written first and stand; nothing was handed off.
    expect(accountWrite().row).toMatchObject({ plan_status: "active" });
    expect(deferred).toHaveLength(0);
  });

  it("answers 500 when it cannot read the subscription, instead of recording a trial as a paid plan", async () => {
    // A null from a failed read used to mean "no trial": the checkout was
    // written as `active` with no trial end and the week was never drafted.
    resume.mockClear();
    deferred.length = 0;
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7 }];
    retrieveSubscription.mockRejectedValue(new Error("connect ETIMEDOUT"));
    await expect(deliver(checkoutCompleted())).rejects.toThrow(/could not read subscription sub_1/);
    expect(writes.filter((w) => w.table === "accounts")).toHaveLength(0);
    expect(deferred).toHaveLength(0);
    // Bounded, so one slow read cannot outlast Stripe's wait for the webhook.
    expect(retrieveSubscription.mock.calls.at(-1)?.[2]).toMatchObject({ timeout: expect.any(Number) });
  });

  it("answers 500 when it cannot record the subscription, and owes and dispatches nothing", async () => {
    // Everything after this write assumes it happened: a resume dispatched
    // against a still-gated account records "waiting for your trial" on every
    // owed entry and spends the checkout's one burst, and Stripe, told 200,
    // would never send the event again.
    resume.mockClear();
    deferred.length = 0;
    accountWriteFails = "connection reset";
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7 }];
    try {
      await expect(deliver(checkoutCompleted())).rejects.toThrow(/could not record the subscription on the account/);
      expect(writes.filter((w) => w.table === "workspaces" && "trial_resume_key" in w.row)).toHaveLength(0);
      expect(deferred).toHaveLength(0);
    } finally {
      accountWriteFails = null;
    }
  });

  it("writes the tier the subscription's price sells, not the column default", async () => {
    const res = await deliver(checkoutCompleted());
    expect(res.status).toBe(200);

    const { row, col, val } = accountWrite();
    expect(col).toBe("id");
    expect(val).toBe("account-1");
    // The regression: without this the row stays on 'starter' and the account
    // is metered at 100 articles rather than Agency's 400.
    expect(row.plan).toBe("growth");
    expect(row.plan_status).toBe("active");
    expect(row.stripe_customer_id).toBe("cus_1");
    expect(row.stripe_subscription_id).toBe("sub_1");
  });

  it("writes starter when starter is what was bought", async () => {
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: STARTER } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
    expect(accountWrite().row.plan).toBe("starter");
  });

  it("resolves a yearly price to its tier", async () => {
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: GROWTH_YEARLY } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "growth" } }));
    expect(accountWrite().row.plan).toBe("growth");
  });

  it("prefers the subscription's price over the session's metadata hint", async () => {
    // Metadata says Managed, the money says Agency. The money wins.
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: GROWTH } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
    expect(accountWrite().row.plan).toBe("growth");
  });

  it("falls back to the metadata hint when the price id is not one we sell", async () => {
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: "price_legacy" } }] } });
    await deliver(checkoutCompleted());
    expect(accountWrite().row.plan).toBe("growth");
  });

  it("leaves plan alone rather than guessing when nothing resolves", async () => {
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: "price_legacy" } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1" } }));
    const { row } = accountWrite();
    expect(row).not.toHaveProperty("plan");
    // Still records the purchase, so the later subscription event can find it.
    expect(row.plan_status).toBe("active");
  });

  it("ignores a metadata plan that is not a tier we sell", async () => {
    // A failed read no longer falls back (it answers 500 for a retry, above);
    // a price we do not sell is where the metadata hint is still read.
    retrieveSubscription.mockResolvedValue({ items: { data: [{ price: { id: "price_legacy" } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "enterprise" } }));
    expect(accountWrite().row).not.toHaveProperty("plan");
  });

  it("accepts client_reference_id when the session carries no account metadata", async () => {
    await deliver(
      checkoutCompleted({ metadata: { plan: "growth" }, client_reference_id: "account-2" }),
    );
    expect(accountWrite().val).toBe("account-2");
  });

  it("writes nothing when the session names no account", async () => {
    await deliver(checkoutCompleted({ metadata: {}, client_reference_id: null }));
    expect(writes).toHaveLength(0);
  });

  it("raises each site to the pace the purchased tier starts at", async () => {
    // The tier decides the target: a site that bought Account (growth) starts at
    // 21 a week. Before PLAN_DEFAULT_PACE every tier started at 7, so a customer
    // paying for 400 articles a month defaulted to about 30.
    workspaceRows = [
      // Never set, and sitting on the signup pace: both are the product's own
      // value, so both are raised.
      { id: "ws-1", auto_generate_weekly_limit: null },
      { id: "ws-4", auto_generate_weekly_limit: 7 },
      // Deliberately paused, a deliberate 2, and one already past the tier's
      // default: every one is somebody's choice, so left alone.
      { id: "ws-2", auto_generate_weekly_limit: 0 },
      { id: "ws-3", auto_generate_weekly_limit: 2 },
      { id: "ws-5", auto_generate_weekly_limit: 25 },
    ];
    await deliver(checkoutCompleted());
    const paced = writes.filter((w) => w.table === "workspaces" && "auto_generate_weekly_limit" in w.row);
    expect(paced.map((w) => w.val).sort()).toEqual(["ws-1", "ws-4"]);
    for (const w of paced) expect(w.row).toEqual({ auto_generate_weekly_limit: 21 });
  });
});

describe("customer.subscription.created", () => {
  it("is handled at all: it used to fall through the switch", async () => {
    await deliver(subscriptionEvent("created"));
    const { row } = accountWrite();
    expect(row.plan).toBe("growth");
    expect(row.plan_status).toBe("active");
    expect(row.stripe_customer_id).toBe("cus_1");
    expect(row.stripe_subscription_id).toBe("sub_1");
  });

  it("does not write a not-yet-paid status, which could arrive after checkout", async () => {
    // 3-D Secure creates the subscription `incomplete`; Stripe does not order
    // this against checkout.session.completed, so writing past_due here could
    // knock a live account backwards.
    await deliver(subscriptionEvent("created", { status: "incomplete" }));
    const { row } = accountWrite();
    expect(row).not.toHaveProperty("plan_status");
    expect(row.plan).toBe("growth");
  });

  it("takes the tier from its own metadata when the price is unknown", async () => {
    await deliver(
      subscriptionEvent("created", {
        items: { data: [{ price: { id: "price_legacy" } }] },
        metadata: { account_id: "account-1", plan: "starter" },
      }),
    );
    expect(accountWrite().row.plan).toBe("starter");
  });
});

describe("customer.subscription.updated / deleted", () => {
  it("still writes tier, status and period end", async () => {
    await deliver(
      subscriptionEvent("updated", { current_period_end: 1_800_000_000, status: "past_due" }),
    );
    const { row } = accountWrite();
    expect(row.plan).toBe("growth");
    expect(row.plan_status).toBe("past_due");
    expect(row.current_period_end).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(row.cancels_at).toBeNull();
  });

  it("records a scheduled cancellation and clears it on the delete", async () => {
    await deliver(
      subscriptionEvent("updated", { cancel_at_period_end: true, cancel_at: 1_800_000_000 }),
    );
    expect(accountWrite().row.cancels_at).toBe(new Date(1_800_000_000 * 1000).toISOString());

    writes.length = 0;
    await deliver(subscriptionEvent("deleted"));
    const { row } = accountWrite();
    expect(row.plan_status).toBe("canceled");
    expect(row.cancels_at).toBeNull();
  });

  it("matches on the stored subscription id when metadata has no account", async () => {
    await deliver(subscriptionEvent("updated", { metadata: {} }));
    const { col, val } = accountWrite();
    expect(col).toBe("stripe_subscription_id");
    expect(val).toBe("sub_1");
  });

  it("still resolves a subscription whose metadata carries the pre-085 key", async () => {
    // Stripe metadata is a snapshot taken at purchase. Every subscription
    // created before `agencies` became `accounts` (085, 2026-09-09) says
    // `agency_id`, and Stripe never rewrites it; the webhook must read both
    // keys for as long as one of those subscriptions is alive.
    await deliver(subscriptionEvent("updated", { metadata: { agency_id: "account-1" } }));
    const { col, val } = accountWrite();
    expect(col).toBe("id");
    expect(val).toBe("account-1");
  });

  it("does not write the ids on an update, only on a create", async () => {
    await deliver(subscriptionEvent("updated"));
    expect(accountWrite().row).not.toHaveProperty("stripe_customer_id");
  });

  it("follows the price after a plan switch, even when the metadata hint is stale", async () => {
    // `switchPlan` changes the price on the existing item; the `plan` hint in
    // metadata was written at the first purchase. The money says Agency.
    await deliver(
      subscriptionEvent("updated", {
        items: { data: [{ price: { id: GROWTH_YEARLY } }] },
        metadata: { account_id: "account-1", plan: "starter" },
      }),
    );
    expect(accountWrite().row.plan).toBe("growth");
  });

  describe("moving to and from Solo", () => {
    const move = (from: string, to: string) => {
      process.env.STRIPE_PRICE_SOLO = "price_solo_m";
      process.env.STRIPE_PRICE_SOLO_YEARLY = "price_solo_y";
      workspaceRows = [
        { id: "ws-1", auto_generate_weekly_limit: 14 },
        { id: "ws-2", auto_generate_weekly_limit: 2 },
        { id: "ws-3", auto_generate_weekly_limit: 1 },
      ];
      const event = subscriptionEvent("updated", { items: { data: [{ price: { id: to } }] } });
      (event as unknown as { data: { previous_attributes?: unknown } }).data.previous_attributes = { items: { data: [{ price: { id: from } }] } };
      accountRow = { id: "account-1", plan: "starter", plan_status: "active", payment_failed_at: null };
      return deliver(event);
    };
    const paces = () => writes.filter((w) => w.table === "workspaces" && "auto_generate_weekly_limit" in w.row).map((w) => w.row.auto_generate_weekly_limit);
    afterEach(() => {
      delete process.env.STRIPE_PRICE_SOLO;
      delete process.env.STRIPE_PRICE_SOLO_YEARLY;
    });

    it("down: writes the plan and slows only the site above its pace", async () => {
      await move(STARTER, "price_solo_y");
      expect(accountWrite().row.plan).toBe("solo");
      expect(paces()).toEqual([2]);
    });

    it("up: takes the site still at Solo's pace to the bigger plan's, and leaves the rest", async () => {
      await move("price_solo_m", STARTER);
      expect(accountWrite().row.plan).toBe("starter");
      expect(paces()).toEqual([14]);
    });
  });

  it("falls back to the hint only when the price is not one we sell", async () => {
    await deliver(
      subscriptionEvent("updated", {
        items: { data: [{ price: { id: "price_legacy" } }] },
        metadata: { account_id: "account-1", plan: "starter" },
      }),
    );
    expect(accountWrite().row.plan).toBe("starter");
  });

  it("clears the failed-payment mark when the subscription is active again", async () => {
    await deliver(subscriptionEvent("updated"));
    expect(accountWrite().row.payment_failed_at).toBeNull();
  });

  it("starts the grace window when the subscription goes past due without an invoice event", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(subscriptionEvent("updated", { status: "past_due" }));
    const rows = writes.filter((w) => w.table === "accounts");
    expect(rows).toHaveLength(2);
    expect(rows[0].row.plan_status).toBe("past_due");
    expect(rows[0].row).not.toHaveProperty("payment_failed_at");
    expect(rows[1].row).toEqual({ payment_failed_at: new Date(1_790_000_000 * 1000).toISOString() });
  });

  it("keeps the first failure's timestamp on a later past_due update", async () => {
    accountRow = { id: "account-1", plan_status: "past_due", payment_failed_at: "2026-09-01T00:00:00.000Z" };
    await deliver(subscriptionEvent("updated", { status: "past_due" }));
    expect(writes.filter((w) => w.table === "accounts")).toHaveLength(1);
  });

  it("reads the period end from the subscription item when the top level has none", async () => {
    // Since API 2025-03-31.basil the period end is on each item. Read only at
    // the top level, the column stayed null and the Billing page lost the date.
    await deliver(
      subscriptionEvent("updated", { items: { data: [{ price: { id: GROWTH }, current_period_end: 1_800_000_000 }] } }),
    );
    expect(accountWrite().row.current_period_end).toBe(new Date(1_800_000_000 * 1000).toISOString());
  });

  it("records an end set by a date alone, without cancel-at-period-end", async () => {
    // A dashboard cancel, or `cancel_at` through the API, reports
    // cancel_at_period_end: false. Unrecorded, a trial ended this way drafted
    // on to its last day and the Billing page showed no end date.
    await deliver(subscriptionEvent("updated", { cancel_at_period_end: false, cancel_at: 1_800_000_000 }));
    expect(accountWrite().row.cancels_at).toBe(new Date(1_800_000_000 * 1000).toISOString());
  });

  it("does not report a paused subscription as a failed payment", async () => {
    // Stripe pauses a subscription when a trial ends with no card, or from
    // the dashboard. Mapped to past_due with no payment_failed_at, dunning
    // read it as "lapsed" and the account saw "Payment failed" for a card
    // that never failed (PM-C-P2-1).
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(subscriptionEvent("updated", { status: "paused" }));
    const rows = writes.filter((w) => w.table === "accounts");
    expect(rows).toHaveLength(1);
    expect(rows[0].row.plan_status).toBe("inactive");
    expect(rows[0].row).not.toHaveProperty("payment_failed_at");
  });
});

// A subscription cancelled at period end makes no final invoice, so the last
// period's overage - pending items waiting for a next invoice - was never billed.
describe("the final period's overage", () => {
  it("is invoiced when the subscription ends", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    pendingItems.mockResolvedValue({ data: [{ id: "ii_1" }] });
    const res = await deliver(subscriptionEvent("deleted"));
    expect(res.status).toBe(200);
    expect(pendingItems).toHaveBeenCalledWith({ customer: "cus_1", pending: true, limit: 1 });
    expect(createInvoice).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_1", pending_invoice_items_behavior: "include", auto_advance: true }));
    expect(finalizeInvoice).toHaveBeenCalledWith("in_final");
  });

  // Checkout saves the card on the subscription, not as the customer's
  // invoice default; an invoice with no subscription would find no card.
  it("is charged to the ended subscription's card", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    pendingItems.mockResolvedValue({ data: [{ id: "ii_1" }] });
    await deliver(subscriptionEvent("deleted", { default_payment_method: "pm_card" }));
    expect(createInvoice).toHaveBeenCalledWith(expect.objectContaining({ default_payment_method: "pm_card" }));
  });

  it("makes no invoice when nothing is pending, and none on an ordinary update", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(subscriptionEvent("deleted"));
    expect(createInvoice).not.toHaveBeenCalled();
    pendingItems.mockResolvedValue({ data: [{ id: "ii_1" }] });
    await deliver(subscriptionEvent("updated"));
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it("answers 500 when the invoice cannot be made, so Stripe delivers the end again", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    pendingItems.mockResolvedValue({ data: [{ id: "ii_1" }] });
    createInvoice.mockRejectedValue(new Error("Stripe is down"));
    await expect(deliver(subscriptionEvent("deleted"))).rejects.toThrow(/final period's overage/);
  });

  it("does not retry for ever for a customer deleted at Stripe", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    pendingItems.mockRejectedValue(Object.assign(new Error("No such customer"), { code: "resource_missing" }));
    const res = await deliver(subscriptionEvent("deleted"));
    expect(res.status).toBe(200);
  });
});

describe("a plan change", () => {
  // The in-app switch writes the new tier to the row as soon as Stripe accepts
  // it, so the event arrived to a row that already said Agency and the change
  // email was skipped. The event's previous price says where it came from.
  it("emails an in-app switch whose row already carries the new tier", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null, plan: "growth" };
    await deliver(subscriptionEvent("updated", {}, { items: { data: [{ price: { id: STARTER } }] } }));
    expect(planChangedEmail).toHaveBeenCalledOnce();
    expect(planChangedEmail.mock.calls[0][2]).toMatchObject({ fromLabel: "Managed", toLabel: "Agency", upgrade: true, trialing: false });
  });

  it("sends nothing for a monthly/yearly switch on the same tier", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null, plan: "growth" };
    await deliver(subscriptionEvent("updated", { items: { data: [{ price: { id: GROWTH_YEARLY } }] } }, { items: { data: [{ price: { id: GROWTH } }] } }));
    expect(planChangedEmail).not.toHaveBeenCalled();
  });

  it("says it happened during the trial, when it did", async () => {
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter" };
    await deliver(subscriptionEvent("updated", { status: "trialing", trial_end: 1_790_604_800 }));
    expect(planChangedEmail.mock.calls[0][2]).toMatchObject({ trialing: true });
  });

  // An Agency site at 25 a week kept that pace on Managed until the month's
  // 100 were used and scheduled writing stopped dead.
  it("slows every site above the new tier's ceiling on a downgrade, and only those", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null, plan: "growth" };
    workspaceRows = [
      { id: "ws-fast", auto_generate_weekly_limit: 25 },
      { id: "ws-slow", auto_generate_weekly_limit: 3 },
    ];
    await deliver(subscriptionEvent("updated", { items: { data: [{ price: { id: STARTER } }] } }, { items: { data: [{ price: { id: GROWTH } }] } }));
    const paceWrites = writes.filter((w) => w.table === "workspaces" && "auto_generate_weekly_limit" in w.row);
    expect(paceWrites).toEqual([expect.objectContaining({ row: { auto_generate_weekly_limit: 23 }, val: "ws-fast" })]);
    expect(planChangedEmail.mock.calls[0][2]).toMatchObject({ upgrade: false });
  });

  it("leaves the pace alone on an upgrade", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null, plan: "starter" };
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 3 }];
    await deliver(subscriptionEvent("updated"));
    expect(writes.filter((w) => w.table === "workspaces")).toEqual([]);
  });
});

describe("the account pause ending on Stripe's side", () => {
  it("resumes the billing-paused workspaces when pause_collection is lifted", async () => {
    // Stripe's `resumes_at` clears the pause on the date and reports the old
    // value in previous_attributes. Our rows have to follow, or the customer
    // is billed for a month in which nothing is drafted.
    await deliver(
      subscriptionEvent("updated", { pause_collection: null }, { pause_collection: { behavior: "void" } }),
    );
    const resumed = writes.filter((w) => w.table === "workspaces");
    expect(resumed).toHaveLength(1);
    expect(resumed[0].row).toEqual({ status: "on", paused_until: null });
    expect(resumed[0].filters).toEqual([
      ["account_id", "eq", "account-1"],
      ["status", "eq", "paused"],
      ["paused_until", "not is", null],
    ]);
  });

  it("finds the account by subscription id when the metadata has none", async () => {
    accountRow = { id: "account-9" };
    await deliver(
      subscriptionEvent("updated", { metadata: {}, pause_collection: null }, { pause_collection: { behavior: "void" } }),
    );
    const resumed = writes.filter((w) => w.table === "workspaces");
    expect(resumed).toHaveLength(1);
    expect(resumed[0].filters[0]).toEqual(["account_id", "eq", "account-9"]);
  });

  it("leaves a pause alone on an ordinary update that merely carries pause_collection: null", async () => {
    // Every update to an unpaused subscription says pause_collection: null.
    // Acting on that would resume a pause written a moment ago, before
    // Stripe's own event for it arrives.
    await deliver(subscriptionEvent("updated", { pause_collection: null }, { cancel_at_period_end: true }));
    expect(writes.filter((w) => w.table === "workspaces")).toHaveLength(0);
  });

  it("does nothing while the pause is still on", async () => {
    await deliver(
      subscriptionEvent(
        "updated",
        { pause_collection: { behavior: "void", resumes_at: 1_800_000_000 } },
        { pause_collection: null },
      ),
    );
    expect(writes.filter((w) => w.table === "workspaces")).toHaveLength(0);
  });
});

describe("invoice.payment_failed", () => {
  it("marks the plan past due from the failed invoice's time", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(invoiceEvent("payment_failed"));
    const { row, col, val } = accountWrite();
    expect(col).toBe("id");
    expect(val).toBe("account-1");
    expect(row).toEqual({
      plan_status: "past_due",
      payment_failed_at: new Date(1_789_000_000 * 1000).toISOString(),
    });
  });

  it("is idempotent: a retry of the same run keeps the first failure's timestamp", async () => {
    accountRow = { id: "account-1", plan_status: "past_due", payment_failed_at: "2026-09-01T00:00:00.000Z" };
    await deliver(invoiceEvent("payment_failed"));
    expect(writes).toHaveLength(0);
  });

  it("does not turn an account that never paid into a past-due one", async () => {
    // A first checkout whose card bounced: `checkout.session.completed`
    // never fired, the row is inactive, and it stays so.
    accountRow = { id: "account-1", plan_status: "inactive", payment_failed_at: null };
    await deliver(invoiceEvent("payment_failed"));
    const { row } = accountWrite();
    expect(row).not.toHaveProperty("plan_status");
    expect(row).toHaveProperty("payment_failed_at");
  });

  it("matches by customer when the invoice names no subscription", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(invoiceEvent("payment_failed", { parent: null }));
    expect(accountWrite().row.plan_status).toBe("past_due");
  });

  it("writes nothing for an invoice no account owns", async () => {
    accountRow = null;
    await deliver(invoiceEvent("payment_failed"));
    expect(writes).toHaveLength(0);
  });

  it("tells a trial whose first charge failed that the plan is on hold, with no grace week", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    accountRow = {
      id: "account-1",
      plan_status: "trialing",
      payment_failed_at: null,
      trial_ends_at: new Date((nowSec - 3600) * 1000).toISOString(),
    };
    await deliver(invoiceEvent("payment_failed", { created: nowSec }));
    expect(accountWrite().row.plan_status).toBe("past_due");
    expect(paymentFailedEmail).toHaveBeenCalledTimes(1);
    expect(paymentFailedEmail.mock.calls[0][2]).toMatchObject({ firstCharge: true });
  });

  it("keeps the grace week in the email for a renewal after the trial was paid", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    accountRow = {
      id: "account-1",
      plan_status: "active",
      payment_failed_at: null,
      trial_ends_at: new Date((nowSec - 40 * 24 * 3600) * 1000).toISOString(),
    };
    await deliver(invoiceEvent("payment_failed", { created: nowSec }));
    expect(paymentFailedEmail).toHaveBeenCalledTimes(1);
    expect(paymentFailedEmail.mock.calls[0][2]).not.toHaveProperty("firstCharge");
  });
});

describe("invoice.paid", () => {
  it("only attributes a positive paid subscription invoice to the account", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(invoiceEvent("paid", { amount_paid: 0 }));
    await deliver(invoiceEvent("paid", { amount_paid: 6900, parent: null }));
    expect(lifecycle).not.toHaveBeenCalled();
    await deliver(invoiceEvent("paid", { amount_paid: 6900 }));
    expect(lifecycle).toHaveBeenCalledWith(expect.anything(), {
      step: "first_payment", accountId: "account-1", workspaceId: null, userId: null,
    });
  });

  it("reinstates a past-due plan and clears the mark", async () => {
    accountRow = { id: "account-1", plan_status: "past_due", payment_failed_at: "2026-09-01T00:00:00.000Z" };
    await deliver(invoiceEvent("paid"));
    expect(accountWrite().row).toEqual({ payment_failed_at: null, plan_status: "active" });
  });

  it("only clears the mark on an already-active plan, and is safe to replay", async () => {
    accountRow = { id: "account-1", plan_status: "active", payment_failed_at: null };
    await deliver(invoiceEvent("paid"));
    expect(accountWrite().row).toEqual({ payment_failed_at: null });
    writes.length = 0;
    await deliver(invoiceEvent("paid"));
    expect(accountWrite().row).toEqual({ payment_failed_at: null });
  });

  it("leaves a first purchase to checkout.session.completed", async () => {
    accountRow = { id: "account-1", plan_status: "inactive", payment_failed_at: null };
    await deliver(invoiceEvent("paid"));
    expect(accountWrite().row).not.toHaveProperty("plan_status");
  });
});

describe("request handling", () => {
  it("rejects an unsigned request without touching the database", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      new Request("https://app.altorank.co/api/webhooks/stripe", { method: "POST", body: "{}" }),
    );
    expect(res.status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("rejects a bad signature", async () => {
    constructEvent.mockImplementation(() => {
      throw new Error("no");
    });
    const { POST } = await import("../route");
    const res = await POST(post());
    expect(res.status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("acknowledges an event type it does not handle", async () => {
    const res = await deliver({ type: "charge.refunded", data: { object: {} } });
    expect(res.status).toBe(200);
    expect(writes).toHaveLength(0);
  });
});

describe("the seven-day card trial", () => {
  const TRIAL_END = 1_790_604_800; // seven days after the fixture's event time

  it("records a checkout that opened a trial as trialing, with its end", async () => {
    retrieveSubscription.mockResolvedValue({
      status: "trialing",
      trial_end: TRIAL_END,
      items: { data: [{ price: { id: STARTER } }] },
    });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
    expect(accountWrite().row).toMatchObject({
      plan_status: "trialing",
      plan: "starter",
      trial_ends_at: new Date(TRIAL_END * 1000).toISOString(),
    });
  });

  it("starts the rest of the week off the request, and the trial email says the week goes to the writer", async () => {
    // The top-up buys results pages and verdicts and can run for minutes; it
    // used to run inside this request, which Stripe times out and redelivers.
    // Now the email is sent in the request and the month and the week are
    // handed off after it, with the budget the inline fallback needs.
    process.env.CRON_SECRET = "cron-secret";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example";
    order.length = 0;
    deferred.length = 0;
    resume.mockClear();
    trialStarted.mockClear();
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7, auto_generate: true, status: "on" }];
    retrieveSubscription.mockResolvedValue({ status: "trialing", trial_end: TRIAL_END, items: { data: [{ price: { id: STARTER } }] } });
    try {
      await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
      await runDeferred();
    } finally {
      delete process.env.CRON_SECRET;
      delete process.env.NEXT_PUBLIC_APP_URL;
    }
    expect(order).toEqual(["email", "resume"]);
    expect(resume).toHaveBeenCalledWith({ accountId: "account-1", key: "sub_1", draftWeek: true });
    expect(trialStarted.mock.calls[0][2]).toMatchObject({ weekHandedOff: true });
    expect((await import("../route")).maxDuration).toBe(300);
  });

  it("records the funnel's trial for every site of the account, after Stripe has its answer", async () => {
    deferred.length = 0;
    recordTrial.mockClear();
    workspaceRows = [
      { id: "ws-1", auto_generate_weekly_limit: 7, auto_generate: true, status: "on" },
      { id: "ws-2", auto_generate_weekly_limit: 7, auto_generate: true, status: "on" },
    ];
    retrieveSubscription.mockResolvedValue({ status: "trialing", trial_end: TRIAL_END, items: { data: [{ price: { id: STARTER } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
    expect(recordTrial).not.toHaveBeenCalled();
    await runDeferred();
    expect(recordTrial).toHaveBeenCalledTimes(1);
    expect(recordTrial.mock.calls[0][1]).toEqual({ accountId: "account-1", workspaceIds: ["ws-1", "ws-2"], plan: "starter" });
  });

  it("records no trial for a checkout that bought a plan outright", async () => {
    deferred.length = 0;
    recordTrial.mockClear();
    retrieveSubscription.mockResolvedValue({ status: "active", items: { data: [{ price: { id: STARTER } }] } });
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
    await runDeferred();
    expect(recordTrial).not.toHaveBeenCalled();
  });

  it("quotes the yearly price to a yearly trialist, and the monthly one otherwise", async () => {
    const yearly = { status: "trialing", trial_end: TRIAL_END, items: { data: [{ price: { id: "price_starter_year", recurring: { interval: "year" } } }] } };
    retrieveSubscription.mockResolvedValue(yearly);
    trialStarted.mockClear();
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter", interval: "year" } }));
    expect(trialStarted.mock.calls[0][2]).toMatchObject({ planPrice: "€690 for the year" });

    retrieveSubscription.mockResolvedValue({ status: "trialing", trial_end: TRIAL_END, items: { data: [{ price: { id: STARTER, recurring: { interval: "month" } } }] } });
    trialStarted.mockClear();
    await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter", interval: "month" } }));
    expect(trialStarted.mock.calls[0][2]).toMatchObject({ planPrice: "€69" });
  });

  it("does not tell the person the week went to the writer when nothing will write it", async () => {
    // The claim the email makes is checked, not assumed: no site set to write
    // automatically (or every one paused), or an install that cannot hand a
    // draft off, and the email says only what the plan opens.
    retrieveSubscription.mockResolvedValue({ status: "trialing", trial_end: TRIAL_END, items: { data: [{ price: { id: STARTER } }] } });
    const cases: Array<{ rows: Row[]; env: boolean }> = [
      { rows: [{ id: "ws-1", auto_generate_weekly_limit: 7, auto_generate: false, status: "on" }], env: true },
      { rows: [{ id: "ws-1", auto_generate_weekly_limit: 7, auto_generate: true, status: "paused" }], env: true },
      { rows: [{ id: "ws-1", auto_generate_weekly_limit: 7, auto_generate: true, status: "on" }], env: false },
    ];
    for (const c of cases) {
      trialStarted.mockClear();
      workspaceRows = c.rows;
      if (c.env) {
        process.env.CRON_SECRET = "cron-secret";
        process.env.NEXT_PUBLIC_APP_URL = "https://app.example";
      }
      try {
        await deliver(checkoutCompleted({ metadata: { account_id: "account-1", plan: "starter" } }));
      } finally {
        delete process.env.CRON_SECRET;
        delete process.env.NEXT_PUBLIC_APP_URL;
      }
      expect(trialStarted.mock.calls[0][2]).toMatchObject({ weekHandedOff: false });
    }
  });

  it("records a checkout with no trial as active, with no trial end", async () => {
    await deliver(checkoutCompleted());
    const { row } = accountWrite();
    expect(row.plan_status).toBe("active");
    expect(row).not.toHaveProperty("trial_ends_at");
  });

  it("stamps the trial end from a subscription event too", async () => {
    accountRow = { id: "account-1", plan_status: "inactive", payment_failed_at: null };
    await deliver(subscriptionEvent("created", { status: "trialing", trial_end: TRIAL_END }));
    expect(accountWrite().row).toMatchObject({
      plan_status: "trialing",
      trial_ends_at: new Date(TRIAL_END * 1000).toISOString(),
    });
  });

  it("never clears the trial end once the trial converts", async () => {
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null };
    await deliver(subscriptionEvent("updated", { status: "active" }));
    const { row } = accountWrite();
    expect(row.plan_status).toBe("active");
    expect(row).not.toHaveProperty("trial_ends_at");
  });
});

describe("customer.subscription.trial_will_end", () => {
  // Read `agencies` after migration 085 renamed it: the read failed, the
  // handler took that for "no account" and the reminder three days before
  // the first charge never went out.
  it("finds the account in `accounts` and sends the reminder", async () => {
    trialEnding.mockClear();
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    const res = await deliver({ ...subscriptionEvent("updated", { status: "trialing", trial_end: 1_790_604_800 }), type: "customer.subscription.trial_will_end" });
    expect(res.status).toBe(200);
    expect(trialEnding).toHaveBeenCalledTimes(1);
    expect(trialEnding.mock.calls[0][1]).toBe("account-1");
    expect(trialEnding.mock.calls[0][2]).toMatchObject({ endsAt: new Date(1_790_604_800 * 1000).toISOString() });
    expect(trialEnding.mock.calls[0][3]).toBe("sub_1");
  });

  // The cancel dialog's extra days move `trial_end` on the same subscription,
  // and Stripe raises the event again for the new date. Both reach the email
  // with their own date, which is what its dedupe key now carries
  // (lib/email/lifecycle.ts, trialEndingSubjectId).
  it("asks for the reminder again after the trial is extended, with the new date", async () => {
    trialEnding.mockClear();
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    const first = 1_790_604_800;
    const extended = first + 7 * 24 * 60 * 60;
    await deliver({ ...subscriptionEvent("updated", { status: "trialing", trial_end: first }), type: "customer.subscription.trial_will_end" });
    await deliver({ ...subscriptionEvent("updated", { status: "trialing", trial_end: extended }), type: "customer.subscription.trial_will_end" });
    expect(trialEnding).toHaveBeenCalledTimes(2);
    expect(trialEnding.mock.calls.map((c) => (c[2] as { endsAt: string }).endsAt)).toEqual([
      new Date(first * 1000).toISOString(),
      new Date(extended * 1000).toISOString(),
    ]);
  });

  it("quotes the yearly price three days before a yearly trial's first charge", async () => {
    trialEnding.mockClear();
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    await deliver({
      ...subscriptionEvent("updated", {
        status: "trialing",
        trial_end: 1_790_604_800,
        items: { data: [{ price: { id: GROWTH_YEARLY, recurring: { interval: "year" } } }] },
      }),
      type: "customer.subscription.trial_will_end",
    });
    expect(trialEnding.mock.calls[0][2]).toMatchObject({ planLabel: "Agency", planPrice: "€1,990 for the year" });
  });

  it("sends no charge reminder for a trial we did not write for: its charge moved", async () => {
    trialEnding.mockClear();
    guarantee.mockResolvedValueOnce({ extended: true });
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    const res = await deliver({ ...subscriptionEvent("updated", { status: "trialing", trial_end: 1_790_604_800 }), type: "customer.subscription.trial_will_end" });
    expect(res.status).toBe(200);
    expect(guarantee).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ accountId: "account-1", sub: expect.objectContaining({ id: "sub_1" }) }));
    expect(trialEnding).not.toHaveBeenCalled();
  });

  it("fails when the guarantee could not be checked, so Stripe asks again before the charge", async () => {
    trialEnding.mockClear();
    guarantee.mockRejectedValueOnce(new Error("trial guarantee: could not count the trial's articles (down)"));
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    await expect(deliver({ ...subscriptionEvent("updated", { status: "trialing", trial_end: 1_790_604_800 }), type: "customer.subscription.trial_will_end" })).rejects.toThrow("could not count");
    expect(trialEnding).not.toHaveBeenCalled();
  });

  it("sends nothing for a trial ended by a date on or before its end", async () => {
    trialEnding.mockClear();
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    await deliver({
      ...subscriptionEvent("updated", { status: "trialing", trial_end: 1_790_604_800, cancel_at: 1_790_604_800 }),
      type: "customer.subscription.trial_will_end",
    });
    expect(trialEnding).not.toHaveBeenCalled();
  });

  it("sends nothing once the trial is set to cancel", async () => {
    trialEnding.mockClear();
    accountRow = { id: "account-1", plan_status: "trialing", payment_failed_at: null, plan: "starter", trial_ends_at: null };
    await deliver({ ...subscriptionEvent("updated", { status: "trialing", cancel_at_period_end: true }), type: "customer.subscription.trial_will_end" });
    expect(trialEnding).not.toHaveBeenCalled();
  });
});

describe("a write that fails answers 500 before anything follows it", () => {
  // checkout.session.completed already checked its account write; every other
  // write here dropped its error and answered 200, so Stripe never delivered
  // the event again and the account kept its old state - drafting on after a
  // trial cancel, a paid tier after a downgrade - while the emails that
  // follow the write went out as if it had landed.
  const account = { id: "account-1", plan: "starter", plan_status: "active", payment_failed_at: null, name: "Acme", cancels_at: null, trial_ends_at: null };

  it("customer.subscription.updated: the cancellation is not recorded, and nobody is emailed that it was", async () => {
    accountRow = { ...account };
    accountWriteFails = "connection reset";
    await expect(
      deliver(subscriptionEvent("updated", { cancel_at_period_end: true, cancel_at: 1_800_000_000 })),
    ).rejects.toThrow(/customer\.subscription\.updated: could not record the subscription on the account \(connection reset\)/);
    expect(cancelledEmail).not.toHaveBeenCalled();
    expect(planChangedEmail).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated: a plan switch that did not land sends no plan-changed email", async () => {
    accountRow = { ...account };
    accountWriteFails = "connection reset";
    await expect(deliver(subscriptionEvent("updated"))).rejects.toThrow(/could not record the subscription/);
    expect(planChangedEmail).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated and deleted: the same, matched by subscription id", async () => {
    accountWriteFails = "connection reset";
    await expect(deliver(subscriptionEvent("deleted", { metadata: {} }))).rejects.toThrow(/customer\.subscription\.deleted: could not record/);
  });

  it("customer.subscription.updated: a read of the account that failed is not an account with nothing to compare", async () => {
    accountReadFails = "timeout";
    await expect(deliver(subscriptionEvent("updated", { cancel_at_period_end: true, cancel_at: 1_800_000_000 }))).rejects.toThrow(/could not read the account \(timeout\)/);
    expect(writes).toHaveLength(0);
  });

  it("customer.subscription.updated: a grace window that did not start is delivered again, and no email quotes it", async () => {
    accountRow = { ...account };
    // The status write lands; the grace window's own write after it fails.
    graceWriteFails = "connection reset";
    await expect(deliver(subscriptionEvent("updated", { status: "past_due" }))).rejects.toThrow(/could not start the grace window/);
    expect(accountWrite().row.plan_status).toBe("past_due");
    expect(paymentFailedEmail).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated: a grace window that did not start holds back the plan-changed and cancellation emails too", async () => {
    // The retry of this event reads the row the first delivery wrote. Had the
    // change emails gone out before the failing write, and failed themselves,
    // the retry would see no change and never send them.
    accountRow = { ...account };
    graceWriteFails = "connection reset";
    await expect(
      deliver(subscriptionEvent("updated", { status: "past_due", cancel_at_period_end: true, cancel_at: 1_800_000_000 })),
    ).rejects.toThrow(/could not start the grace window/);
    expect(planChangedEmail).not.toHaveBeenCalled();
    expect(cancelledEmail).not.toHaveBeenCalled();
  });

  it("customer.subscription.updated: a failed lookup of the account whose pause ended sends no email first", async () => {
    accountRow = { ...account };
    pauseTargetReadFails = "timeout";
    await expect(
      deliver(
        subscriptionEvent(
          "updated",
          { metadata: {}, pause_collection: null, cancel_at_period_end: true, cancel_at: 1_800_000_000 },
          { pause_collection: { behavior: "void" } },
        ),
      ),
    ).rejects.toThrow(/could not find the account whose pause ended \(timeout\)/);
    expect(planChangedEmail).not.toHaveBeenCalled();
    expect(cancelledEmail).not.toHaveBeenCalled();
  });

  it("invoice.payment_failed: the failure is not recorded, and no email quotes a window that was never started", async () => {
    accountRow = { ...account };
    accountWriteFails = "connection reset";
    await expect(deliver(invoiceEvent("payment_failed"))).rejects.toThrow(/invoice\.payment_failed: could not record the failed payment/);
    expect(paymentFailedEmail).not.toHaveBeenCalled();
  });

  it("invoice.paid: a reinstatement that did not land is delivered again", async () => {
    accountRow = { ...account, plan_status: "past_due", payment_failed_at: "2026-09-20T00:00:00Z" };
    accountWriteFails = "connection reset";
    await expect(deliver(invoiceEvent("paid"))).rejects.toThrow(/invoice\.paid: could not reinstate the plan/);
  });

  it("invoice events: a failed read of the account is not an invoice nobody owns", async () => {
    accountReadFails = "timeout";
    await expect(deliver(invoiceEvent("paid"))).rejects.toThrow(/could not read the account by id \(timeout\)/);
    await expect(deliver(invoiceEvent("payment_failed"))).rejects.toThrow(/could not read the account/);
  });

  it("customer.subscription.trial_will_end: a failed read is not a trial with no account", async () => {
    accountReadFails = "timeout";
    await expect(
      deliver({ ...subscriptionEvent("updated", { status: "trialing" }), type: "customer.subscription.trial_will_end" }),
    ).rejects.toThrow(/could not read the account/);
    expect(trialEnding).not.toHaveBeenCalledWith(expect.anything(), "account-1", expect.anything(), expect.anything());
  });

  it("checkout.session.completed: a site left at the free pace owes and dispatches nothing", async () => {
    resume.mockClear();
    deferred.length = 0;
    workspaceRows = [{ id: "ws-1", auto_generate_weekly_limit: 7 }];
    paceWriteFails = "connection reset";
    await expect(deliver(checkoutCompleted())).rejects.toThrow(/could not raise a site to the plan's pace/);
    expect(writes.filter((w) => w.table === "workspaces" && "trial_resume_key" in w.row)).toHaveLength(0);
    expect(deferred).toHaveLength(0);
  });

  it("checkout.session.completed: a failed read of the sites is not an account with none", async () => {
    resume.mockClear();
    deferred.length = 0;
    sitesReadFails = "timeout";
    await expect(deliver(checkoutCompleted())).rejects.toThrow(/could not read the account's sites/);
    expect(deferred).toHaveLength(0);
  });
});

describe("the cancellation email for a trial", () => {
  it("says the trial is cancelled before its first charge when the cancel lands at the trial's end", async () => {
    accountRow = { id: "account-1", plan: "starter", plan_status: "trialing", payment_failed_at: null, name: "Acme", cancels_at: null, trial_ends_at: null };
    await deliver(subscriptionEvent("updated", { status: "trialing", trial_end: 1_800_000_000, cancel_at_period_end: true, cancel_at: 1_800_000_000 }));
    expect(cancelledEmail).toHaveBeenCalledTimes(1);
    expect(cancelledEmail.mock.calls[0][2]).toMatchObject({ trial: true, endsAt: new Date(1_800_000_000 * 1000).toISOString() });
  });

  it("is sent for the Billing page's own cancel, whose write reached the row before the event", async () => {
    // `cancelPlan` records `cancels_at` the moment Stripe answers; Stripe's
    // event follows. Compared only with the row, the change was invisible and
    // the in-app cancel sent nothing. The event says what it changed.
    const cancelsAt = new Date(1_800_000_000 * 1000).toISOString();
    accountRow = { id: "account-1", plan: "starter", plan_status: "trialing", payment_failed_at: null, name: "Acme", cancels_at: cancelsAt, trial_ends_at: cancelsAt };
    await deliver(
      subscriptionEvent(
        "updated",
        { status: "trialing", trial_end: 1_800_000_000, cancel_at_period_end: true, cancel_at: 1_800_000_000 },
        { cancel_at_period_end: false, cancel_at: null },
      ),
    );
    expect(cancelledEmail).toHaveBeenCalledTimes(1);
    expect(cancelledEmail.mock.calls[0][2]).toMatchObject({ trial: true, endsAt: cancelsAt });
    expect(cancelledEmail.mock.calls[0][3]).toBe("sub_1");
  });

  it("is not sent again by a later update that leaves the cancellation as it was", async () => {
    const cancelsAt = new Date(1_800_000_000 * 1000).toISOString();
    accountRow = { id: "account-1", plan: "starter", plan_status: "trialing", payment_failed_at: null, name: "Acme", cancels_at: cancelsAt, trial_ends_at: cancelsAt };
    await deliver(
      subscriptionEvent(
        "updated",
        { status: "trialing", trial_end: 1_800_000_000, cancel_at_period_end: true, cancel_at: 1_800_000_000 },
        { metadata: {} },
      ),
    );
    expect(cancelledEmail).not.toHaveBeenCalled();
  });

  it("is the paid plan's email for a paid subscription set to end", async () => {
    accountRow = { id: "account-1", plan: "growth", plan_status: "active", payment_failed_at: null, name: "Acme", cancels_at: null, trial_ends_at: null };
    await deliver(subscriptionEvent("updated", { cancel_at_period_end: true, cancel_at: 1_800_000_000 }));
    expect(cancelledEmail.mock.calls[0][2]).toMatchObject({ trial: false });
  });
});
