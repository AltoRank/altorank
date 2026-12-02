import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Other platform? Tell us" on /connect: the typed text reaches us as the
// request's note, through the same route and the same helper as a tile's
// Request button.
const { sendPlainEmail } = vi.hoisted(() => ({ sendPlainEmail: vi.fn() }));
vi.mock("@/lib/email/resend", () => ({ sendPlainEmail }));
vi.mock("@/lib/auth/require-auth", () => ({
  requireAuth: async () => ({ user: { id: "u1", email: "person@example.com" }, accountId: "acc1" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/workspace-scope", () => ({ getScopedWorkspaceId: async () => null }));
vi.mock("@/lib/tools/rate-limit", () => ({ takeToolRateLimit: () => ({ allowed: true }) }));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import { POST } from "@/app/api/integration-request/route";
import { sendIntegrationRequest } from "@/components/dashboard/request-integration-button";
import { OTHER_PLATFORM_ID } from "@/components/dashboard/other-platform-request";

beforeEach(() => {
  sendPlainEmail.mockReset();
  sendPlainEmail.mockResolvedValue("em_1");
  process.env.RESEND_API_KEY = "re_test";
  process.env.FEEDBACK_EMAIL = "ops@example.com";
  // The browser helper's fetch, routed straight into the route handler.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    POST(new Request(`http://localhost${url}`, init)),
  );
});
afterEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.FEEDBACK_EMAIL;
  vi.unstubAllGlobals();
});

describe("Other platform request", () => {
  it("sends the typed platform as the note, under the 'other' id", async () => {
    await sendIntegrationRequest({
      integrationId: OTHER_PLATFORM_ID,
      integrationName: "Other platform",
      note: "Squarespace",
    });
    expect(sendPlainEmail).toHaveBeenCalledOnce();
    const mail = sendPlainEmail.mock.calls[0][0];
    expect(mail.subject).toContain("Other platform");
    expect(mail.text).toContain("(other)");
    expect(mail.text).toContain("Note: Squarespace");
    expect(mail.replyTo).toBe("person@example.com");
  });

  it("caps the note at 500 characters", async () => {
    await sendIntegrationRequest({ integrationId: "other", integrationName: "Other platform", note: "x".repeat(900) });
    const text: string = sendPlainEmail.mock.calls[0][0].text;
    expect(text).toContain("x".repeat(500));
    expect(text).not.toContain("x".repeat(501));
  });

  it("surfaces the route's refusal as the error", async () => {
    delete process.env.FEEDBACK_EMAIL;
    await expect(
      sendIntegrationRequest({ integrationId: "other", integrationName: "Other platform", note: "Kirby" }),
    ).rejects.toThrow(/FEEDBACK_EMAIL/);
  });
});
