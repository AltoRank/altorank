import { afterEach, describe, expect, it } from "vitest";
import { syncSitePages, type SyncOptions } from "../site-crawl";
import { withSiteReads } from "../site-urls";
import { noteRefusal, resetHostCircuit } from "@/lib/audit/host-circuit";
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
const closedPosts = (from: number, to: number): HostRules["refuse"] => ({ path }) => {
  const n = Number(/part-(\d+)$/.exec(path)?.[1] ?? 0);
  return n >= from && n <= to && 403;
};

describe("a page that is refused", () => {
  it("is asked for once more as AltoRankBot, which then reads the rest", async () => {
    const { asked, summary } = await read({
      nothingGone: true,
      refuse: ({ agent, path }) => !isAltoRankBot(agent) && !/\.(txt|xml)$/.test(path) && 403,
    });
    expect(summary).toMatchObject({ fetched: 40, failed: 0, refused: null });
    expect(summary.tech).toMatchObject({ pagesWithIssues: 0 });
    const pages = asked.slice(2).map((a) => a.agent);
    expect(pages).toEqual(["auditor", ...Array(40).fill("AltoRankBot")]);
  });

  it("is a finding about that page when both are refused and the homepage answers", async () => {
    const { asked, turnedAway, summary, row } = await read({ missing: 403 });
    expect(turnedAway).toEqual([`auditor ${GONE[0]}`, `AltoRankBot ${GONE[0]}`]);
    expect(asked.filter((a) => a.path === "/")).toHaveLength(1);
    expect(asked.at(-1)).toMatchObject({ path: "/", status: 200 });
    expect(summary).toMatchObject({ fetched: 39, failed: 1, refused: null });
    expect(row(GONE[0])).toMatchObject({ status: 403, tech_issue_count: 1, tech_findings: [{ code: "http_error" }] });
  });

  it("is a finding on a site that lets only AltoRankBot in, whose homepage is asked under that name", async () => {
    const { asked, summary } = await read({ missing: 403, refuse: ({ agent }) => !isAltoRankBot(agent) && 403 });
    expect(asked.at(-1)).toMatchObject({ path: "/", agent: "AltoRankBot", status: 200 });
    expect(summary).toMatchObject({ fetched: 39, failed: 1, refused: null });
  });

  it("is not asked for as AltoRankBot where robots.txt keeps AltoRankBot out", async () => {
    const { asked } = await read({ robots: "User-agent: AltoRankBot\nDisallow: /blog/", refuse: closedPosts(1, 2) });
    expect(asked.filter((a) => a.status === 403)).toHaveLength(2);
    expect(asked.filter((a) => a.agent === "AltoRankBot")).toHaveLength(0);
  });
});

describe("three refused pages", () => {
  it("stop the run when the homepage is refused too, and none of them is stored", async () => {
    const { turnedAway, summary, db } = await read({ refuse: banAfter(12) }); // robots.txt, the sitemap and ten pages
    expect(turnedAway).toEqual([
      ...[10, 11, 12].flatMap((n) => [`auditor ${post(n)}`, `AltoRankBot ${post(n)}`]),
      "auditor /",
    ]);
    expect(summary).toMatchObject({ refused: "refused", fetched: 9, failed: 1, truncated: true });
    expect(summary.tech).toMatchObject({ pages: 10, pagesWithIssues: 1 });
    expect([...db.pages.values()].map((p) => p.status).sort()).toEqual([...Array(9).fill(200), 404]);
  });

  it("are findings when the homepage answers", async () => {
    const { asked, summary, row } = await read({ refuse: closedPosts(2, 5) });
    expect(asked.filter((a) => a.path === "/")).toHaveLength(2); // after the third, and for the fourth at the end
    expect(summary).toMatchObject({ refused: null, fetched: 35, failed: 5 });
    for (const n of [2, 3, 4, 5]) expect(row(post(n))).toMatchObject({ status: 403, tech_issue_count: 1 });
  });

  // Every other page comes from a cache, which goes on answering, and so does the homepage without a query.
  it("need not be in a row", async () => {
    const cached = (path: string) => path === "/" || Number(/part-(\d+)$/.exec(path)?.[1] ?? 1) % 2 === 0;
    const { turnedAway, summary } = await read({ cached, refuse: banAfter(12) });
    expect(turnedAway).toEqual([...[19, 21, 23].flatMap((n) => [`auditor ${post(n)}`, `AltoRankBot ${post(n)}`]), "auditor /"]);
    expect(summary).toMatchObject({ refused: "refused", failed: 1 }); // the page that is gone
  });

  it("can be closed connections as well", async () => {
    const { turnedAway, summary } = await read({ refuse: banAfter(12, { by: "drop" }) });
    expect(turnedAway).toHaveLength(7);
    expect(summary).toMatchObject({ refused: "dropped", fetched: 9, failed: 1 });
  });
});

