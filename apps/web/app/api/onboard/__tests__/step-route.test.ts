import { describe, it, expect, vi, beforeEach } from "vitest";

// POST /api/onboard/step: signed in, a member of the workspace's account, a
// step it knows. The write itself is lib/onboarding/step-events.ts.

const { user, workspace, member, record, scoped, run, article } = vi.hoisted(() => ({
  article: { value: null as null | { id: string; workspace_id: string } },
  user: { value: null as null | { id: string; created_at: string } },
  workspace: { value: null as null | { id: string; account_id: string } },
  member: { value: null as null | { id: string; role?: string } },
  record: vi.fn(async () => true),
  scoped: { value: null as string | null },
  run: { value: null as null | { status: string } },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: user.value } }) },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => ({ data: table === "workspaces" ? workspace.value : table === "onboarding_runs" ? run.value : table === "articles" ? article.value : member.value, error: null });
      return q;
    },
  }),
  createServiceClient: () => ({ service: true }),
}));
vi.mock("@/lib/workspace-scope", () => ({ getScopedWorkspaceId: async () => scoped.value }));
const owned = vi.hoisted(() => vi.fn(async (_db: unknown, _account: string, raw: unknown) => (raw === "cs_test_ours000000000000" ? raw : undefined)));
vi.mock("@/lib/onboarding/step-events", () => ({
  recordOnboardingStep: (...a: unknown[]) => record(...(a as [])),
  ownedCheckoutSession: (...a: [unknown, string, unknown]) => owned(...a),
}));
const visit = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/onboarding/gate-visits", () => ({ recordGateVisit: (...a: unknown[]) => visit(...(a as [])) }));
const impersonation = vi.hoisted(() => ({ value: null as null | { targetEmail: string } }));
vi.mock("@/lib/auth/impersonation", () => ({ getImpersonation: async () => impersonation.value }));

const preview = vi.hoisted(() => ({ on: false, gate: "gated" as "gated" | "open" }));
vi.mock("@/lib/billing/free-preview", () => ({ freePreviewEnabled: () => preview.on }));
const trialGate = vi.hoisted(() => vi.fn(async () => "gated" as string));
vi.mock("@/lib/billing/body-lock", () => ({ sessionTrialGate: (...a: unknown[]) => trialGate(...(a as [])) }));
const written = vi.hoisted(() => vi.fn(async () => ({ title: "Blog post checklist" }) as null | { title: string }));
vi.mock("@/lib/email/gate-followups", () => ({ gateFollowupFacts: (...a: unknown[]) => written(...(a as [])) }));

import { POST } from "../step/route";

const A = "11111111-2222-4333-8444-555555555555";

