import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  breadcrumbHost,
  isGoogleRedirect,
  REDIRECT_COOLDOWN_MS,
  resetRedirectCooldown,
  resolveGoogleRedirect,
  resultHostname,
  unwrapSerpRedirects,
  type RedirectFetch,
} from "../google-redirect";

/**
 * Google links each result through its own redirect, and the provider passes
 * the redirect on as the result's address with "google.com" as its domain
 * (observed live, 2026-12-11). The shapes below are that response's, with the
 * tokens shortened and the sites renamed.
 */
const goto = (token: string) => `https://google.com/goto?url=${token}&gsessionid=s1`;
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

/** Google's two hops: google.com → www.google.com → the page. */
function google(pages: Record<string, string>): { fetchImpl: RedirectFetch; asked: string[] } {
  const asked: string[] = [];
  const fetchImpl: RedirectFetch = async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname === "google.com") return redirect(url.replace("https://google.com", "https://www.google.com"), 301);
    const page = pages[u.searchParams.get("url") ?? ""];
    return page ? redirect(page) : new Response("sorry", { status: 429 });
  };
  return { fetchImpl, asked };
}

beforeEach(() => resetRedirectCooldown());
afterEach(() => vi.restoreAllMocks());

describe("telling a redirect from a page", () => {
  it("knows Google's redirect, and nothing else, as one", () => {
    expect(isGoogleRedirect(goto("CAESabc"))).toBe(true);
    expect(isGoogleRedirect("https://www.google.co.uk/goto?url=CAESabc")).toBe(true);
    expect(isGoogleRedirect("https://www.google.com/maps/place/x")).toBe(false);
    expect(isGoogleRedirect("https://sites.google.com/goto?url=x")).toBe(false);
    expect(isGoogleRedirect("https://site.test/goto?url=x")).toBe(false);
    expect(isGoogleRedirect("not a url")).toBe(false);
    expect(isGoogleRedirect(null)).toBe(false);
  });
  it("reads the host a breadcrumb names, when it names one", () => {
    expect(breadcrumbHost("https://www.site.test › blog › how-to-write-an-...")).toBe("www.site.test");
    expect(breadcrumbHost("https://site.test")).toBe("site.test");
    expect(breadcrumbHost("4 years ago")).toBeNull();
    expect(breadcrumbHost("Site Name › Guides")).toBeNull();
    expect(breadcrumbHost("https://www.google.com › maps")).toBeNull();
    expect(breadcrumbHost(null)).toBeNull();
  });
  it("gives a result its host: the page's, or the breadcrumb's while it is behind the redirect", () => {
    expect(resultHostname({ url: "https://www.site.test/blog/a", domain: "www.site.test" })).toBe("www.site.test");
    expect(resultHostname({ url: goto("a"), domain: "www.site.test" })).toBe("www.site.test");
    expect(resultHostname({ url: goto("a"), domain: "google.com" })).toBe("");
    expect(resultHostname({ url: goto("a") })).toBe("");
  });
});

describe("following a redirect", () => {
  it("follows Google's hops to the page and never asks the page", async () => {
    const { fetchImpl, asked } = google({ tokenA: "https://www.site.test/blog/how-to-write-an-invoice" });
    expect(await resolveGoogleRedirect(goto("tokenA"), { fetchImpl })).toBe("https://www.site.test/blog/how-to-write-an-invoice");
    expect(asked).toHaveLength(2);
    expect(asked.every((url) => /^https:\/\/(www\.)?google\.com\/goto\?/.test(url))).toBe(true);
  });
  it("gives up on a refusal, a consent page, a failed request and a non-web address", async () => {
    const { fetchImpl } = google({});
    expect(await resolveGoogleRedirect(goto("unknown"), { fetchImpl })).toBeNull();
    expect(await resolveGoogleRedirect(goto("a"), { fetchImpl: async () => redirect("https://consent.google.com/m?continue=x") })).toBeNull();
    expect(await resolveGoogleRedirect(goto("a"), { fetchImpl: async () => redirect("https://www.google.com/sorry/index") })).toBeNull();
    expect(await resolveGoogleRedirect(goto("a"), { fetchImpl: async () => { throw new Error("socket"); } })).toBeNull();
    expect(await resolveGoogleRedirect(goto("a"), { fetchImpl: async () => redirect("javascript:alert(1)") })).toBeNull();
    expect(await resolveGoogleRedirect("https://site.test/goto?url=a", { fetchImpl })).toBeNull();
  });
});

