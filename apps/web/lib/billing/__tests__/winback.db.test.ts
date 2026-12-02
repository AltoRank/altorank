// ---------------------------------------------------------------------------
// The win-back offer on the local database
// ---------------------------------------------------------------------------
//
// Migration 124 (`retention_offers`) and the actions that write it, against
// real Postgres and PostgREST:
//
//   - the record is server-only: a signed-in owner, an editor and anon can
//     neither read nor write it, and the service role can
//   - one row per account: a second offer is refused by the primary key
//   - acceptWinbackOffer, run as the owner with Stripe stubbed, moves the
//     trial on the account and records the offer; a second accept and a
//     later decline change nothing
//   - after an extension the trial-ending reminder goes out again for the
//     new date, through the real webhook route and the real `sent_emails`
//     dedupe; a redelivery of either event still sends once
//
// Billing is switched on with a dummy key that never leaves the process:
// `getStripe` is replaced, and the mail provider is a spy. Seeds one account
// with invented names (acme-*.example, *.example.test addresses with a
// password made up here) and deletes it at the end.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { connectLocalStack } from "@/lib/__tests__/support/local-db";

process.env.STRIPE_SECRET_KEY = "sk_test_dummy_never_sent";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_local_winback_test";

const TAG = randomUUID().slice(0, 8);
const PASSWORD = `Winback-${TAG}-local-1!`;
const SUB = `sub_winback_${TAG}`;
const DAY = 24 * 60 * 60;
const TRIAL_END_S = Math.floor(Date.now() / 1000) + 3 * DAY;

const ctx = vi.hoisted(() => ({ accountId: "", userId: "", ownerClient: null as unknown }));
const stripe = vi.hoisted(() => ({ retrieve: vi.fn(), update: vi.fn(), coupon: vi.fn() }));
const sent = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));

vi.mock("@/lib/email/resend", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendTransactionalEmail: (...a: unknown[]) => sent(...a),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/require-auth", () => ({
  requireAuth: async () => ({ accountId: ctx.accountId, role: "owner", user: { id: ctx.userId } }),
}));
// The cookie client is the owner's real session; the service client is real.
vi.mock("@/lib/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createClient: async () => ctx.ownerClient,
}));
vi.mock("@/lib/stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...actual,
    billingEnabled: true,
    getStripe: () => ({
      subscriptions: { retrieve: stripe.retrieve, update: stripe.update },
      coupons: { retrieve: stripe.coupon },
      // The webhook verifies signatures with the real SDK.
      webhooks: new Stripe("sk_test_dummy_never_sent").webhooks,
    }),
  };
});

const STACK = await connectLocalStack();

function trialingSub(trialEnd: number): Record<string, unknown> {
  return { id: SUB, object: "subscription", status: "trialing", trial_end: trialEnd, cancel_at_period_end: false, cancel_at: null, currency: "eur", items: { data: [] } };
}

async function trialWillEnd(trialEnd: number): Promise<Response> {
  const payload = JSON.stringify({
    id: `evt_${TAG}_${Math.random().toString(36).slice(2)}`,
    object: "event",
    type: "customer.subscription.trial_will_end",
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        ...trialingSub(trialEnd),
        customer: `cus_${TAG}`,
        current_period_end: trialEnd,
        metadata: { account_id: ctx.accountId },
        pause_collection: null,
      },
    },
  });
  const header = new Stripe("sk_test_dummy_never_sent").webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET!,
  });
  const { POST } = await import("@/app/api/webhooks/stripe/route");
  return POST(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": header }, body: payload }));
}

