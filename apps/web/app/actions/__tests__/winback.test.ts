import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// The win-back offer in the cancel dialog, and cancelling a failing renewal
// ---------------------------------------------------------------------------
//
// Stripe and Supabase are mocks here: what is checked is what we ask Stripe
// for, what we record, and that every failure on the offer's side is a
// skipped offer rather than a blocked cancel.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  account: {} as Record<string, unknown>,
  offerRow: null as Record<string, unknown> | null,
  offerReadError: null as { message: string } | null,
  insertError: null as { code?: string; message: string } | null,
  inserts: [] as Record<string, unknown>[],
  deletes: [] as string[],
  accountWrites: [] as Record<string, unknown>[],
  feedbackInserts: 0,
}));

const stripe = vi.hoisted(() => ({
  retrieve: vi.fn(),
  update: vi.fn(),
  cancel: vi.fn(),
  coupon: vi.fn(),
}));

const mail = vi.hoisted(() => ({
  trialExtended: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  discount: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/email/lifecycle", () => ({
  notifyAccountPaused: vi.fn(async () => {}),
  notifyTrialExtended: (...a: unknown[]) => mail.trialExtended(...a),
  notifyWinbackDiscount: (...a: unknown[]) => mail.discount(...a),
}));
vi.mock("@/lib/auth/require-auth", () => ({
  requireAuth: vi.fn(async () => ({ accountId: "account-1", role: "owner", user: { id: "u1" } })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === "retention_offers") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: state.offerRow, error: state.offerReadError }) }),
          }),
          insert: async (row: Row) => {
            if (state.insertError) return { error: state.insertError };
            state.inserts.push(row);
            return { error: null };
          },
          delete: () => ({
            eq: (_c: string, id: string) => ({
              eq: async () => {
                state.deletes.push(id);
                return { error: null };
              },
            }),
          }),
        };
      }
      if (table === "accounts") {
        return {
          update: (row: Row) => {
            state.accountWrites.push(row);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      throw new Error(`unexpected service table ${table}`);
    },
  }),
  createClient: async () => ({
    from: (table: string) => {
      if (table === "cancellation_feedback") {
        return {
          insert: () => {
            state.feedbackInserts += 1;
            return { select: () => ({ single: async () => ({ data: { id: "fb1" }, error: null }) }) };
          },
        };
      }
      return { select: () => ({ eq: () => ({ single: async () => ({ data: state.account, error: null }) }) }) };
    },
  }),
}));

vi.mock("@/lib/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...actual,
    billingEnabled: true,
    getStripe: () => ({
      subscriptions: { retrieve: stripe.retrieve, update: stripe.update, cancel: stripe.cancel },
      coupons: { retrieve: stripe.coupon },
    }),
  };
});

const { getWinbackOffer, acceptWinbackOffer, declineWinbackOffer, cancelPlan } = await import("../retention");

const DAY = 24 * 60 * 60;
const NOW_S = Math.floor(Date.now() / 1000);
const TRIAL_END_S = NOW_S + 3 * DAY;

function trialingSub(extra: Row = {}): Row {
  return { id: "sub_1", status: "trialing", trial_end: TRIAL_END_S, cancel_at_period_end: false, cancel_at: null, currency: "eur", items: { data: [] }, ...extra };
}
function activeSub(extra: Row = {}): Row {
  return { id: "sub_1", status: "active", trial_end: null, cancel_at_period_end: false, cancel_at: null, pause_collection: null, discounts: [], currency: "eur", items: { data: [] }, ...extra };
}
const COUPON = { id: "WINBACK30", valid: true, percent_off: 30, amount_off: null, currency: null, duration: "repeating", duration_in_months: 3 };

beforeEach(() => {
  state.account = {
    id: "account-1",
    name: "Acme",
    plan: "starter",
    plan_status: "trialing",
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_1",
    current_period_end: "2026-12-10T00:00:00.000Z",
  };
  state.offerRow = null;
  state.offerReadError = null;
  state.insertError = null;
  state.inserts.length = 0;
  state.deletes.length = 0;
  state.accountWrites.length = 0;
  state.feedbackInserts = 0;
  for (const f of Object.values(stripe)) f.mockReset();
  mail.trialExtended.mockClear();
  mail.discount.mockClear();
  stripe.update.mockResolvedValue({});
  stripe.coupon.mockResolvedValue(COUPON);
  process.env.STRIPE_WINBACK_COUPON = "WINBACK30";
});

afterEach(() => {
  delete process.env.STRIPE_WINBACK_COUPON;
});