describe("a results page given its pages back", () => {
  const response = () => ({
    tasks: [{
      result: [{
        items: [
          { type: "ai_overview", references: [{ domain: "google.com", url: goto("ref1"), title: "A cited page" }] },
          { type: "organic", rank_group: 1, domain: "google.com", url: goto("one"), breadcrumb: "https://www.one.test › blog › how-to-...", title: "How to write an invoice" },
          { type: "organic", rank_group: 2, domain: "google.com", url: goto("two"), breadcrumb: "4 years ago", title: "Invoices in five steps" },
          { type: "organic", rank_group: 3, domain: "www.plain.test", url: "https://www.plain.test/guides/invoices", breadcrumb: "https://www.plain.test › guides", title: "Invoices" },
        ],
      }],
    }],
  });
  const items = (r: ReturnType<typeof response>) => r.tasks[0].result[0].items as Array<Record<string, unknown>>;

  it("puts the page's address and host on every result that answered", async () => {
    const r = response();
    const { fetchImpl } = google({ one: "https://www.one.test/blog/how-to-write-an-invoice", two: "https://two.test/@writer/invoices-in-five-steps", ref1: "https://ref.test/a" });
    expect(await unwrapSerpRedirects(r, { fetchImpl })).toEqual({ found: 3, resolved: 3, byBreadcrumb: 0, unread: 0 });
    expect(items(r)[1]).toMatchObject({ url: "https://www.one.test/blog/how-to-write-an-invoice", domain: "www.one.test", rank_group: 1 });
    expect(items(r)[2]).toMatchObject({ url: "https://two.test/@writer/invoices-in-five-steps", domain: "two.test" });
    expect(items(r)[3]).toMatchObject({ url: "https://www.plain.test/guides/invoices", domain: "www.plain.test" });
    expect((items(r)[0].references as Array<Record<string, unknown>>)[0]).toMatchObject({ url: "https://ref.test/a", domain: "ref.test" });
  });
  it("falls back to the breadcrumb's host, and leaves the address a redirect, when one does not answer", async () => {
    const r = response();
    const { fetchImpl } = google({ ref1: "https://ref.test/a" });
    expect(await unwrapSerpRedirects(r, { fetchImpl })).toEqual({ found: 3, resolved: 1, byBreadcrumb: 1, unread: 1 });
    expect(items(r)[1]).toMatchObject({ url: goto("one"), domain: "www.one.test" });
    expect(items(r)[2]).toMatchObject({ url: goto("two"), domain: "google.com" });
  });
  it("stops asking for a while once a whole response went unanswered", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const refused = google({});
    expect(await unwrapSerpRedirects(response(), { fetchImpl: refused.fetchImpl, now })).toMatchObject({ resolved: 0, byBreadcrumb: 1, unread: 2 });
    const answering = google({ one: "https://www.one.test/blog/a", two: "https://two.test/b", ref1: "https://ref.test/a" });
    expect(await unwrapSerpRedirects(response(), { fetchImpl: answering.fetchImpl, now })).toMatchObject({ resolved: 0, byBreadcrumb: 1 });
    expect(answering.asked).toHaveLength(0);
    clock += REDIRECT_COOLDOWN_MS + 1;
    expect(await unwrapSerpRedirects(response(), { fetchImpl: answering.fetchImpl, now })).toMatchObject({ resolved: 3 });
  });
  it("asks nothing of a response with no redirects, or of something that is not one", async () => {
    const { fetchImpl, asked } = google({});
    const plain = { tasks: [{ result: [{ items: [{ type: "organic", domain: "a.test", url: "https://a.test/x" }] }] }] };
    expect(await unwrapSerpRedirects(plain, { fetchImpl })).toEqual({ found: 0, resolved: 0, byBreadcrumb: 0, unread: 0 });
    expect(await unwrapSerpRedirects(null, { fetchImpl })).toMatchObject({ found: 0 });
    expect(await unwrapSerpRedirects({ tasks: [{ result: null }] }, { fetchImpl })).toMatchObject({ found: 0 });
    expect(asked).toHaveLength(0);
  });
});