describe("four pages at a time", () => {
  /** Every page is refused at once, and the homepage says `answers`, one after another, and takes longer over it. */
  async function readAtOnce(answers: number[], maxPages = 40) {
    resetHostCircuit();
    const host = stubHost({ refuse: ({ path }) => !/\.(txt|xml)$/.test(path) && 403 });
    let homepage = 0;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (new URL(url).pathname !== "/") return host.fetch(url, init);
      const status = answers[homepage++];
      await new Promise((done) => setTimeout(done, 30));
      return new Response("", { status });
    }) as typeof fetch;
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, { ...PAGE_STEP, concurrency: 4, maxPages });
    return { pages: host.asked.length - 2, homepage, summary };
  }

  it("ask the homepage once, and wait for what it says", async () => {
    const { pages, homepage, summary } = await readAtOnce([403]);
    expect({ pages, homepage }).toEqual({ pages: 12, homepage: 1 }); // six pages, each under both names
    expect(summary).toMatchObject({ refused: "refused", pages: [] });
  });

  it("do not take its answer for the pages that were refused meanwhile", async () => {
    const { homepage, summary } = await readAtOnce([200, 403], 6);
    expect(homepage).toBe(2);
    expect(summary).toMatchObject({ refused: "refused", pages: [] });
  });
});

describe("a host that is known to refuse us", () => {
  it("is asked for no page, and none is counted as looked at", async () => {
    await withSiteReads(async () => {
      const { asked, db } = await read({});
      noteRefusal(ORIGIN); // the crawl of the same run was turned away; its sitemap is still at hand
      const before = asked.length;
      const looked: number[] = [];
      const summary = await syncSitePages(db.client, "ws1", DOMAIN, { ...PAGE_STEP, onProgress: (n) => looked.push(n) });
      expect(asked).toHaveLength(before);
      expect(looked).toEqual([]);
      expect(summary).toMatchObject({ discovered: 51, refused: "refused", pages: [] });
    });
  });

  it("is not asked again by way of a redirect", async () => {
    resetHostCircuit();
    const host = stubHost({});
    const elsewhere: string[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === "blog.example") return elsewhere.push(pathname), new Response("", { status: 403 });
      if (pathname.startsWith("/blog/")) return new Response(null, { status: 301, headers: { location: `https://blog.example${pathname}` } });
      return host.fetch(url, init);
    }) as typeof fetch;
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, { ...PAGE_STEP, maxPages: 60 });
    expect(elsewhere).toHaveLength(7); // three posts under both names, and the homepage there
    expect(summary).toMatchObject({ refused: "refused", fetched: 5, failed: 0 });
  });
});

describe("a site that says no to everything", () => {
  it.each([["rate", 429], ["challenge", "challenge"]] as const)("is taken at its word on the first page: %s", async (kind, answer) => {
    const { asked, summary } = await read({ refuse: ({ count }) => count > 6 && answer });
    expect(asked).toHaveLength(8); // both agents, and nobody asks the homepage
    expect(summary).toMatchObject({ refused: kind, fetched: 3, failed: 1 });
  });

  it("is not said to have no sitemap when the sitemap was refused", async () => {
    const { summary, db } = await read({ refuse: banAfter(1) });
    expect(summary).toMatchObject({ refused: "refused", discovered: 0, fetched: 0 });
    expect(db.pages.size).toBe(0);
  });
});

/** The nightly pass uses the same function. A night on which the site refused it wrote empty titles and scores over good ones. */
describe("what an earlier night stored", () => {
  it("is left alone when the site refuses this one", async () => {
    const { db } = await read({}, NIGHTLY);
    const good = structuredClone(db.pages);
    const { summary } = await read({ refuse: banAfter(6) }, NIGHTLY, db);
    expect(summary).toMatchObject({ refused: "refused", fetched: 3 });
    const read3 = new Set(summary.pages.map((p) => p.url));
    for (const [url, row] of good) if (!read3.has(url)) expect(db.pages.get(url)).toEqual(row);
  });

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