describe("getWinbackOffer, trialing", () => {
  it("offers seven more days from the trial's end at Stripe", async () => {
    stripe.retrieve.mockResolvedValue(trialingSub());
    const offer = await getWinbackOffer();
    expect(offer).toEqual({
      kind: "trial_extension",
      days: 7,
      trialEndsAt: new Date(TRIAL_END_S * 1000).toISOString(),
      newTrialEndsAt: new Date((TRIAL_END_S + 7 * DAY) * 1000).toISOString(),
    });
    // A trial is offered days, never the coupon.
    expect(stripe.coupon).not.toHaveBeenCalled();
  });

  it("is made once per account: a recorded offer (taken or not) means none", async () => {
    state.offerRow = { account_id: "account-1" };
    stripe.retrieve.mockResolvedValue(trialingSub());
    expect(await getWinbackOffer()).toBeNull();
    expect(stripe.retrieve).not.toHaveBeenCalled();
  });

  it("is skipped when the record cannot be read (no table yet), rather than guessed", async () => {
    state.offerReadError = { message: 'relation "public.retention_offers" does not exist' };
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is skipped when Stripe cannot be read, so cancel goes on as before", async () => {
    stripe.retrieve.mockRejectedValue(new Error("Stripe is down"));
    expect(await getWinbackOffer()).toBeNull();
  });
});

describe("getWinbackOffer, paid", () => {
  beforeEach(() => {
    state.account.plan_status = "active";
    stripe.retrieve.mockResolvedValue(activeSub());
  });

  it("describes the discount from the coupon Stripe returns", async () => {
    expect(await getWinbackOffer()).toEqual({
      kind: "discount",
      couponId: "WINBACK30",
      description: "30% off for the next 3 months",
    });
    expect(stripe.coupon).toHaveBeenCalledWith("WINBACK30");
  });

  it("follows the coupon, not a number in the code", async () => {
    stripe.coupon.mockResolvedValue({ ...COUPON, percent_off: null, amount_off: 2000, currency: "eur", duration: "once" });
    expect(await getWinbackOffer()).toMatchObject({ kind: "discount", description: "€20 off your next invoice" });
  });

  it("is skipped when STRIPE_WINBACK_COUPON is unset", async () => {
    delete process.env.STRIPE_WINBACK_COUPON;
    expect(await getWinbackOffer()).toBeNull();
    expect(stripe.coupon).not.toHaveBeenCalled();
  });

  it("is skipped when the coupon cannot be read", async () => {
    stripe.coupon.mockRejectedValue(Object.assign(new Error("No such coupon"), { code: "resource_missing" }));
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is skipped when the coupon is no longer valid", async () => {
    stripe.coupon.mockResolvedValue({ ...COUPON, valid: false });
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is skipped for an amount coupon in another currency", async () => {
    stripe.coupon.mockResolvedValue({ ...COUPON, percent_off: null, amount_off: 2000, currency: "usd", duration: "once" });
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is skipped when the subscription already has a discount it would replace", async () => {
    stripe.retrieve.mockResolvedValue(activeSub({ discounts: ["di_1"] }));
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is skipped for a paused subscription", async () => {
    stripe.retrieve.mockResolvedValue(activeSub({ pause_collection: { behavior: "void" } }));
    expect(await getWinbackOffer()).toBeNull();
  });

  it("is never made to a failing renewal", async () => {
    state.account.plan_status = "past_due";
    expect(await getWinbackOffer()).toBeNull();
    expect(stripe.retrieve).not.toHaveBeenCalled();
  });
});

describe("acceptWinbackOffer, trial extension", () => {
  beforeEach(() => {
    stripe.retrieve.mockResolvedValue(trialingSub());
  });

  it("moves the trial end by seven days with no proration, and records the offer", async () => {
    const r = await acceptWinbackOffer("trial_extension");
    const newEnd = TRIAL_END_S + 7 * DAY;
    expect(r).toEqual({ ok: true, kind: "trial_extension", trialEndsAt: new Date(newEnd * 1000).toISOString() });
    expect(stripe.update).toHaveBeenCalledWith("sub_1", { trial_end: newEnd, proration_behavior: "none" });
    expect(state.inserts).toEqual([
      expect.objectContaining({ account_id: "account-1", kind: "trial_extension", outcome: "accepted", decided_by: "u1", coupon_id: null }),
    ]);
    expect(state.accountWrites).toEqual([{ cancels_at: null, trial_ends_at: new Date(newEnd * 1000).toISOString() }]);
    expect(mail.trialExtended).toHaveBeenCalledWith(expect.anything(), "account-1", expect.objectContaining({ days: 7 }));
  });

  it("clears a scheduled cancel in the same update", async () => {
    stripe.retrieve.mockResolvedValue(trialingSub({ cancel_at_period_end: true, cancel_at: TRIAL_END_S }));
    await acceptWinbackOffer("trial_extension");
    expect(stripe.update).toHaveBeenCalledWith("sub_1", expect.objectContaining({ cancel_at_period_end: false }));
  });

  it("clears a dated cancel too", async () => {
    stripe.retrieve.mockResolvedValue(trialingSub({ cancel_at: TRIAL_END_S }));
    await acceptWinbackOffer("trial_extension");
    expect(stripe.update).toHaveBeenCalledWith("sub_1", expect.objectContaining({ cancel_at: "" }));
  });

  it("cannot be taken twice: a recorded offer refuses before Stripe is touched", async () => {
    state.offerRow = { account_id: "account-1" };
    const r = await acceptWinbackOffer("trial_extension");
    expect(r.ok).toBe(false);
    expect(stripe.update).not.toHaveBeenCalled();
  });

  it("cannot be taken twice at once: the claim's primary key decides the race", async () => {
    state.insertError = { code: "23505", message: "duplicate key value violates unique constraint" };
    const r = await acceptWinbackOffer("trial_extension");
    expect(r).toEqual({ ok: false, error: expect.stringContaining("already been used") });
    expect(stripe.update).not.toHaveBeenCalled();
  });

  it("releases the claim when Stripe refuses, so the offer is still there", async () => {
    stripe.update.mockRejectedValue(new Error("card_declined"));
    const r = await acceptWinbackOffer("trial_extension");
    expect(r.ok).toBe(false);
    expect(state.deletes).toEqual(["account-1"]);
    expect(state.accountWrites).toEqual([]);
    expect(mail.trialExtended).not.toHaveBeenCalled();
  });

  it("refuses a kind the server would not offer (a discount to a trial)", async () => {
    const r = await acceptWinbackOffer("discount");
    expect(r.ok).toBe(false);
    expect(stripe.update).not.toHaveBeenCalled();
  });

  it("does not fail when the confirmation email does", async () => {
    mail.trialExtended.mockRejectedValueOnce(new Error("resend down"));
    expect((await acceptWinbackOffer("trial_extension")).ok).toBe(true);
  });
});

