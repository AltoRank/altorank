import { afterEach, describe, expect, it } from "vitest";
import { syncSitePages, type SyncOptions } from "../site-crawl";
import { withSiteReads } from "../site-urls";
import { noteRefusal, refusalKind, refusing, resetHostCircuit } from "@/lib/audit/host-circuit";
import { banAfter, DOMAIN, GONE, isAltoRankBot, ORIGIN, pagesDb, stubHost, type HostRules } from "@/lib/onboarding/__tests__/fixtures/stub-host";

/**
 * The page step and the nightly pass on a site that turns us away. It asked
 * for all forty pages of a host that had banned it after eight, and stored
 * each refusal as a fault of the page: "40 checked, 40 with something to fix"
 * about a site with nothing wrong with it. (The whole run on the same hosts:
 * lib/onboarding/__tests__/refusing-hosts.test.ts.)
 */

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; resetHostCircuit(); });

const PAGE_STEP: SyncOptions = { techChecks: true, skipUnchanged: false, maxPages: 40, concurrency: 1 };
const NIGHTLY: SyncOptions = { concurrency: 1 };

async function read(rules: HostRules, opts = PAGE_STEP, db = pagesDb()) {
  resetHostCircuit();
  const host = stubHost(rules);
  globalThis.fetch = host.fetch;
  const summary = await syncSitePages(db.client, "ws1", DOMAIN, opts);
  const row = (path: string) => db.pages.get(ORIGIN + path);
  const turnedAway = host.asked.filter((a) => [0, 403, 429].includes(a.status)).map((a) => `${a.agent} ${a.path}`);
  return { asked: host.asked, turnedAway, summary, db, row };
}
const post = (n: number) => `/blog/pump-care-guide-part-${n}`;
/** Refuses everybody the posts numbered `from` to `to`, and nothing else. */
const closedPosts = (from: number, to: number, no: number | "challenge" | "drop" = 403): HostRules["refuse"] => ({ path }) => {
  const n = Number(/part-(\d+)$/.exec(path)?.[1] ?? 0);
  return n >= from && n <= to && no;
};

