import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// createCheckoutSession: change the subscription, or start one?
// ---------------------------------------------------------------------------
//
// "Switch to Agency" on a paying account opened a fresh Checkout in
// `mode: "subscription"`. Stripe created a second subscription, the webhook's
// `customer.subscription.created` overwrote `stripe_subscription_id`, and the
// first subscription kept billing with nothing pointing at it.

const ready = vi.hoisted(() => vi.fn());
vi.mock("@/lib/onboarding/step-events", () => ({ recordOnboardingStep: ready }));
vi.mock("next/server", () => ({ after: (fn: () => void) => fn() }));

type Row = Record<string, unknown>;

let accountRow: Row = {};
// Writes made as AltoRank (service role). `accounts.plan` is guarded by
// migration 072's trigger, which refuses it to any signed-in user, so the
// tier can only be written this way.
const writes: { table: string; row: Row; col: string; val: unknown }[] = [];
// Writes made as the signed-in owner. The database answers a billing-column
// change here with 42501; the action must not send one.
const cookieWrites: { table: string; row: Row }[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({ single: () => Promise.resolve({ data: accountRow }) }),
      }),
      update: (row: Row) => ({
        eq: () => {
          cookieWrites.push({ table, row });
          return Promise.resolve({
            error: {
              code: "42501",
              message: "Billing and API-key columns on an account are set by AltoRank, not by a signed-in user",
            },
          });
        },
      }),
    }),
  }),
  createServiceClient: () => ({
    from: (table: string) => ({
      update: (row: Row) => ({
        eq: (col: string, val: unknown) => {
          writes.push({ table, row, col, val });
          return Promise.resolve({ error: null });
        },
      }),
    }),
  }),
}));

const { requireAuth, checkoutCreate, subRetrieve, subUpdate, portalCreate } = vi.hoisted(() => ({
  requireAuth: vi.fn(async () => ({ accountId: "account-1", role: "owner", user: { id: "u1" } })),
  checkoutCreate: vi.fn(),
  subRetrieve: vi.fn(),
  subUpdate: vi.fn(),
  portalCreate: vi.fn(),
}));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth }));
vi.mock("@/lib/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...actual,
    getStripe: () => ({
      checkout: { sessions: { create: checkoutCreate } },
      subscriptions: { retrieve: subRetrieve, update: subUpdate },
      billingPortal: { sessions: { create: portalCreate } },
    }),
  };
});

const STARTER = "price_starter_month";
const GROWTH = "price_growth_month";

async function choose(plan: "starter" | "growth", interval: "month" | "year" = "month") {
  const { createCheckoutSession } = await import("../billing");
  return createCheckoutSession(plan, interval);
}

beforeEach(() => {
  writes.length = 0;
  cookieWrites.length = 0;
  accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: null, plan_status: "inactive" };
  checkoutCreate.mockReset();
  checkoutCreate.mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_1" });
  subRetrieve.mockReset();
  subRetrieve.mockResolvedValue({ items: { data: [{ id: "si_1", price: { id: STARTER } }] } });
  subUpdate.mockReset();
  subUpdate.mockResolvedValue({});
  portalCreate.mockReset();
  portalCreate.mockResolvedValue({ url: "https://billing.stripe.com/p/session_1" });
  process.env.STRIPE_PRICE_STARTER = STARTER;
  process.env.STRIPE_PRICE_GROWTH = GROWTH;
  process.env.STRIPE_PRICE_GROWTH_YEARLY = "price_growth_year";
});

