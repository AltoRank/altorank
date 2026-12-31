/**
 * "Write now" answers when the article is there, minutes later. Whoever closes
 * the tab before that has paid for the article all the same, so a server that
 * is told to stop in between, as on a deploy, has to wait for it.
 */
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../route";

const writePlannedEntryNow = vi.fn();
/** What a server that is told to stop still waits for. */
const { registered } = vi.hoisted(() => ({ registered: [] as Promise<unknown>[] }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  after: (work: Promise<unknown>) => void registered.push(work),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "owner@shop.example" } } }) },
  }),
}));
vi.mock("@/lib/workspace-scope", () => ({ getScopedWorkspaceId: async () => "ws1" }));
vi.mock("@/lib/plan/write-now", () => ({
  writePlannedEntryNow: (...a: unknown[]) => writePlannedEntryNow(...a),
}));

const press = () =>
  POST(
    new NextRequest("http://localhost:3141/api/plan/write-now", {
      method: "POST",
      body: JSON.stringify({ entryId: "e1" }),
    }),
  );

it("keeps the server up until the article is written", async () => {
  let goOn = () => {};
  const writing = new Promise<void>((resolve) => (goOn = resolve));
  writePlannedEntryNow.mockImplementation(async () => {
    await writing;
    return { articleId: "a1" };
  });
  const answer = press();
  await vi.waitFor(() => expect(registered).toHaveLength(1));
  let over = false;
  void registered[0].then(() => (over = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(over).toBe(false);

  goOn();
  expect(await (await answer).json()).toEqual({ articleId: "a1" });
  await vi.waitFor(() => expect(over).toBe(true));
});

it("still says why an article could not be written", async () => {
  writePlannedEntryNow.mockRejectedValue(new Error("This article has already been written; open it from the card."));
  const res = await press();
  expect(res.status).toBe(409);
  expect((await res.json()).error).toContain("already been written");
  await expect(registered.at(-1)).resolves.toBeUndefined();
});
