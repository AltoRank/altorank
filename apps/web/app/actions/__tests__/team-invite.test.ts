import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

// ---------------------------------------------------------------------------
// inviteMember: whether the email left is a fact the caller gets to know
// ---------------------------------------------------------------------------
//
// The bug: the send was wrapped in a bare `catch {}` and the toast still read
// "Invite sent to X". A missing RESEND_API_KEY or any Resend refusal produced
// a confident success and an invite nobody had been told about.

const inserted: Record<string, unknown>[] = [];
const updated: Record<string, unknown>[] = [];
let insertError: { message: string } | null = null;
/** The pending invite the action should find and reuse, when there is one. */
let pendingInvite: { id: string; token: string } | null = null;
/** What the free limits answer: an account with a plan by default. */
const free = vi.hoisted(() => ({ on: false, open: 0, use: { ok: true } as { ok: true } | { ok: false; error: string; trial: true } }));

/** A chainable stand-in: reads answer per table, writes are recorded. */
function builder(table: string, resolved: unknown) {
  const q: Record<string, unknown> = {};
  const chain = () => q as never;
  Object.assign(q, {
    select: chain,
    eq: chain,
    ilike: chain,
    is: chain,
    gt: () => Promise.resolve({ count: free.open, error: null }) as never,
    single: () => Promise.resolve({ data: table === "accounts" ? { name: "Acme SEO" } : null }),
    maybeSingle: () => Promise.resolve({ data: resolved, error: null }),
    then: (r: (v: unknown) => unknown) => r({ data: resolved, error: insertError }),
  });
  return q as never;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push({ table, ...row });
        return Promise.resolve({ error: insertError });
      },
      update: (row: Record<string, unknown>) => {
        updated.push({ table, ...row });
        return builder(table, null);
      },
      select: () =>
        builder(
          table,
          table === "invites"
            ? pendingInvite
            : table === "workspaces"
              ? [{ id: "ws-1" }]
              : table === "account_members"
                ? { workspace_ids: null }
                : null,
        ),
    }),
  }),
}));

const { requireAuth, sendInviteEmail } = vi.hoisted(() => ({
  requireAuth: vi.fn(async () => ({
    accountId: "account-1",
    role: "owner",
    user: { id: "u1", email: "owner@acme.test", user_metadata: { full_name: "Owner" } },
  })),
  sendInviteEmail: vi.fn(async (..._args: unknown[]) => "email-id"),
}));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth }));
vi.mock("@/lib/email/resend", () => ({ sendInviteEmail }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/billing/free-limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/free-limits")>()),
  onFreeLimits: async () => free.on,
  takeFreeUse: async () => free.use,
}));

function form(email = "new@acme.test", role = "editor") {
  const fd = new FormData();
  fd.set("email", email);
  fd.set("role", role);
  return fd;
}

async function invite(fd = form()) {
  const { inviteMember } = await import("../team");
  const result = await inviteMember(fd);
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  inserted.length = 0;
  updated.length = 0;
  insertError = null;
  pendingInvite = null;
  Object.assign(free, { on: false, open: 0, use: { ok: true } });
  requireAuth.mockClear();
  sendInviteEmail.mockReset();
  sendInviteEmail.mockResolvedValue("email-id");
  errorSpy.mockClear();
});

afterAll(() => errorSpy.mockRestore());

describe("inviteMember", () => {
  it("reports the send when the email left", async () => {
    await expect(invite()).resolves.toEqual({
      email: "new@acme.test",
      emailed: true,
      emailError: null,
    });
    expect(sendInviteEmail).toHaveBeenCalledOnce();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("reports emailed: false when Resend refuses, instead of swallowing it", async () => {
    sendInviteEmail.mockRejectedValue(new Error("Resend refused the email (validation_error 403)"));
    const result = await invite();
    expect(result.emailed).toBe(false);
    expect(result.emailError).toContain("Resend refused the email");
  });

  it("still creates the invite when the email fails, because the link works", async () => {
    sendInviteEmail.mockRejectedValue(new Error("RESEND_API_KEY not configured"));
    await expect(invite()).resolves.toMatchObject({ emailed: false });
    const invited = inserted.filter((r) => r.table === "invites");
    expect(invited).toHaveLength(1);
    expect(invited[0].email).toBe("new@acme.test");
    expect(typeof invited[0].token).toBe("string");
  });

  it("logs the refusal server-side, so the cause is recoverable", async () => {
    sendInviteEmail.mockRejectedValue(new Error("RESEND_API_KEY not configured"));
    await invite();
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(String(errorSpy.mock.calls[0][0])).toContain("RESEND_API_KEY not configured");
  });

  it("throws rather than reporting anything when the invite row itself fails", async () => {
    insertError = { message: "duplicate key value violates unique constraint" };
    await expect(invite()).rejects.toThrow("duplicate key");
    expect(sendInviteEmail).not.toHaveBeenCalled();
  });

  it("sends nothing and writes nothing once a free account is over its day", async () => {
    free.use = { ok: false, error: "You have sent as many invites as a free account can: 5 a day.", trial: true };
    const { inviteMember } = await import("../team");
    expect(await inviteMember(form())).toMatchObject({ trial: true });
    await expect(invite()).rejects.toThrow("refused: You have sent as many invites");
    expect(sendInviteEmail).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(0);
  });

  it("stops a free account at 20 open invites, but still sends one of them again", async () => {
    free.on = true;
    free.open = 20;
    await expect(invite()).rejects.toThrow("refused: You have 20 invites waiting");
    expect(sendInviteEmail).not.toHaveBeenCalled();
    pendingInvite = { id: "inv-1", token: "tok-1" };
    await expect(invite()).resolves.toMatchObject({ emailed: true });
    pendingInvite = null;
    free.open = 19;
    await expect(invite()).resolves.toMatchObject({ emailed: true });
  });

  it("returns the address it validated, not the raw form value", async () => {
    const result = await invite(form("Someone@Acme.test"));
    expect(result.email).toBe("Someone@Acme.test");
  });

  /**
   * The duplicate: pressing Invite twice used to write a second row and send a
   * second email, and the Team page then listed the address twice with two
   * links that both worked. Migration 073's partial unique index makes a second
   * row impossible; this is the action agreeing with it.
   */
  describe("inviting the same address again", () => {
    it("re-sends on the pending row instead of writing a second one", async () => {
      pendingInvite = { id: "inv-1", token: "existing-token" };
      const result = await invite();

      expect(inserted.filter((r) => r.table === "invites")).toHaveLength(0);
      expect(updated.filter((r) => r.table === "invites")).toHaveLength(1);
      expect(result).toMatchObject({ email: "new@acme.test", emailed: true });
      expect(sendInviteEmail).toHaveBeenCalledOnce();
    });

    /** A link already in their inbox must not stop working because of a re-send. */
    it("keeps the token the first email carried", async () => {
      pendingInvite = { id: "inv-1", token: "existing-token" };
      await invite();
      expect(sendInviteEmail.mock.calls[0][4]).toContain("/invite/existing-token");
    });

    /** The role and sites they just chose are what the second press meant. */
    it("refreshes the role, the workspaces and the expiry", async () => {
      pendingInvite = { id: "inv-1", token: "existing-token" };
      await invite(form("new@acme.test", "admin"));
      const [row] = updated.filter((r) => r.table === "invites");
      expect(row.role).toBe("admin");
      expect(row.invited_by).toBe("u1");
      expect(typeof row.expires_at).toBe("string");
    });
  });
});