describe.skipIf(!STACK)("the win-back offer on the local database", () => {
  let admin: SupabaseClient;
  let owner: SupabaseClient;
  let editor: SupabaseClient;
  const userIds: string[] = [];

  async function signedIn(name: string): Promise<{ id: string; client: SupabaseClient }> {
    const email = `acme-winback-${TAG}-${name}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (error || !data.user) throw new Error(`user: ${error?.message}`);
    userIds.push(data.user.id);
    const client = createClient(STACK!.url, STACK!.anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error: signInError } = await client.auth.signInWithPassword({ email, password: PASSWORD });
    if (signInError) throw new Error(`sign in: ${signInError.message}`);
    return { id: data.user.id, client };
  }

  beforeAll(async () => {
    admin = createClient(STACK!.url, STACK!.service, { auth: { persistSession: false, autoRefreshToken: false } });
    const o = await signedIn("owner");
    const e = await signedIn("editor");
    owner = o.client;
    editor = e.client;
    const { data: account, error } = await admin
      .from("accounts")
      .insert({
        name: `Acme winback ${TAG}`,
        slug: `acme-winback-${TAG}`,
        plan: "starter",
        plan_status: "trialing",
        trial_ends_at: new Date(TRIAL_END_S * 1000).toISOString(),
        stripe_customer_id: `cus_${TAG}`,
        stripe_subscription_id: SUB,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    ctx.accountId = account.id as string;
    ctx.userId = o.id;
    ctx.ownerClient = owner;
    const { error: mErr } = await admin.from("account_members").insert([
      { account_id: ctx.accountId, user_id: o.id, role: "owner" },
      { account_id: ctx.accountId, user_id: e.id, role: "editor" },
    ]);
    if (mErr) throw new Error(mErr.message);
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    if (ctx.accountId) {
      await admin.from("sent_emails").delete().eq("account_id", ctx.accountId);
      await admin.from("accounts").delete().eq("id", ctx.accountId);
    }
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  }, 60_000);

  it("keeps the record from every signed-in member and from anon", async () => {
    const anon = createClient(STACK!.url, STACK!.anon, { auth: { persistSession: false } });
    for (const client of [owner, editor, anon]) {
      const write = await client
        .from("retention_offers")
        .insert({ account_id: ctx.accountId, kind: "trial_extension", outcome: "accepted" });
      expect(write.error, "insert must be refused").not.toBeNull();
      const read = await client.from("retention_offers").select("account_id").eq("account_id", ctx.accountId);
      // No grant at all: refused, and never a row.
      expect(read.error).not.toBeNull();
      expect(read.data ?? []).toEqual([]);
    }
    const { count } = await admin.from("retention_offers").select("account_id", { count: "exact", head: true }).eq("account_id", ctx.accountId);
    expect(count).toBe(0);
  });

  it("extends the trial once, records it, and refuses a second accept or a later decline", async () => {
    stripe.retrieve.mockResolvedValue(trialingSub(TRIAL_END_S));
    stripe.update.mockResolvedValue({});
    const { acceptWinbackOffer, declineWinbackOffer, getWinbackOffer } = await import("@/app/actions/retention");

    expect(await getWinbackOffer()).toMatchObject({ kind: "trial_extension", days: 7 });
    const r = await acceptWinbackOffer("trial_extension");
    expect(r.ok).toBe(true);
    const newEnd = new Date((TRIAL_END_S + 7 * DAY) * 1000).toISOString();
    expect(stripe.update).toHaveBeenCalledWith(SUB, { trial_end: TRIAL_END_S + 7 * DAY, proration_behavior: "none" });

    const { data: row } = await admin.from("retention_offers").select("*").eq("account_id", ctx.accountId).single();
    expect(row).toMatchObject({ kind: "trial_extension", outcome: "accepted", subscription_id: SUB, decided_by: ctx.userId });
    expect(Date.parse(row!.trial_ends_after as string)).toBe(Date.parse(newEnd));

    const { data: account } = await admin.from("accounts").select("trial_ends_at, cancels_at").eq("id", ctx.accountId).single();
    expect(Date.parse(account!.trial_ends_at as string)).toBe(Date.parse(newEnd));
    expect(account!.cancels_at).toBeNull();

    // Once, ever.
    stripe.update.mockClear();
    expect(await getWinbackOffer()).toBeNull();
    expect((await acceptWinbackOffer("trial_extension")).ok).toBe(false);
    expect(stripe.update).not.toHaveBeenCalled();
    expect(await declineWinbackOffer("trial_extension")).toEqual({ ok: true });
    const { data: still } = await admin.from("retention_offers").select("outcome").eq("account_id", ctx.accountId);
    expect(still).toEqual([{ outcome: "accepted" }]);

    // The owner's own session cannot remove it either.
    await owner.from("retention_offers").delete().eq("account_id", ctx.accountId);
    const { count } = await admin.from("retention_offers").select("account_id", { count: "exact", head: true }).eq("account_id", ctx.accountId);
    expect(count).toBe(1);

    // And the primary key refuses a second row even to the service role.
    const dup = await admin.from("retention_offers").insert({ account_id: ctx.accountId, kind: "discount", outcome: "declined" });
    expect(dup.error?.code).toBe("23505");
  });

  it("sends the trial reminder again for the extended date, and once per date", async () => {
    sent.mockClear();
    const extended = TRIAL_END_S + 7 * DAY;
    expect((await trialWillEnd(TRIAL_END_S)).status).toBe(200);
    expect((await trialWillEnd(TRIAL_END_S)).status).toBe(200); // redelivery
    expect((await trialWillEnd(extended)).status).toBe(200);
    expect((await trialWillEnd(extended)).status).toBe(200); // redelivery
    const subjects = sent.mock.calls.map((c) => c[1] as string);
    expect(subjects).toHaveLength(2);
    expect(subjects[0]).not.toBe(subjects[1]);
    const { data: rows } = await admin.from("sent_emails").select("subject_id").eq("account_id", ctx.accountId).eq("email_type", "trial_ending");
    expect((rows ?? []).length).toBe(2);
  });

  it("goes with its account", async () => {
    const { data: temp } = await admin.from("accounts").insert({ name: `Acme temp ${TAG}`, slug: `acme-temp-${TAG}` }).select("id").single();
    await admin.from("retention_offers").insert({ account_id: temp!.id, kind: "trial_extension", outcome: "declined" });
    await admin.from("accounts").delete().eq("id", temp!.id);
    const { count } = await admin.from("retention_offers").select("account_id", { count: "exact", head: true }).eq("account_id", temp!.id);
    expect(count).toBe(0);
  });
});
