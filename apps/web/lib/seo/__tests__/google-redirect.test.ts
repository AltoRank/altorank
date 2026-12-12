import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  askGoogleRedirect,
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

/** The page Google serves in place of the redirect once it doubts the asker (observed live, 2026-12-11): a 200 with no Location. */
const checkPage = () => new Response("<title>Google</title>Verifying your request", { status: 200, headers: { "content-type": "text/html" } });

/**
 * Google: google.com hops to www.google.com, which redirects to the page. A
 * token it does not know is a lapsed link (404). With `checkAfter`, it
 * answers that many redirects and serves its check page for every one after.
 */
function google(pages: Record<string, string>, options: { checkAfter?: number } = {}): { fetchImpl: RedirectFetch; asked: string[] } {
  const asked: string[] = [];
  let answered = 0;
  const fetchImpl: RedirectFetch = async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname === "google.com") return redirect(url.replace("https://google.com", "https://www.google.com"), 301);
    if (options.checkAfter !== undefined && answered >= options.checkAfter) return checkPage();
    const page = pages[u.searchParams.get("url") ?? ""];
    if (!page) return new Response("not found", { status: 404 });
    answered++;
    return redirect(page);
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
    // Asked on www at once: google.com would only answer with a hop there.
    expect(asked).toEqual(["https://www.google.com/goto?url=tokenA&gsessionid=s1"]);
  });
  it("follows a hop that stays on Google before the one to the page", async () => {
    const asked: string[] = [];
    const fetchImpl: RedirectFetch = async (url) => {
      asked.push(url);
      return asked.length === 1 ? redirect("https://www.google.com/goto?url=tokenA&gsessionid=s2", 301) : redirect("https://www.site.test/a");
    };
    expect(await resolveGoogleRedirect(goto("tokenA"), { fetchImpl })).toBe("https://www.site.test/a");
    expect(asked).toHaveLength(2);
    expect(asked.every((url) => url.startsWith("https://www.google.com/goto?"))).toBe(true);
  });
  it("tells Google refusing from a link that leads nowhere", async () => {
    const refused = { refused: true };
    // Refusals: the next one asked would be answered the same.
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => checkPage() })).toEqual(refused);
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => new Response("sorry", { status: 429 }) })).toEqual(refused);
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => redirect("https://www.google.com/sorry/index?continue=x") })).toEqual(refused);
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => redirect("https://consent.google.com/m?continue=x") })).toEqual(refused);
    // Not refusals: this link is dead, the next may not be.
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => new Response("gone", { status: 404 }) })).toBeNull();
    expect(await askGoogleRedirect(goto("a"), { fetchImpl: async () => { throw new Error("socket"); } })).toBeNull();
    expect(await askGoogleRedirect("https://site.test/goto?url=a", { fetchImpl: async () => checkPage() })).toBeNull();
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
    expect(await unwrapSerpRedirects(r, { fetchImpl })).toEqual({ found: 3, resolved: 3, byBreadcrumb: 0, unread: 0, refused: false });
    expect(items(r)[1]).toMatchObject({ url: "https://www.one.test/blog/how-to-write-an-invoice", domain: "www.one.test", rank_group: 1 });
    expect(items(r)[2]).toMatchObject({ url: "https://two.test/@writer/invoices-in-five-steps", domain: "two.test" });
    expect(items(r)[3]).toMatchObject({ url: "https://www.plain.test/guides/invoices", domain: "www.plain.test" });
    expect((items(r)[0].references as Array<Record<string, unknown>>)[0]).toMatchObject({ url: "https://ref.test/a", domain: "ref.test" });
  });
  it("falls back to the breadcrumb's host, and leaves the address a redirect, when one does not answer", async () => {
    const r = response();
    const { fetchImpl } = google({ ref1: "https://ref.test/a" });
    expect(await unwrapSerpRedirects(r, { fetchImpl })).toEqual({ found: 3, resolved: 1, byBreadcrumb: 1, unread: 1, refused: false });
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
  const many = () => ({
    tasks: [{ result: [{ items: [
      { type: "ai_overview", references: [{ domain: "google.com", url: goto("ref"), title: "A cited page" }] },
      ...Array.from({ length: 25 }, (_, i) => ({ type: "organic", rank_group: i + 1, domain: "google.com", url: goto(`t${i}`), breadcrumb: `https://www.site${i}.test › blog`, title: `Result ${i}` })),
    ] }] }],
  });
  const manyPages = { ref: "https://ref.test/a", ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`t${i}`, `https://www.site${i}.test/blog/post`])) };
  const token = (url: string) => new URL(url).searchParams.get("url");

  it("asks the results first, in rank order, a few at a time, and keeps what answered before Google's check page", async () => {
    // What was measured: two answered, the check page for every one after.
    const doubting = google(manyPages, { checkAfter: 2 });
    const r = many();
    expect(await unwrapSerpRedirects(r, { fetchImpl: doubting.fetchImpl })).toEqual({ found: 26, resolved: 2, byBreadcrumb: 23, unread: 1, refused: true });
    // One alone, then two: the second of those is refused, and nothing more is asked.
    expect(doubting.asked.map(token)).toEqual(["t0", "t1", "t2"]);
    const results = r.tasks[0].result[0].items.slice(1) as Array<Record<string, unknown>>;
    expect(results[0]).toMatchObject({ url: "https://www.site0.test/blog/post", domain: "www.site0.test" });
    expect(results[1]).toMatchObject({ url: "https://www.site1.test/blog/post", domain: "www.site1.test" });
    expect(results[2]).toMatchObject({ url: goto("t2"), domain: "www.site2.test" });

    // It answered some, so the next results page is asked again: it gets its own two.
    const again = google(manyPages, { checkAfter: 2 });
    expect(await unwrapSerpRedirects(many(), { fetchImpl: again.fetchImpl })).toMatchObject({ resolved: 2, refused: true });
    expect(again.asked).toHaveLength(3);
  });
  it("asks every redirect in a handful of rounds when Google answers them all", async () => {
    const open = google(manyPages);
    expect(await unwrapSerpRedirects(many(), { fetchImpl: open.fetchImpl })).toEqual({ found: 26, resolved: 26, byBreadcrumb: 0, unread: 0, refused: false });
    expect(open.asked).toHaveLength(26);
    // The cited page is asked after the results.
    expect(open.asked.map(token).at(-1)).toBe("ref");
  });
  it("stops asking for a while once Google refuses the very first one", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const closed = google(manyPages, { checkAfter: 0 });
    expect(await unwrapSerpRedirects(many(), { fetchImpl: closed.fetchImpl, now })).toEqual({ found: 26, resolved: 0, byBreadcrumb: 25, unread: 1, refused: true });
    expect(closed.asked).toHaveLength(1);
    const open = google(manyPages);
    expect(await unwrapSerpRedirects(many(), { fetchImpl: open.fetchImpl, now })).toMatchObject({ resolved: 0, byBreadcrumb: 25, refused: false });
    expect(open.asked).toHaveLength(0);
    clock += REDIRECT_COOLDOWN_MS + 1;
    expect(await unwrapSerpRedirects(many(), { fetchImpl: open.fetchImpl, now })).toMatchObject({ resolved: 26, refused: false });
  });
  it("asks nothing of a response with no redirects, or of something that is not one", async () => {
    const { fetchImpl, asked } = google({});
    const plain = { tasks: [{ result: [{ items: [{ type: "organic", domain: "a.test", url: "https://a.test/x" }] }] }] };
    expect(await unwrapSerpRedirects(plain, { fetchImpl })).toEqual({ found: 0, resolved: 0, byBreadcrumb: 0, unread: 0, refused: false });
    expect(await unwrapSerpRedirects(null, { fetchImpl })).toMatchObject({ found: 0 });
    expect(await unwrapSerpRedirects({ tasks: [{ result: null }] }, { fetchImpl })).toMatchObject({ found: 0 });
    expect(asked).toHaveLength(0);
  });
});
