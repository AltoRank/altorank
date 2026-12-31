import { afterEach, describe, expect, it } from "vitest";
import { syncSitePages, type SyncOptions } from "../site-crawl";
import { withSiteReads } from "../site-urls";
import { noteRefusal, refusalKind, refusing, rememberWord, resetHostCircuit } from "@/lib/audit/host-circuit";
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
/** As the nightly job asks: with the findings, which it takes over from the first look. */
const NIGHT: SyncOptions = { ...NIGHTLY, techChecks: true };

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
/** A site of just `addresses`, all of them in its sitemap. Returns what it was asked for. */
function serve(addresses: string[], statusOf: (url: string) => number) {
  resetHostCircuit();
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    if (url.endsWith("/sitemap.xml")) return new Response(`<urlset>${addresses.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
    return new Response("<html></html>", { status: url.endsWith("/robots.txt") ? 404 : statusOf(url), headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  return asked;
}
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
    serve([`${ORIGIN}/a`, ...Array.from({ length: 8 }, (_, i) => `https://docs.example/${i}`)], (url) => (url === `${ORIGIN}/a` ? 403 : 200));
    const summary = await syncSitePages(pagesDb().client, "ws1", DOMAIN, PAGE_STEP);
    expect(summary).toMatchObject({ failed: 0, leftOut: [{ who: null, refused: 1, pages: 1 }] });
    expect(summary.pages).toHaveLength(8);
  });

  // It had refused the crawl a minute before, with two others that this step does not ask for.
  it("is no finding when the crawl was turned away by others too", async () => {
    await withSiteReads(async () => {
      for (const [others, found] of [[[8], [403]], [[8, 44], []]] as const) {
        const db = pagesDb();
        resetHostCircuit();
        for (const n of [7, ...others]) rememberWord(ORIGIN + post(n), { at: ORIGIN + post(n), kind: "refused" });
        globalThis.fetch = stubHost({ refuse: closedPosts(7, 7) }).fetch;
        await syncSitePages(db.client, "ws1", DOMAIN, PAGE_STEP);
        expect([...db.pages.values()].map((p) => p.status).filter((status) => status === 403)).toEqual(found);
      }
    });
  });

  // One or two are too few to doubt the site, and no fault of these pages.
  it("is no finding about a cart or a checkout, which shops close to readers on purpose", async () => {
    const open = ["/", "/about", "/services", "/contact", "/news", "/prices", "/cartoons"];
    for (const opts of [PAGE_STEP, NIGHT]) {
      for (const [closed, found] of [[["/it/cart"], []], [["/checkout", "/my-account/orders"], []], [["/cart", "/team"], ["/team"]]]) {
        serve([...closed, ...open].map((path) => ORIGIN + path), (url) => (closed.includes(new URL(url).pathname) ? 403 : 200));
        const db = pagesDb();
        const { leftOut } = await syncSitePages(db.client, "ws1", DOMAIN, opts);
        expect([...db.pages.values()].filter((p) => p.status === 403).map((p) => p.path)).toEqual(found);
        const n = closed.length - found.length;
        expect(leftOut).toEqual([{ who: null, kind: "refused", refused: n, pages: n, onPurpose: true }]);
      }
    }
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

  // The newest twelve are for members. "/blog turned our reader away" stood
  // under a blog of which we had just read thirty posts.
  // Of the oldest twelve, eight are asked for before the folder counts as closed.
  it.each([["newest", 1, 12], ["oldest", 34, 8]])("in a folder that we have read others of are those pages' doing, not the folder's: the %s", async (_, from, refused) => {
    const { summary } = await read({ refuse: closedPosts(from, from + 11) }, { ...PAGE_STEP, maxPages: 60 });
    expect(summary).toMatchObject({ fetched: 38, failed: 1, truncated: false, leftOut: [{ who: null, kind: "refused", refused, pages: 12 }] });
    expect(refusing(ORIGIN)).toBe(false);
  });

  // On such a site none of its other posts was read, on any night.
  it.each([["the first look", PAGE_STEP, 3], ["a night", { ...NIGHT, maxPages: 60 }, 4]] as const)("at the head of a blog do not cost the rest of it, on a site with more pages than %s reads", async (_, opts, closed) => {
    const posts = Array.from({ length: 20 }, (_, i) => `${ORIGIN}/blog/${i + 1}`);
    serve([...posts, ...Array.from({ length: 90 }, (_, i) => `${ORIGIN}/page-${i + 1}`)], (url) => (posts.indexOf(url) >= 0 && posts.indexOf(url) < closed ? 403 : 200));
    const { pages, leftOut } = await syncSitePages(pagesDb().client, "ws1", DOMAIN, opts);
    expect(pages.filter((p) => p.path.startsWith("/blog/"))).toHaveLength(20 - closed);
    expect(leftOut).toMatchObject([{ who: null, refused: closed, pages: closed }]);
  });

  // They are closed to every reader, and need no word about a firewall.
  it("are marked when all of them are pages that sites close on purpose", async () => {
    const shut = ["/cart", "/it/checkout/", "/account/login", "/mein-konto.html"].map((p) => ORIGIN + p);
    const open = ["/about", "/services", "/contact", "/news", "/prices"].map((p) => ORIGIN + p);
    for (const [closed, onPurpose] of [[shut, true], [[...shut, `${ORIGIN}/cartoons`], undefined]] as const) {
      serve([...closed, ...open], (url) => (open.includes(url) ? 200 : 403));
      const { leftOut } = await syncSitePages(pagesDb().client, "ws1", DOMAIN, PAGE_STEP);
      expect(leftOut).toEqual([{ who: null, kind: "refused", refused: closed.length, pages: closed.length, onPurpose }]);
    }
  });

  // The last eight of its list. A ban looks the same, but not to a page that has answered.
  it("are told from a ban by a page that we have read, which is stored, counted and reported once", async () => {
    const list = Array.from({ length: 20 }, (_, i) => `${ORIGIN}/page-${i + 1}`);
    for (const [maxPages, refused] of [[40, 8], [18, 6]]) {
      const asked = serve(list, (url) => (Number(url.split("-")[1]) > 12 ? 403 : 200));
      const done: number[] = [], db = pagesDb();
      const { fetched, pages, leftOut } = await syncSitePages(db.client, "ws1", DOMAIN, { ...PAGE_STEP, maxPages, onProgress: (n) => done.push(n) });
      const again = asked.filter((url) => asked.indexOf(url) !== asked.lastIndexOf(url) && Number(url.split("-")[1]) <= 12);
      expect(new Set(again).size).toBeGreaterThan(0);
      expect(done).toEqual(Array.from({ length: 12 + refused }, (_, i) => i + 1));
      expect(fetched).toBe(12);
      expect(pages).toHaveLength(12);
      expect(leftOut).toMatchObject([{ who: null, refused }]);
    }
  });

  it("wherever they are close the site: nothing more is asked, and none is stored as broken", async () => {
    for (const by of [403, 429, "challenge", "drop"] as const) {
      const { turnedAway, summary, db } = await read({ refuse: banAfter(12, { by }) }); // robots.txt, the sitemap and ten pages
      expect(turnedAway).toEqual([
        ...[10, 11, 12].flatMap((n) => [`auditor ${post(n)}`, `AltoRankBot ${post(n)}`]),
        // The second name was no help at three addresses; the homepage is always worth it.
        "auditor /pricing", "auditor /", "AltoRankBot /",
      ]);
      const kind = { 403: "refused", 429: "rate", challenge: "challenge", drop: "dropped" }[by];
      expect(summary).toMatchObject({ fetched: 9, failed: 1, truncated: false, leftOut: [{ who: null, kind, refused: 5, pages: 41 }] });
      expect(summary.tech).toMatchObject({ pages: 10, pagesWithIssues: 1 });
      expect(refusalKind(ORIGIN)).toBe(kind); // for whoever reads the site next
      expect([...db.pages.values()].filter((p) => "status" in p)).toHaveLength(10);
    }
  });

  // One checkout behind a bot check made one of the whole blog.
  it("are told by what is true of all of them", async () => {
    const check = closedPosts(4, 4, "challenge")!, rest = closedPosts(2, 5)!;
    const { summary } = await read({ refuse: (request) => check(request) || rest(request) });
    expect(summary.leftOut).toEqual([{ who: null, kind: "refused", refused: 4, pages: 4 }]);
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

// acme.example is the old name, and forwards to acmepumps.example, where the
// sitemap says its pages are.
describe("a site that is known under another name too", () => {
  it("is told of its own pages as its own, and is left alone after a ban", async () => {
    for (const banned of [false, true]) {
      resetHostCircuit();
      const host = stubHost({ refuse: banned ? banAfter(12) : closedPosts(1, 4) });
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        const res = await host.fetch(url, init);
        const text = (await res.text()).replaceAll("acme.example", "acmepumps.example");
        return Object.defineProperty(new Response(text, { status: res.status, headers: res.headers }), "url", { value: url.replace("acme.example", "acmepumps.example") });
      }) as typeof fetch;
      const { fetched, leftOut } = await syncSitePages(pagesDb().client, "ws1", DOMAIN, PAGE_STEP);
      expect(leftOut).toMatchObject([{ who: null, refused: banned ? 5 : 4 }]);
      expect(fetched).toBe(banned ? 9 : 35);
      expect(refusing(ORIGIN)).toBe(banned);
    }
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

  // nginx answers with a 503 to whoever asks too fast, and so does a server that
  // is down. The nights wrote "Page does not load" about half of a healthy site.
  it("stands with its findings when three pages or more do not load: the server has a bad night", async () => {
    const late = () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }));
    const answers: Array<[string, Array<number | "late">, SyncOptions, boolean]> = [
      ["three are down", [503, 503, 503], NIGHT, true],
      ["of three, one never answers", [502, "late", 504], NIGHT, true],
      ["Cloudflare says that the server behind it is down", [520, 522, 524], NIGHT, true],
      ["two are down by themselves", [503, "late"], NIGHT, false],
      ["three have an error of their own", [500, 500, 500], NIGHT, false],
      ["three are down in a first look, which has nothing better to say", [503, 503, 503], PAGE_STEP, false],
    ];
    for (const [name, says, opts, stands] of answers) {
      const { db } = await read({});
      const good = structuredClone(db.pages);
      resetHostCircuit();
      const host = stubHost({});
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        const n = Number(/part-(\d+)$/.exec(url)?.[1] ?? 0);
        const said = n === 9 ? 500 : says[n - 4]; // the fourth post and those after it, and one with an error of its own
        return said === "late" ? late() : said ? new Response("", { status: said }) : host.fetch(url, init);
      }) as typeof fetch;
      await syncSitePages(db.client, "ws1", DOMAIN, opts);
      for (const [i, said] of says.entries()) {
        const { tech_findings, tech_issue_count, tech_checked_at } = good.get(ORIGIN + post(4 + i))!;
        const row = db.pages.get(ORIGIN + post(4 + i));
        expect(row, name).toMatchObject({ status: said === "late" ? 0 : said, title: expect.any(String) });
        expect(row, name).toMatchObject(stands ? { tech_findings, tech_issue_count, tech_checked_at } : { tech_findings: [{ code: "http_error" }], tech_issue_count: 1 });
      }
      expect(db.pages.get(ORIGIN + post(9)), name).toMatchObject({ status: 500, tech_findings: [{ code: "http_error" }] });
    }
  });

  // The last page before the site counts as closed is one that has been read.
  it.each([["a page we have read", "hash", "/old"], ["just an address", null, "/a"]])("tells a ban from closed pages, or a page of this night is asked for again: %s", async (_, content_hash, last) => {
    const db = pagesDb();
    db.pages.set(`${ORIGIN}/old`, { workspace_id: "ws1", url: `${ORIGIN}/old`, path: "/old", content_hash });
    let banned = false; // after the first page
    const asked = serve(["/a", "/1", "/2", "/3", "/old", "/4", "/5"].map((path) => ORIGIN + path), () => (banned ? 403 : ((banned = true), 200)));
    const summary = await syncSitePages(db.client, "ws1", DOMAIN, NIGHTLY);
    const pages = asked.map((url) => new URL(url).pathname).filter((path) => !/\.(txt|xml)$/.test(path));
    expect(pages).toEqual(["/a", "/1", "/1", "/2", "/2", "/3", "/3", "/5", last]); // three under both names
    expect(summary).toMatchObject({ fetched: 1, failed: 0, leftOut: [{ who: null, kind: "refused", pages: 6 }] });
    expect(refusing(ORIGIN)).toBe(true);
  });

  it("is cleared for a page that is gone", async () => {
    const { db } = await read({ nothingGone: true }, NIGHTLY);
    expect(db.pages.get(ORIGIN + GONE[0])).toMatchObject({ status: 200, title: expect.any(String) });
    const { row } = await read({}, NIGHTLY, db);
    expect(row(GONE[0])).toMatchObject({ status: 404, title: null, extract: null });
  });
});