describe("acceptWinbackOffer, discount", () => {
  beforeEach(() => {
    state.account.plan_status = "active";
    stripe.retrieve.mockResolvedValue(activeSub());
  });

  it("applies the configured coupon to the subscription and records it", async () => {
    const r = await acceptWinbackOffer("discount");
    expect(r).toEqual({ ok: true, kind: "discount", description: "30% off for the next 3 months" });
    expect(stripe.update).toHaveBeenCalledWith("sub_1", { discounts: [{ coupon: "WINBACK30" }] });
    expect(state.inserts).toEqual([expect.objectContaining({ kind: "discount", outcome: "accepted", coupon_id: "WINBACK30" })]);
    expect(state.accountWrites).toEqual([{ cancels_at: null }]);
    expect(mail.discount).toHaveBeenCalledWith(expect.anything(), "account-1", {
      planLabel: "Managed",
      description: "30% off for the next 3 months",
    });
  });

  it("is refused when the coupon has been unset since the dialog opened", async () => {
    delete process.env.STRIPE_WINBACK_COUPON;
    const r = await acceptWinbackOffer("discount");
    expect(r.ok).toBe(false);
    expect(stripe.update).not.toHaveBeenCalled();
    expect(state.inserts).toEqual([]);
  });
});

describe("declineWinbackOffer", () => {
  it("records the decline so the offer is not made again", async () => {
    expect(await declineWinbackOffer("trial_extension")).toEqual({ ok: true });
    expect(state.inserts).toEqual([
      expect.objectContaining({ account_id: "account-1", kind: "trial_extension", outcome: "declined", decided_by: "u1" }),
    ]);
  });

  it("never fails, even when the record cannot be written", async () => {
    state.insertError = { message: "connection refused" };
    expect(await declineWinbackOffer("discount")).toEqual({ ok: true });
  });

  it("ignores a kind that does not exist", async () => {
    expect(await declineWinbackOffer("free_forever")).toEqual({ ok: true });
    expect(state.inserts).toEqual([]);
  });
});

describe("cancelPlan on a failing renewal", () => {
  beforeEach(() => {
    state.account.plan_status = "past_due";
  });

  it("ends the subscription now, so the failed invoice is not retried into a charge", async () => {
    stripe.cancel.mockResolvedValue({ id: "sub_1", status: "canceled" });
    const r = await cancelPlan({ reason: "price" });
    expect(r).toEqual({ ok: true, cancelsAt: null, endedNow: true });
    expect(stripe.cancel).toHaveBeenCalledWith("sub_1");
    expect(stripe.update).not.toHaveBeenCalled();
    expect(state.feedbackInserts).toBe(1);
    expect(state.accountWrites).toEqual([{ plan_status: "canceled", cancels_at: null, payment_failed_at: null }]);
  });

  it("says the plan is not cancelled when Stripe refuses, and writes nothing", async () => {
    stripe.cancel.mockRejectedValue(new Error("boom"));
    const r = await cancelPlan({ reason: "price" });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("has not been cancelled") });
    expect(state.accountWrites).toEqual([]);
  });

  it("leaves a paid plan's cancel at the period end, as before", async () => {
    state.account.plan_status = "active";
    stripe.update.mockResolvedValue({ cancel_at: NOW_S + 10 * DAY });
    const r = await cancelPlan({ reason: "price" });
    expect(stripe.cancel).not.toHaveBeenCalled();
    expect(stripe.update).toHaveBeenCalledWith("sub_1", { cancel_at_period_end: true });
    expect(r).toMatchObject({ ok: true, cancelsAt: new Date((NOW_S + 10 * DAY) * 1000).toISOString() });
  });
});