describe("first purchase", () => {
  it("can join the server session to the hosted handoff without the payment URL in the event", async () => {
    const id = "cs_test_checkout0001";
    const url = "https://checkout.stripe.com/c/pay/" + id;
    checkoutCreate.mockResolvedValueOnce({ id, url });
    expect(await choose("growth")).toEqual({ ok: true, url, sessionId: id });
    expect(ready).toHaveBeenCalledWith(expect.anything(), {
      step: "checkout_ready", accountId: "account-1", userId: "u1", workspaceId: null,
      checkoutId: id, props: { checkout: "hosted", plan: "growth", interval: "month" },
    });
  });

  it("opens Checkout when the account has no subscription", async () => {
    // A result, not a bare string: these actions return `{ ok }` so a Stripe
    // refusal can reach the person as a sentence instead of a Next.js digest.
    const result = await choose("growth");
    expect(result).toEqual({ ok: true, url: "https://checkout.stripe.com/c/pay/cs_1" });
    expect(checkoutCreate).toHaveBeenCalledOnce();
    expect(checkoutCreate.mock.calls[0][0]).toMatchObject({
      mode: "subscription",
      line_items: [{ price: GROWTH, quantity: 1 }],
      customer: "cus_1",
    });
    expect(subUpdate).not.toHaveBeenCalled();
  });

  it("sends a cancelled checkout back with the destination it was opened for, marked as Stripe's back link", async () => {
    const { createCheckoutSession } = await import("../billing");
    await createCheckoutSession("growth", "month", "/connect/google");
    expect(checkoutCreate.mock.calls[0][0].cancel_url).toMatch(/\/checkout\/cancelled\?next=%2Fconnect%2Fgoogle&from=stripe$/);
  });

  it("opens Checkout again when the stored subscription is canceled", async () => {
    // The id is stale: Stripe will not bill it again, so there is nothing to
    // update and a new subscription is the right thing.
    accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", plan_status: "canceled" };
    await choose("starter");
    expect(checkoutCreate).toHaveBeenCalledOnce();
    expect(subUpdate).not.toHaveBeenCalled();
  });
});

