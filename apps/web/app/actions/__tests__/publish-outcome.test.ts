import { beforeEach, describe, expect, it, vi } from "vitest";

// Next replaces the message of an error thrown by a server action with a
// generic sentence in production, so Publish and Retry return the reason. It
// still has to reach publish_log, where the article page reads it back.

const { publishArticleCore, retryPublishCore, recordPublish, needsPlanToShip } = vi.hoisted(() => ({
  publishArticleCore: vi.fn(),
  retryPublishCore: vi.fn(),
  recordPublish: vi.fn(),
  needsPlanToShip: vi.fn(async () => false),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth: async () => ({ accountId: "acc-1", role: "owner", user: { id: "u1", email: "a@example.com" } }) }));
vi.mock("@/lib/billing/quota", () => ({ needsPlanToShip, CHOOSE_PLAN_MESSAGE: "Choose a plan to publish." }));
vi.mock("@/lib/publishing/core", async (orig) => ({ ...(await orig<object>()), publishArticleCore }));
vi.mock("@/lib/publishing/retry", () => ({ retryPublishCore }));
vi.mock("@/lib/publishing/log", async (orig) => ({ ...(await orig<object>()), recordPublish }));
vi.mock("@/lib/supabase/server", () => {
  const client = {
    from: (table: string) => {
      const rows = table === "articles" ? [{ workspace_id: "ws-1" }] : [{ account_id: "acc-1" }];
      const q = {
        select: () => q,
        eq: () => q,
        in: async () => ({ data: rows, error: null }),
        single: async () => ({ data: rows[0], error: null }),
      };
      return q;
    },
  };
  return { createClient: async () => client, createServiceClient: () => client };
});

import { publishArticle, retryPublish } from "../publish";

const REASON = "WordPress publish failed (403): The request was blocked before it reached WordPress, by Cloudflare.";
const sent = { url: "https://example.com/post", externalId: "7", status: "publish", publishMode: "publish" };

beforeEach(() => {
  vi.clearAllMocks();
  needsPlanToShip.mockResolvedValue(false);
});

describe.each([
  ["publishArticle", publishArticle, publishArticleCore],
  ["retryPublish", retryPublish, retryPublishCore],
])("%s", (_name, action, core) => {
  it("returns the reason a publish failed instead of throwing it", async () => {
    core.mockRejectedValue(new Error(REASON));
    await expect(action("art-1")).resolves.toEqual({ ok: false, message: REASON });
  });

  it("returns the address on success", async () => {
    core.mockResolvedValue(sent);
    await expect(action("art-1")).resolves.toEqual({ ok: true, url: sent.url, status: "publish", publishMode: "publish" });
  });

  it("says a plan is needed, and sends nothing", async () => {
    needsPlanToShip.mockResolvedValue(true);
    await expect(action("art-1")).resolves.toEqual({ ok: false, message: "Choose a plan to publish." });
    expect(core).not.toHaveBeenCalled();
  });
});

it("a failed publish is still written to the log", async () => {
  publishArticleCore.mockRejectedValue(new Error(REASON));
  await publishArticle("art-1");
  expect(JSON.stringify(recordPublish.mock.calls)).toContain(REASON);
});
