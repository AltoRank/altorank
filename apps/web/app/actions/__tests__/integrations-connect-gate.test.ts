import { describe, it, expect, vi, beforeEach } from "vitest";

// The server side of the closed door: connectIntegration refuses a new
// connection for a platform outside CONNECTABLE_CMS, whoever calls it, and
// before it spends a request on the vendor. A connection the site already has
// can still be re-entered.

const { requireAuth, testConnection, existing, upsert, connectable } = vi.hoisted(() => ({
  requireAuth: vi.fn(async () => ({ accountId: "acc-1", role: "editor", user: { id: "u1" } })),
  testConnection: vi.fn(async () => ({ ok: true as boolean, error: undefined as string | undefined })),
  existing: { row: null as { id: string } | null },
  upsert: vi.fn(async () => ({ error: null })),
  connectable: new Set<string>(),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth }));
vi.mock("@/lib/cms/adapter", () => ({ resolveCMSAdapter: () => ({ testConnection }) }));
vi.mock("@/lib/crypto", () => ({ encryptConfig: (c: unknown) => c, decryptConfig: (c: unknown) => c }));
vi.mock("@/lib/cms/connectable", async (orig) => {
  const real = await orig<typeof import("@/lib/cms/connectable")>();
  return {
    ...real,
    CONNECTABLE_CMS: connectable,
    canOpenConnectForm: (id: string, has: boolean) => has || connectable.has(id),
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: existing.row, error: null }),
        upsert,
      };
      return q;
    },
  }),
}));

import { connectIntegration } from "../integrations";

const wordpress = { type: "wordpress", siteUrl: "blog.example.com/wp-admin/", username: " editor ", applicationPassword: "p" } as never;
const ghost = { type: "ghost", apiUrl: "https://blog.example.com", adminApiKey: "id:secret" } as never;

beforeEach(() => {
  existing.row = null;
  connectable.clear();
  testConnection.mockClear();
  upsert.mockClear();
});

describe("connectIntegration gate", () => {
  it("refuses a new connection for a platform that is not connectable, before any vendor request", async () => {
    expect(await connectIntegration("ws-1", "ghost", ghost)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/set up on request.*Request integration/),
    });
    expect(testConnection).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("lets a site re-enter a connection it already has", async () => {
    existing.row = { id: "wi-1" };
    await connectIntegration("ws-1", "ghost", ghost);
    expect(testConnection).toHaveBeenCalledOnce();
    expect(upsert).toHaveBeenCalledOnce();
  });

  it("connects a new one once the platform is in CONNECTABLE_CMS - the one-line switch", async () => {
    connectable.add("ghost");
    await connectIntegration("ws-1", "ghost", ghost);
    expect(upsert).toHaveBeenCalledOnce();
  });

  it("refuses a config filed under another platform's existing connection", async () => {
    // An existing WordPress row must not become a way to save a Ghost config.
    existing.row = { id: "wi-1" };
    expect(await connectIntegration("ws-1", "wordpress", ghost)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/does not belong to wordpress/),
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("returns the site's refusal instead of throwing it, and saves nothing", async () => {
    // A thrown message never reaches the person in production: Next replaces it.
    connectable.add("wordpress");
    testConnection.mockResolvedValueOnce({ ok: false, error: "Create a new application password." });
    expect(await connectIntegration("ws-1", "wordpress", wordpress)).toEqual({ ok: false, error: "Create a new application password." });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("stores the site's address, not the page it was copied from", async () => {
    connectable.add("wordpress");
    expect(await connectIntegration("ws-1", "wordpress", wordpress)).toEqual({ ok: true, data: {} });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ siteUrl: "https://blog.example.com", username: "editor" }) }),
      expect.anything(),
    );
  });

  it("says which field is missing in a sentence, not as JSON", async () => {
    connectable.add("wordpress");
    const r = await connectIntegration("ws-1", "wordpress", { type: "wordpress", siteUrl: "my site", username: "", applicationPassword: "p" } as never);
    expect(r).toEqual({ ok: false, error: "Enter your site's address, like https://example.com. Enter the username of the WordPress account." });
  });
});