// Nobody would look at such a page again: its finding stood on the site's page of issues for ever.
describe("a finding whose page is no longer read", () => {
  const without = (path: string) => (sitemap: string) => sitemap.replace(new RegExp(`<url><loc>${ORIGIN}${path}</loc>.*?</url>`), "");
  /** The first look finds a removed post, and a night comes after it on which these files are different. */
  async function night(files: Record<string, (body: string) => string | number>, opts: SyncOptions = NIGHT, rules: HostRules = {}, db = pagesDb()) {
    await read({}, { ...PAGE_STEP, maxPages: 60 }, db);
    const before = structuredClone(db.pages);
    resetHostCircuit();
    const host = stubHost(rules);
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      const res = await host.fetch(url, init);
      const file = files[pathname]?.(await res.clone().text());
      return file === undefined ? res : typeof file === "number" ? new Response("", { status: file }) : new Response(file);
    }) as typeof fetch;
    await syncSitePages(db.client, "ws1", DOMAIN, opts);
    return { before, after: db.pages };
  }
  const cleared = { tech_findings: null, tech_issue_count: null, tech_checked_at: null };
  const removed = ORIGIN + GONE[0];

  it("goes with the page: taken out of the sitemap, or past what a night reads", async () => {
    const { before, after } = await night({ "/sitemap.xml": without(GONE[0]) });
    expect(before.get(removed)).toMatchObject({ tech_issue_count: 1, tech_checked_at: expect.any(String) });
    expect(after.get(removed)).toEqual({ ...before.get(removed), ...cleared });
    expect([...after.values()].filter((p) => !p.tech_checked_at)).toHaveLength(1);

    const short = await night({}, { ...NIGHT, maxPages: 20 });
    expect(short.after.get(ORIGIN + post(30))).toEqual({ ...short.before.get(ORIGIN + post(30)), ...cleared });
    expect([...short.after.values()].filter((p) => p.tech_checked_at)).toHaveLength(20);
  });

  // An index of two files, of which one does not come: is the post gone, or is its file?
  const index = `<sitemapindex>${["posts", "pages"].map((name) => `<sitemap><loc>${ORIGIN}/${name}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
  it.each<[string, Parameters<typeof night>]>([
    ["a file of the sitemap did not come", [{ "/sitemap.xml": () => index, "/posts.xml": () => `<urlset><url><loc>${ORIGIN}${post(1)}</loc></url></urlset>` }]],
    ["the sitemap did not come", [{ "/sitemap.xml": () => 503 }]],
    ["there is no sitemap any more, and the blog lists its newest posts only", [{ "/robots.txt": () => "", "/sitemap.xml": () => 404 }]],
    ["robots.txt keeps us out", [{ "/robots.txt": () => "User-agent: *\nDisallow: /", "/sitemap.xml": without(GONE[0]) }]],
    ["it was asked for some pages only", [{ "/sitemap.xml": without(GONE[0]) }, { ...NIGHT, only: "/services" }]],
    ["it does not look for findings", [{ "/sitemap.xml": without(GONE[0]) }, NIGHTLY]],
    ["it was a first look", [{ "/sitemap.xml": without(GONE[0]) }, PAGE_STEP]],
  ])("stays when %s", async (_, args) => {
    const { before, after } = await night(...args);
    expect(after.get(removed)).toEqual(before.get(removed));
  });

  it("is taken away once, and a night that cannot do it says so", async () => {
    const { db } = await read({}, { ...PAGE_STEP, maxPages: 60 });
    for (const times of [1, 0]) {
      db.written.length = 0;
      resetHostCircuit();
      const host = stubHost({});
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        const res = await host.fetch(url, init);
        return url.endsWith("/sitemap.xml") ? new Response(without(GONE[0])(await res.text())) : res;
      }) as typeof fetch;
      await syncSitePages(db.client, "ws1", DOMAIN, NIGHT);
      expect(db.written.filter((row) => row.url === removed)).toHaveLength(times);
    }
    const broken = pagesDb({ fails: ([row]) => row.tech_checked_at === null && "canceling statement due to statement timeout" });
    await expect(night({ "/sitemap.xml": without(GONE[0]) }, NIGHT, {}, broken)).rejects.toThrow("statement timeout");
  });

  // The five pages behind the blog are past the cap, and read in place of its posts.
  it("stays where the site kept us from the page, and where another was read in its place", async () => {
    const { before, after } = await night({}, { ...NIGHT, maxPages: 40 }, { refuse: ({ path }) => path.startsWith("/blog/") && 403 });
    for (const url of [removed, ORIGIN + post(20)]) expect(after.get(url)).toEqual(before.get(url));
    expect(after.get(`${ORIGIN}/pricing`)).toMatchObject({ status: 200, tech_checked_at: expect.any(String) });
  });
});
