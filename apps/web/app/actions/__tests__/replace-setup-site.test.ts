// "We can't reach acme.example" had one button, "Try again" (2026-12-11). A
// mistyped address, or the wrong one of two domains, stayed there for good:
// the first site cannot be removed and a second is over the allowance. The
// address can now be changed while nothing has been made for the site.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb, type Row } from "@/lib/onboarding/__tests__/fake-runs-client";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn() }) }));

let db: FakeDb;
let user: { id: string; email: string } | null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) }, from: (t: string) => db.client.from(t) }),
  createServiceClient: () => db.client,
}));
vi.mock("@/lib/workspace-scope", () => ({ SCOPE_COOKIE: "active_workspace", getScopedWorkspaceId: async () => null }));
vi.mock("@/lib/queries/account", () => ({ workingAccountId: async () => "acct", fallbackAccountName: () => "owner" }));
vi.mock("@/lib/seo/indexing", () => ({ generateIndexNowKey: () => "key" }));
vi.mock("@/lib/onboarding/step-events", () => ({ recordOnboardingStep: async () => true }));

type Reach = import("@/lib/domain/reachable").DomainReachability;
let reach: Reach;
const asked = vi.fn();
vi.mock("@/lib/domain/reachable", () => ({
  checkDomainReachable: async (d: string) => {
    asked(d);
    return reach;
  },
}));

import { replaceSetupSite } from "../first-site";

const site = (over: Row = {}): Row => ({
  id: "ws1", account_id: "acct", domain: "acmee.com", name: "acmee.com", initials: "AC",
  onboarded_at: null, onboarding_skipped_at: null, business_profile: { name: "Old read" },
  sitemap_url: "https://acmee.com/sitemap.xml", blog_root_url: null, example_article_urls: ["https://acmee.com/a"], ...over,
});

beforeEach(() => {
  asked.mockClear();
  user = { id: "u1", email: "owner@acme.com" };
  reach = { ok: true, verdict: "live", url: "https://acme.com" };
  db = fakeDb({
    workspaces: [site()],
    account_members: [{ id: "m1", account_id: "acct", user_id: "u1", role: "owner", workspace_ids: null }],
    accounts: [{ id: "acct", name: "Acmee" }],
  });
});

describe("replaceSetupSite", () => {
  it("puts the new address on the same site, with nothing kept from the old one, and renames what was named after it", async () => {
    expect(await replaceSetupSite("ws1", "https://www.Acme.com/about")).toEqual({ ok: true, domain: "acme.com" });
    expect(asked).toHaveBeenCalledWith("acme.com");
    expect(db.tables.workspaces).toHaveLength(1);
    expect(db.tables.workspaces[0]).toMatchObject({
      id: "ws1", domain: "acme.com", name: "acme.com", initials: "AC",
      business_profile: null, sitemap_url: null, blog_root_url: null, example_article_urls: [],
    });
    expect(db.tables.accounts[0].name).toBe("Acme");
  });

  it("keeps a name somebody gave the site or the account", async () => {
    db.tables.workspaces[0].name = "Our shop";
    db.tables.accounts[0].name = "Holdings Ltd";
    await replaceSetupSite("ws1", "acme.com");
    expect(db.tables.workspaces[0]).toMatchObject({ domain: "acme.com", name: "Our shop" });
    expect(db.tables.accounts[0].name).toBe("Holdings Ltd");
  });

  it("stores www when that is where the site is served", async () => {
    reach = { ok: true, verdict: "live", url: "https://www.acme.com", host: "www.acme.com" };
    expect(await replaceSetupSite("ws1", "acme.com")).toEqual({ ok: true, domain: "www.acme.com" });
  });

  it("answers every refusal with a sentence, and changes nothing", async () => {
    const before = JSON.stringify(db.tables.workspaces);
    const refused = async (typed: string) => {
      const r = await replaceSetupSite("ws1", typed);
      expect(JSON.stringify(db.tables.workspaces), typed).toBe(before);
      return r.ok ? "" : r.error;
    };
    expect(await refused("not a domain")).toMatch(/Enter your website as a domain/);
    expect(await refused("instagram.com/acme")).toMatch(/not your website/);
    expect(await refused("acme.wixsite.com/site")).toMatch(/builder's shared address/);
    reach = { ok: false, verdict: "no-dns", reason: "That domain does not resolve." };
    expect(await refused("nope-acme.com")).toBe("That domain does not resolve.");
    reach = { ok: true, verdict: "live", url: "https://acmee.com" };
    expect(await refused("acmee.com")).toMatch(/is the address we could not reach/);
    db.tables.workspaces.push(site({ id: "ws2", domain: "other-acme.com" }));
    expect((await replaceSetupSite("ws1", "other-acme.com"))).toEqual({ ok: false, error: "other-acme.com is already a site on this account." });
  });

  it("leaves a site alone once anything has been made for it", async () => {
    db.tables.onboarding_runs.push({ id: "r1", workspace_id: "ws1", account_id: "acct", status: "error" });
    expect(await replaceSetupSite("ws1", "acme.com")).toMatchObject({ ok: false, error: expect.stringMatching(/already set up/) });
    db.tables.onboarding_runs.length = 0;
    db.tables.workspaces[0].onboarded_at = "2026-12-01T00:00:00Z";
    expect(await replaceSetupSite("ws1", "acme.com")).toMatchObject({ ok: false, error: expect.stringMatching(/already set up/) });
    expect(asked).not.toHaveBeenCalled();
    expect(db.tables.workspaces[0].domain).toBe("acmee.com");
  });

  it("is an owner's or admin's to do, on their own account, signed in", async () => {
    db.tables.account_members[0].role = "editor";
    expect(await replaceSetupSite("ws1", "acme.com")).toMatchObject({ ok: false, error: expect.stringMatching(/owner or admin/) });
    db.tables.account_members[0] = { id: "m1", account_id: "acct", user_id: "u1", role: "admin", workspace_ids: ["ws1"] };
    expect(await replaceSetupSite("ws1", "acme.com")).toMatchObject({ ok: false });
    expect(await replaceSetupSite("nope", "acme.com")).toEqual({ ok: false, error: "That site is not on this account." });
    user = null;
    expect(await replaceSetupSite("ws1", "acme.com")).toMatchObject({ ok: false, error: expect.stringMatching(/Sign in again/) });
    expect(db.tables.workspaces[0].domain).toBe("acmee.com");
  });
});