describe("plan switch on a live subscription", () => {
  beforeEach(() => {
    accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", plan_status: "active" };
  });

  it("updates the existing item to the new price, prorated, and never opens Checkout", async () => {
    const result = await choose("growth");

    expect(checkoutCreate).not.toHaveBeenCalled();
    expect(subRetrieve).toHaveBeenCalledWith("sub_1");
    expect(subUpdate).toHaveBeenCalledOnce();
    expect(subUpdate).toHaveBeenCalledWith("sub_1", {
      // `id` names the item being replaced; without it Stripe adds a second
      // item and bills both.
      items: [{ id: "si_1", price: GROWTH }],
      proration_behavior: "create_prorations",
      metadata: { account_id: "account-1", plan: "growth", interval: "month" },
    });
    expect(result).toEqual({
      ok: true,
      url: `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/settings/billing?status=switched`,
    });
  });

  it("writes the new tier to the row at once, ahead of the webhook, as AltoRank", async () => {
    // 072's trigger refuses `plan` to the owner (42501). Through the cookie
    // client this write was a silent no-op and the Billing page kept naming
    // the old tier until the webhook landed.
    await choose("growth");
    expect(writes).toEqual([{ table: "accounts", row: { plan: "growth" }, col: "id", val: "account-1" }]);
    expect(cookieWrites).toHaveLength(0);
  });

  it("switches the interval on the same subscription too", async () => {
    await choose("growth", "year");
    expect(subUpdate.mock.calls[0][1].items).toEqual([{ id: "si_1", price: "price_growth_year" }]);
  });

  it("switches in place while a renewal is failing, rather than starting a second subscription", async () => {
    accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", plan_status: "past_due" };
    await choose("growth");
    expect(checkoutCreate).not.toHaveBeenCalled();
    expect(subUpdate).toHaveBeenCalledOnce();
  });

  it("does nothing when the subscription is already on that price", async () => {
    subRetrieve.mockResolvedValue({ items: { data: [{ id: "si_1", price: { id: GROWTH } }] } });
    await choose("growth");
    expect(subUpdate).not.toHaveBeenCalled();
    expect(checkoutCreate).not.toHaveBeenCalled();
  });

  it("refuses anyone but the owner, like every other billing change", async () => {
    requireAuth.mockRejectedValueOnce(new Error("Forbidden"));
    await expect(choose("growth")).rejects.toThrow("Forbidden");
    expect(subUpdate).not.toHaveBeenCalled();
    expect(checkoutCreate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// When Stripe refuses
// ---------------------------------------------------------------------------
//
// These actions used to throw, and Next.js replaces a thrown server-action
// message with an opaque digest in production - so the two buttons that take
// money were the ones with no way to say why they had not. They return a
// result instead; the client sets `window.location` on `ok` and shows `error`
// otherwise.
//
// The message is ours rather than Stripe's on purpose. Driving the local stack
// against an invalid key surfaced "Invalid API Key provided:
// sk_test_********ess2" into the UI - a sentence naming our own configuration
// that no customer can act on. What they can act on is: nothing was charged.

describe("a Stripe refusal reaches the person who pressed the button", () => {
  it("says nothing was charged when Checkout cannot be opened", async () => {
    checkoutCreate.mockRejectedValueOnce(new Error("Invalid API Key provided: sk_test_********ess2"));
    const result = await choose("growth");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.error).toContain("Checkout could not be opened");
    expect(result.error).toContain("Nothing has been charged");
    // Never Stripe's own words, and never our key.
    expect(result.error).not.toContain("sk_test");
    expect(result.error).not.toContain("Invalid API Key");
  });

  it("says so when the plan switch is refused, and does not move the tier", async () => {
    accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", plan_status: "active" };
    subUpdate.mockRejectedValueOnce(new Error("card_declined"));
    const result = await choose("growth");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.error).toContain("The plan could not be switched");
    // The optimistic `accounts.plan` write is downstream of the Stripe call,
    // so a refusal must leave the customer on the tier they are paying for.
    expect(writes).toHaveLength(0);
  });

  it("refuses the portal in words when there is no billing account yet", async () => {
    accountRow = { stripe_customer_id: null, stripe_subscription_id: null };
    const { createBillingPortalSession } = await import("../billing");
    const result = await createBillingPortalSession("payment_method");
    expect(result).toEqual({ ok: false, error: "There is no billing account yet — choose a plan first." });
  });

  it("says the portal could not be opened rather than throwing a digest", async () => {
    accountRow = { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" };
    portalCreate.mockRejectedValueOnce(new Error("Invalid API Key provided: sk_test_********ess2"));
    const { createBillingPortalSession } = await import("../billing");
    const result = await createBillingPortalSession("payment_method");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.error).toContain("The billing portal could not be opened");
    expect(result.error).toContain("nothing about your account has changed");
    expect(result.error).not.toContain("sk_test");
  });

  // Not covered here: the "no price configured" branch. PLAN_PRICE_IDS is
  // built from env at module load - unlike planForPriceId, which re-reads it
  // per call so a rotated id takes effect on the next webhook - so a test
  // cannot unset one after importing the action.
});

describe("the seven-day card trial", () => {
  it("adds trial days and insists on a card for a first subscription", async () => {
    await choose("starter");
    expect(checkoutCreate.mock.calls[0][0]).toMatchObject({
      payment_method_collection: "always",
      subscription_data: {
        trial_period_days: 7,
        trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
      },
    });
  });

  it("does not trial an account that already had one", async () => {
    accountRow = {
      stripe_customer_id: "cus_1",
      stripe_subscription_id: null,
      plan_status: "canceled",
      trial_ends_at: "2026-09-16T00:00:00Z",
    };
    await choose("starter");
    const args = checkoutCreate.mock.calls[0][0];
    expect(args.payment_method_collection).toBeUndefined();
    expect(args.subscription_data.trial_period_days).toBeUndefined();
  });
});

// Session parameter rules are tested here; durable reservation is tested in checkout-attempt.test.ts.
vi.mock("@/lib/billing/checkout-attempt", () => ({ createPendingCheckout: async (_account: string, params: unknown) => {
  const { getStripe } = await import("@/lib/stripe");
  return getStripe().checkout.sessions.create(params as never);
} }));

describe("Solo", () => {
  it("cannot be bought while its prices are not set, and Stripe is not asked", async () => {
    delete process.env.STRIPE_PRICE_SOLO;
    delete process.env.STRIPE_PRICE_SOLO_YEARLY;
    expect(await choose("solo" as never)).toMatchObject({ ok: false, error: expect.stringContaining("Nothing was charged") });
    expect(checkoutCreate).not.toHaveBeenCalled();
    expect(subUpdate).not.toHaveBeenCalled();
  });
});