describe("a page that is refused", () => {
  it("is asked for once more as AltoRankBot, which then reads the rest", async () => {
    const { asked, summary } = await read({
      nothingGone: true,
      refuse: ({ agent, path }) => !isAltoRankBot(agent) && !/\.(txt|xml)$/.test(path) && 403,
    });
    expect(summary).toMatchObject({ fetched: 40, failed: 0, leftOut: [] });
    expect(summary.tech).toMatchObject({ pagesWithIssues: 0 });
    const pages = asked.slice(2).map((a) => a.agent);
    expect(pages).toEqual(["auditor", ...Array(40).fill("AltoRankBot")]);
  });

  it("is a finding about that page when both are refused and the site goes on answering", async () => {
    for (const answer of [403, "drop"] as const) {
      const { asked, turnedAway, summary, row } = await read({ refuse: closedPosts(7, 7, answer) });
      expect(turnedAway).toEqual([`auditor ${post(7)}`, `AltoRankBot ${post(7)}`]);
      expect(asked).toHaveLength(43); // robots.txt, the sitemap and forty pages, one of them twice
      expect(summary).toMatchObject({ fetched: 38, failed: 2, leftOut: [] }); // the other one is gone
      expect(row(post(7))).toMatchObject({ status: answer === 403 ? 403 : 0, tech_issue_count: 1, tech_findings: [{ code: "http_error" }] });
    }
  });

  // Visitors can open such a page, and at a rate limit there is nothing wrong with it either.
  it.each([["challenge", "challenge"], ["rate", 429]] as const)("is no finding when it was a bot check or a rate limit, and all others are read: %s", async (kind, answer) => {
    const { asked, summary, row } = await read({ refuse: closedPosts(7, 7, answer) });
    expect(asked.map((a) => a.path)).toEqual((await read({})).asked.map((a) => a.path).toSpliced(9, 0, post(7)));
    expect(summary).toMatchObject({ fetched: 38, failed: 1, leftOut: [{ who: null, kind, refused: 1, pages: 1 }] });
    expect(row(post(7))).toEqual({ workspace_id: "ws1", url: ORIGIN + post(7), path: post(7), page_type: "article" });
  });

  it("is no finding when hardly a page has answered after it: a ban begins like that", async () => {
    const { summary } = await read({ refuse: closedPosts(36, 36) });
    expect(summary).toMatchObject({ fetched: 38, failed: 1, leftOut: [{ who: null, kind: "refused", refused: 1, pages: 1 }] });
    // Error pages after it are no answers.
    const errors = closedPosts(8, 45, 500)!, refused = closedPosts(7, 7)!;
    const failing = await read({ refuse: (request) => errors(request) || refused(request) });
    expect(failing.summary.leftOut).toEqual([{ who: null, kind: "refused", refused: 1, pages: 1 }]);
  });

  it("is no finding when only another host has answered after it", async () => {
    resetHostCircuit();
    const listed = [`${ORIGIN}/a`, ...Array.from({ length: 8 }, (_, i) => `https://docs.example/${i}`)];
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith("/sitemap.xml")) return new Response(`<urlset>${listed.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
      return url.endsWith("/robots.txt") ? new Response("", { status: 404 }) : url === `${ORIGIN}/a` ? new Response("", { status: 403 }) : new Response("<html></html>", { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, PAGE_STEP);
    expect(summary).toMatchObject({ failed: 0, leftOut: [{ who: null, refused: 1, pages: 1 }] });
    expect(summary.pages).toHaveLength(8);
  });

  it("is a finding on a site that lets only AltoRankBot in", async () => {
    const { summary } = await read({ missing: 403, refuse: ({ agent }) => !isAltoRankBot(agent) && 403 });
    expect(summary).toMatchObject({ fetched: 39, failed: 1, leftOut: [] });
  });

  it("is not asked for as AltoRankBot where robots.txt keeps AltoRankBot out", async () => {
    const { asked } = await read({ robots: "User-agent: AltoRankBot\nDisallow: /blog/", refuse: closedPosts(1, 2) });
    expect(asked.filter((a) => a.status === 403)).toHaveLength(2);
    expect(asked.filter((a) => a.agent === "AltoRankBot")).toHaveLength(0);
  });
});

describe("more than two refused pages", () => {
  it("are left out, and the rest is read", async () => {
    const { asked, summary, row } = await read({ refuse: closedPosts(2, 5) });
    expect(summary).toMatchObject({ fetched: 35, failed: 1, truncated: true, leftOut: [{ who: null, kind: "refused", refused: 4, pages: 4 }] });
    for (const n of [2, 3, 4, 5]) expect(row(post(n))).not.toHaveProperty("status");
    expect(asked.filter((a) => a.status === 200)).toHaveLength(2 + 35);
  });

  it("in one folder close it, and the rest is read", async () => {
    const { asked, summary, db } = await read({ refuse: ({ path }) => path.startsWith("/blog/") && 403 });
    expect(summary).toMatchObject({ fetched: 5, failed: 0, truncated: false, leftOut: [{ who: "/blog", kind: "refused", refused: 5, pages: 46 }] });
    expect(summary.tech).toMatchObject({ pagesWithIssues: 0 });
    expect(asked).toHaveLength(15); // it was 42: five of the 46 are asked for, three of them under both names
    expect(refusing(ORIGIN)).toBe(false);
    // The planner knows the site's posts from their addresses.
    expect([...db.pages.keys()].filter((url) => url.includes("/blog/"))).toHaveLength(40);
  });

  it("wherever they are close the site: nothing more is asked, and none is stored as broken", async () => {
    for (const by of [403, 429, "challenge", "drop"] as const) {
      const { turnedAway, summary, db } = await read({ refuse: banAfter(12, { by }) }); // robots.txt, the sitemap and ten pages
      expect(turnedAway).toEqual([
        ...[10, 11, 12].flatMap((n) => [`auditor ${post(n)}`, `AltoRankBot ${post(n)}`]),
        "auditor /about", "auditor /contact", // the second name was no help at three addresses
      ]);
      const kind = { 403: "refused", 429: "rate", challenge: "challenge", drop: "dropped" }[by];
      expect(summary).toMatchObject({ fetched: 9, failed: 1, truncated: false, leftOut: [{ who: null, kind, refused: 5, pages: 41 }] });
      expect(summary.tech).toMatchObject({ pages: 10, pagesWithIssues: 1 });
      expect(refusalKind(ORIGIN)).toBe(kind); // for whoever reads the site next
      expect([...db.pages.values()].filter((p) => "status" in p)).toHaveLength(10);
    }
  });

  it("are told by what says most about them", async () => {
    const check = closedPosts(4, 4, "challenge")!, rest = closedPosts(2, 5)!;
    const { summary } = await read({ refuse: (request) => check(request) || rest(request) });
    expect(summary.leftOut).toEqual([{ who: null, kind: "challenge", refused: 4, pages: 4 }]);
  });

  it("are no findings when a cache goes on answering in between", async () => {
    for (const every of [2, 3, 5]) {
      const cached = (path: string) => path === "/" || Number(/part-(\d+)$/.exec(path)?.[1] ?? 1) % every === 0;
      const { summary, db } = await read({ cached, refuse: banAfter(12) });
      expect(summary).toMatchObject({ failed: 1 }); // the page that is gone
      expect([...db.pages.values()].filter((p) => p.status === 403)).toEqual([]);
    }
  });
});

describe("the addresses that were not read", () => {
  it("stay known, and nothing that is known about them is lost", async () => {
    const { db } = await read({}, NIGHTLY);
    db.pages.get(ORIGIN + "/pricing")!.page_type = "listing"; // what its markup said, which its address does not
    const good = structuredClone(db.pages);
    db.pages.delete(ORIGIN + post(20));
    const { summary } = await read({ refuse: banAfter(6) }, NIGHTLY, db);
    const stored = new Set(summary.pages.map((p) => p.url));
    expect(db.pages.size).toBe(51);
    expect(db.pages.get(ORIGIN + post(20))).toEqual({ workspace_id: "ws1", url: ORIGIN + post(20), path: post(20), page_type: "article" });
    for (const [url, row] of good) if (!stored.has(url) && url !== ORIGIN + post(20)) expect(db.pages.get(url)).toEqual(row);
  });

  it("are not stored for a site that turned nobody away", async () => {
    const { db } = await read({});
    expect([...db.pages.values()].filter((p) => !("status" in p))).toEqual([]);
  });
});

describe("pages that all lead to one closed page", () => {
  // The homepage is asked for under both names each time.
  it.each([["/login", 5 + 3], ["/", 5 + 5]])("send us there five times and no more, and the site is not closed by it: %s", async (closed, requests) => {
    resetHostCircuit();
    const listed = Array.from({ length: 12 }, (_, i) => `${ORIGIN}/members-${i}`);
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push(pathname);
      if (pathname === "/sitemap.xml") return new Response(`<urlset>${listed.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
      if (pathname === "/robots.txt") return new Response("", { status: 404 });
      return pathname === closed ? new Response("", { status: 403 }) : new Response(null, { status: 302, headers: { location: closed } });
    }) as typeof fetch;
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, PAGE_STEP);
    expect(asked.filter((path) => path === closed)).toHaveLength(requests);
    expect(asked.filter((path) => path.startsWith("/members-"))).toHaveLength(12);
    expect(summary).toMatchObject({ pages: [], leftOut: [{ who: closed, pages: 12 }] });
    expect(refusing(ORIGIN)).toBe(false);
  });
});