const post = (body: unknown) =>
  POST(new Request("https://app.example/api/onboard/step", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never);

beforeEach(() => {
  user.value = { id: "u1", created_at: new Date(Date.now() - 120_000).toISOString() };
  workspace.value = { id: "ws1", account_id: "acc1" };
  member.value = { id: "m1", role: "owner" };
  scoped.value = "ws1";
  written.mockReset();
  written.mockImplementation(async () => ({ title: "Blog post checklist" }));
  run.value = { status: "done" };
  impersonation.value = null;
  article.value = null;
  record.mockClear();
  owned.mockClear();
  visit.mockClear();
  preview.on = false;
  trialGate.mockReset();
  trialGate.mockImplementation(async () => preview.gate);
  preview.gate = "gated";
});

describe("POST /api/onboard/step", () => {
  it("refuses a caller who is not signed in", async () => {
    user.value = null;
    expect((await post({ step: "wizard_opened" })).status).toBe(401);
    expect(record).not.toHaveBeenCalled();
  });

  it("refuses a step it does not know", async () => {
    expect((await post({ step: "anything" })).status).toBe(400);
  });

  it("refuses a workspace the caller cannot see, or whose account they are not in", async () => {
    workspace.value = null;
    expect((await post({ step: "wizard_opened", workspaceId: "ws-other" })).status).toBe(404);
    workspace.value = { id: "ws2", account_id: "acc2" };
    member.value = null;
    expect((await post({ step: "wizard_opened", workspaceId: "ws2" })).status).toBe(403);
    expect(record).not.toHaveBeenCalled();
  });

  it("records the step for the scoped workspace, with the gate's seconds since signup worked out on the server", async () => {
    expect((await post({ step: "gate_shown", ms: 5 })).status).toBe(204);
    expect(record).toHaveBeenCalledWith({ service: true }, expect.objectContaining({ workspaceId: "ws1", accountId: "acc1", userId: "u1", step: "gate_shown" }));
    const input = (record.mock.calls[0] as unknown as [unknown, { secondsSinceSignup: number }])[1];
    expect(input.secondsSinceSignup).toBeGreaterThanOrEqual(119);
    expect(input.secondsSinceSignup).toBeLessThan(200);
  });

  it("never takes the server's own step from the browser, nor the gate before a run has reached it", async () => {
    expect((await post({ step: "run_started" })).status).toBe(400);
    run.value = { status: "running" };
    expect((await post({ step: "gate_shown" })).status).toBe(204);
    run.value = null;
    expect((await post({ step: "gate_shown" })).status).toBe(204);
    expect(record).not.toHaveBeenCalled();
    // Other steps are not held to the run.
    await post({ step: "wizard_opened" });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("records the day's visit to the gate even while the run's tail still says running, and only for the gate", async () => {
    run.value = { status: "running" };
    await post({ step: "gate_shown" });
    expect(visit).toHaveBeenCalledWith({ service: true }, { workspaceId: "ws1", accountId: "acc1" });
    visit.mockClear();
    await post({ step: "offer_seen" });
    expect(visit).not.toHaveBeenCalled();
    impersonation.value = { targetEmail: "owner@acme-agency.example" };
    await post({ step: "gate_shown" });
    expect(visit).not.toHaveBeenCalled();
  });

  it("records the visit when a workspace opens in the free preview, which has no gate to show", async () => {
    preview.on = true;
    expect((await post({ step: "preview_opened", workspaceId: "ws1" })).status).toBe(204);
    expect(visit).toHaveBeenCalledWith({ service: true }, { workspaceId: "ws1", accountId: "acc1" });
    expect(trialGate).toHaveBeenCalledWith("acc1", null);
    expect(record).toHaveBeenCalledWith({ service: true }, expect.objectContaining({ step: "preview_opened" }));
    // Asked the way the sweep asks: of this site, with the service client.
    expect(written).toHaveBeenCalledWith({ service: true }, "ws1", null);
  });

  it("does not start the follow-ups from a teammate's visit: the emails are about a draft only the owner can open", async () => {
    preview.on = true;
    member.value = { id: "m2", role: "editor" };
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    member.value = { id: "m3", role: "admin" };
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    expect(visit).not.toHaveBeenCalled();
    expect(written).not.toHaveBeenCalled();
    // The step itself is still kept: it is the funnel's, not the emails'.
    expect(record).toHaveBeenCalledTimes(2);
  });

  it("does not start the follow-up windows before there is a draft to follow up on", async () => {
    preview.on = true;
    written.mockImplementation(async () => null);
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    written.mockImplementationOnce(async () => { throw new Error("could not read the run"); });
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    expect(visit).not.toHaveBeenCalled();
    // The draft lands; the next time the owner opens the workspace is the visit.
    written.mockImplementation(async () => ({ title: "Blog post checklist" }));
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    expect(visit).toHaveBeenCalledTimes(1);
  });

  it("takes no visit from that step with the preview off, on an account past the gate, or when the gate cannot be read", async () => {
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    expect(trialGate).not.toHaveBeenCalled();
    preview.on = true;
    preview.gate = "open";
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    trialGate.mockImplementationOnce(async () => { throw new Error("quota: could not read"); });
    expect((await post({ step: "preview_opened" })).status).toBe(204);
    expect(visit).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(3);
  });

  it("carries a timed step's milliseconds and nothing the browser makes up", async () => {
    await post({ step: "site_read_finished", ms: 4200, workspaceId: "ws1", email: "someone@acme.example" });
    const input = (record.mock.calls[0] as unknown as [unknown, Record<string, unknown>])[1];
    expect(input).toMatchObject({ step: "site_read_finished", ms: 4200, secondsSinceSignup: null });
    expect(JSON.stringify(input)).not.toContain("someone@");
  });

  it("writes nothing while an operator is viewing as the account: the step is the customer's to reach", async () => {
    impersonation.value = { targetEmail: "owner@acme-agency.example" };
    expect((await post({ step: "site_read_finished" })).status).toBe(204);
    expect(record).not.toHaveBeenCalled();
  });

  it("never takes the trial or an approval from the browser: Stripe and the server say those", async () => {
    expect((await post({ step: "trial_started" })).status).toBe(400);
    expect((await post({ step: "article_approved", articleId: A })).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });

  it("keeps a step's words on its list and drops the rest", async () => {
    await post({ step: "setup_ending_shown", workspaceId: "ws1", props: { ending: "nothing-planned", note: "someone@acme.example" } });
    await post({ step: "offer_seen", props: { viewport: "1280x720" } });
    const [ending, offer] = record.mock.calls.map((c) => (c as unknown as [unknown, Record<string, unknown>])[1]);
    expect(ending).toMatchObject({ step: "setup_ending_shown", workspaceId: "ws1", props: { ending: "nothing-planned" } });
    expect(offer).toMatchObject({ step: "offer_seen", props: {} });
    expect(JSON.stringify(record.mock.calls)).not.toContain("someone@");
  });

  it("finds an article step's site from the article, through the person's own client", async () => {
    article.value = { id: A, workspace_id: "ws1" };
    scoped.value = "ws-other";
    expect((await post({ step: "article_copied", articleId: A, workspaceId: "ws-forged", props: { format: "markdown", surface: "publish_panel" } })).status).toBe(204);
    expect(record).toHaveBeenCalledWith(
      { service: true },
      expect.objectContaining({ workspaceId: "ws1", accountId: "acc1", step: "article_copied", articleId: A, props: { format: "markdown", surface: "publish_panel" } }),
    );
  });

  it("takes Next up's click as an article step: the site is the draft's", async () => {
    article.value = { id: A, workspace_id: "ws1" };
    expect((await post({ step: "next_up_clicked", articleId: A, props: { target: "draft" } })).status).toBe(204);
    expect(record).toHaveBeenCalledWith({ service: true }, expect.objectContaining({ workspaceId: "ws1", step: "next_up_clicked", articleId: A, props: { target: "draft" } }));
    expect((await post({ step: "next_up_clicked", props: { target: "draft" } })).status).toBe(400);
  });

  it("refuses an article step without an article id, or with one the person cannot see", async () => {
    expect((await post({ step: "article_opened", props: { from: "setup" } })).status).toBe(400);
    expect((await post({ step: "article_opened", articleId: "../etc", props: { from: "setup" } })).status).toBe(400);
    article.value = null;
    expect((await post({ step: "article_opened", articleId: A, props: { from: "setup" } })).status).toBe(404);
    expect(record).not.toHaveBeenCalled();
  });

  it("keeps a checkout step's Stripe session only when it is the account's own", async () => {
    await post({ step: "checkout_closed", checkoutId: "cs_test_ours000000000000", props: { how: "escape", surface: "price_box", viewport: "mobile" } });
    await post({ step: "checkout_failed", checkoutId: "cs_test_someone_elses0000", props: { stage: "mount", surface: "sticky_bar" } });
    expect(owned).toHaveBeenCalledWith({ service: true }, "acc1", "cs_test_ours000000000000");
    const [closed, failed] = record.mock.calls.map((c) => (c as unknown as [unknown, Record<string, unknown>])[1]);
    expect(closed).toMatchObject({ step: "checkout_closed", checkoutId: "cs_test_ours000000000000", props: { how: "escape", surface: "price_box", viewport: "mobile" } });
    expect(failed).toMatchObject({ step: "checkout_failed", checkoutId: null, props: { stage: "mount", surface: "sticky_bar" } });
  });

  it("requires a verified account session for the handoff and reserves outcomes for Stripe", async () => {
    for (const step of ["checkout_expired", "checkout_completed", "checkout_ready"]) {
      expect((await post({ step, checkoutId: "cs_test_ours000000000000" })).status).toBe(400);
    }
    await post({ step: "checkout_mounted", checkoutId: "cs_test_other0000000000" });
    expect(record).not.toHaveBeenCalled();
    await post({ step: "checkout_redirecting", checkoutId: "cs_test_ours000000000000", props: { surface: "price_box", url: "private" } });
    expect(record).toHaveBeenCalledWith({ service: true }, expect.objectContaining({
      step: "checkout_redirecting", checkoutId: "cs_test_ours000000000000", props: { surface: "price_box" },
    }));
  });

  it("never reads a session for a step that is not about a checkout", async () => {
    await post({ step: "trial_clicked", checkoutId: "cs_test_ours000000000000", props: { surface: "articles", plan: "starter", interval: "month" } });
    expect(owned).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith({ service: true }, expect.objectContaining({ step: "trial_clicked", checkoutId: null, props: { surface: "articles", plan: "starter", interval: "month" } }));
  });
});
