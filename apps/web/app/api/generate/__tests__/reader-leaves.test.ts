/**
 * A draft takes minutes, and the person who asked for it may close the tab.
 * On Vercel the run went on and the article was there on their return. A
 * server that stays up closes the stream under the run instead, so a write to
 * it must not end the draft: the text would be lost after it was paid for.
 */
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../route";

const generateArticle = vi.fn();
/** What a server that is told to stop still waits for. */
const { registered } = vi.hoisted(() => ({ registered: [] as Promise<void>[] }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  after: (work: Promise<void>) => void registered.push(work),
}));
const one = (data: unknown) => {
  const q = { select: () => q, eq: () => q, single: async () => ({ data, error: null }) };
  return q;
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "owner@shop.example" } }, error: null }) },
    from: (table: string) => one(table === "workspaces" ? { id: "ws1", account_id: "acc1" } : { id: "m1" }),
  }),
}));
vi.mock("@/lib/billing/body-lock", () => ({ sessionTrialGate: async () => "open" }));
vi.mock("@/lib/queries/quota", () => ({ getRequestQuota: async () => ({ reason: "plan", used: 1 }) }));
vi.mock("@/lib/content/generate", () => ({ generateArticle: (...a: unknown[]) => generateArticle(...a) }));

const ask = async () => {
  const body = JSON.stringify({ workspaceId: "ws1", keyword: "sourdough starter" });
  const res = await POST(new NextRequest("http://localhost:3141/api/generate", { method: "POST", body }));
  return res.body!.getReader();
};

it("finishes the article after its reader has left", async () => {
  let goOn = () => {};
  let saved = false;
  const left = new Promise<void>((resolve) => (goOn = resolve));
  generateArticle.mockImplementation(async ({ onChunk }: { onChunk: (html: string) => void }) => {
    onChunk("<p>first half</p>");
    await left;
    onChunk("<p>second half</p>");
    saved = true;
    return { articleId: "a1", jobId: "j1", factCheck: { verdict: "clean", summary: "", counts: { total: 0 } } };
  });
  const reader = await ask();
  await reader.read();
  await reader.cancel();

  // A deploy at this moment stops the server, which waits for this draft.
  let over = false;
  void registered.at(-1)!.then(() => (over = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(over).toBe(false);

  goOn();
  await vi.waitFor(() => expect(over).toBe(true));
  expect(saved).toBe(true);
});

it("leaves no error behind when the run fails after that", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  let goOn = () => {};
  const left = new Promise<void>((resolve) => (goOn = resolve));
  generateArticle.mockImplementation(async () => {
    await left;
    throw new Error("the writer timed out");
  });
  const reader = await ask();
  await reader.read();
  await reader.cancel();
  goOn();
  await registered.at(-1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});