describe("several pages at a time", () => {
  /** Answers after as long as `says` takes for the page: 403 or, with `ok`, the page. */
  async function readAt(concurrency: number, says: (path: string) => { ok?: boolean; ms: number }) {
    resetHostCircuit();
    const host = stubHost({});
    const order: string[] = [];
    /** How many were open at each request. */
    const open: number[] = [];
    let now = 0;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      if (/\.(txt|xml)$/.test(pathname)) return host.fetch(url, init);
      order.push(pathname);
      open.push(++now);
      const { ok, ms } = says(pathname);
      await new Promise((done) => setTimeout(done, ms));
      now--;
      return ok ? host.fetch(url, init) : new Response("", { status: 403 });
    }) as typeof fetch;
    const progress: Array<[number, number]> = [];
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, { ...PAGE_STEP, concurrency, onProgress: (...at) => progress.push(at) });
    return { order, open, progress, summary };
  }

  it("ask a site that refuses them all for hardly more than one page at a time does", async () => {
    for (const [readers, most] of [[1, 5], [3, 5], [4, 6]]) {
      const { order, summary } = await readAt(readers, () => ({ ms: 1 }));
      expect(new Set(order).size).toBeLessThanOrEqual(most);
      expect(order.length).toBeLessThanOrEqual(most + 5); // some of them under both names
      expect(summary).toMatchObject({ pages: [], leftOut: [{ who: null, pages: 51 }] });
    }
  });

  it("are read again as many at a time once it was only some of them", async () => {
    const { open, progress, summary } = await readAt(4, (path) => ({ ok: !/part-[1-4]$/.test(path), ms: 5 }));
    expect(summary).toMatchObject({ fetched: 35, failed: 1, leftOut: [{ refused: 4 }] });
    expect(Math.min(...open.slice(-20, -4))).toBe(4);
    expect(progress.at(-1)).toEqual([40, 40]);
  });

  // Five refusals are in before the first page that answers: its answer opens the site again.
  it("wait for what is under way before they give a site up", async () => {
    const { summary } = await readAt(3, (path) => (path.startsWith("/blog/") ? { ms: 1 } : { ok: true, ms: 40 }));
    expect(summary).toMatchObject({ fetched: 5, leftOut: [{ who: "/blog", pages: 46 }] });
    expect(refusing(ORIGIN)).toBe(false);
  });
});

