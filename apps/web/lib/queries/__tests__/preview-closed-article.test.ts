import { describe, it, expect, vi, beforeEach } from "vitest";

// previewClosedArticle: why the editor page has no article to show for a row
// the caller can see. It opens nothing; it only tells the page what to say.

const s = vi.hoisted(() => ({
  preview: true,
  article: null as null | { id: string; workspace_id: string; title: string | null },
  site: null as null | { account_id: string },
  member: null as null | { role: string },
  user: null as null | { id: string },
  locked: true,
}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/billing/free-preview", () => ({ freePreviewEnabled: () => s.preview }));
const lock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/billing/body-lock", () => ({
  sessionBodyLockedForWorkspace: (...a: unknown[]) => lock(...(a as [])),
  articleForSession: async () => null,
  articlesForSession: async () => [],
}));
vi.mock("@/lib/articles/body-read", () => ({ readArticlesWhole: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: s.user } }) },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: table === "articles" ? s.article : table === "workspaces" ? s.site : s.member, error: null });
      return q;
    },
  }),
}));

import { previewClosedArticle } from "../articles";

beforeEach(() => {
  s.preview = true;
  s.article = { id: "a1", workspace_id: "ws1", title: "Blog post checklist" };
  s.site = { account_id: "acc1" };
  s.member = { role: "editor" };
  s.user = { id: "u1" };
  lock.mockReset();
  lock.mockImplementation(async () => s.locked);
  s.locked = true;
});

describe("previewClosedArticle", () => {
  it("tells a teammate the draft they can see is the owner's to open", async () => {
    expect(await previewClosedArticle("a1")).toEqual({ title: "Blog post checklist", owner: false });
    // Asked as the editor asks it: for this article, read by hand.
    expect(lock).toHaveBeenCalledWith("ws1", "a1");
  });

  it("tells the owner apart, for an article that is not their first draft", async () => {
    s.member = { role: "owner" };
    expect(await previewClosedArticle("a1")).toEqual({ title: "Blog post checklist", owner: true });
  });

  it("says nothing about a row the caller cannot see: that stays a 404", async () => {
    s.article = null;
    expect(await previewClosedArticle("a1")).toBeNull();
    expect(lock).not.toHaveBeenCalled();
  });

  it("says nothing with the preview off, or when the article is not closed", async () => {
    s.preview = false;
    expect(await previewClosedArticle("a1")).toBeNull();
    s.preview = true;
    s.locked = false;
    expect(await previewClosedArticle("a1")).toBeNull();
  });
});