describe("a host that is known to refuse us", () => {
  it("is asked for no page, and is not taken to have refused us again", async () => {
    await withSiteReads(async () => {
      const { asked, db } = await read({});
      noteRefusal(ORIGIN, Date.now() - 59_000, "rate"); // the crawl of the same run was turned away; its sitemap is still at hand
      const before = asked.length;
      const summary = await syncSitePages(db.client, "ws1", DOMAIN, PAGE_STEP);
      expect(asked).toHaveLength(before);
      expect(summary).toMatchObject({ discovered: 51, pages: [], leftOut: [{ who: null, kind: "rate", pages: 51 }] });
      expect(refusing(ORIGIN, Date.now() + 2_000)).toBe(false);
    });
  });
});

describe("another host that refuses us", () => {
  /** The posts live on blog.example: a redirect leads there, or the sitemap names it. */
  async function readWithBlogElsewhere(by: "redirect" | "sitemap", answer: () => Response, opts = PAGE_STEP) {
    resetHostCircuit();
    const host = stubHost({});
    const elsewhere: string[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === "blog.example") return elsewhere.push(pathname), answer();
      if (pathname.startsWith("/blog/")) return new Response(null, { status: 301, headers: { location: `https://blog.example${pathname}` } });
      const res = await host.fetch(url, init);
      return by === "sitemap" && pathname === "/sitemap.xml" ? new Response((await res.text()).replaceAll(`${ORIGIN}/blog/`, "https://blog.example/blog/")) : res;
    }) as typeof fetch;
    const db = pagesDb();
    const summary = await syncSitePages(db.client, "ws1", DOMAIN, opts);
    return { elsewhere, summary, db };
  }
  const no = (status: number, headers: Record<string, string> = {}) => () => new Response("", { status, headers });

  it.each(["redirect", "sitemap"] as const)("is named with its pages, and this site is read to the end: %s", async (by) => {
    for (const [kind, answer] of [["refused", no(403)], ["rate", no(429)], ["challenge", no(403, { "cf-mitigated": "challenge" })]] as const) {
      const { elsewhere, summary, db } = await readWithBlogElsewhere(by, answer);
      expect(elsewhere).toHaveLength(8); // five posts, three of them under both names
      expect(summary).toMatchObject({ fetched: 5, failed: 0, leftOut: [{ who: "blog.example", kind, refused: 5, pages: 46 }] });
      expect(refusing(ORIGIN)).toBe(false);
      expect([...db.pages.values()].filter((p) => p.tech_issue_count)).toEqual([]);
    }
  });
});

describe("a site that says no before there is a page to ask for", () => {
  it("is not said to have no sitemap", async () => {
    const { asked, summary, db } = await read({ refuse: banAfter(1) });
    expect(asked).toHaveLength(5); // robots.txt, then the sitemap and the homepage under both names
    expect(summary).toMatchObject({ discovered: 0, fetched: 0, leftOut: [{ who: null, kind: "refused", pages: 0 }] });
    expect(db.pages.size).toBe(0);
  });
});

/** The nightly pass uses the same function. A night on which the site refused it wrote empty titles and scores over good ones. */
describe("what an earlier night stored", () => {
  it("is left alone for a page that did not load, which only says that it did not", async () => {
    const { db } = await read({}); // the first look, which also stores its findings
    const good = { ...db.pages.get(ORIGIN + post(4)), page_type: "page" }; // what its markup said; its address says "article"
    db.pages.set(ORIGIN + post(4), good);
    expect(good).toMatchObject({ title: expect.any(String), h1: expect.any(String), seo_score: expect.any(Number), tech_checked_at: expect.any(String) });
    for (const [answer, error] of [[503, "HTTP 503"], [403, "HTTP 403"], ["drop", "UND_ERR_SOCKET"]] as const) {
      const { row } = await read({ refuse: ({ path }) => path === post(4) && answer }, NIGHTLY, db);
      expect(row(post(4))).toEqual({ ...good, status: answer === "drop" ? 0 : answer, error, last_crawled_at: expect.any(String) });
    }
  });

  it("is cleared for a page that is gone", async () => {
    const { db } = await read({ nothingGone: true }, NIGHTLY);
    expect(db.pages.get(ORIGIN + GONE[0])).toMatchObject({ status: 200, title: expect.any(String) });
    const { row } = await read({}, NIGHTLY, db);
    expect(row(GONE[0])).toMatchObject({ status: 404, title: null, extract: null });
  });
});
