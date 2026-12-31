import { afterEach, describe, it, expect } from "vitest";
import {
  childRank,
  feedEntries,
  feedLinksIn,
  getSiteFile,
  isSitemapIndex,
  looksLikePost,
  nextPageOf,
  prioritiseSiteUrls,
  readSiteUrls,
  siteReadRequests,
  sitemapEntries,
  withSiteReads,
  type SiteGet,
} from "../site-urls";
import { clearRefusal, noteRefusal, refusing, rememberDoubt, resetHostCircuit } from "@/lib/audit/host-circuit";
import { intentWords, wordsCover } from "@/lib/keyword-research/intent";
import { slugWords } from "../recommendations";

describe("looksLikePost", () => {
  it.each([
    ["https://x.co/blog/how-to-rank", true],
    ["https://x.co/blogs/news/care-guide", true],
    ["https://x.co/magazine/story-1", true],
    ["https://x.co/journal/entry", true],
    ["https://x.co/learn/what-is-geo", true],
    ["https://x.co/it/articoli/come-fare", true],
    ["https://x.co/2026/09/a-dated-post/", true],
    ["https://x.co/how-to-choose-a-crm-in-2026/", true],
  ])("%s is a post", (url, want) => expect(looksLikePost(url)).toBe(want));

  it.each([
    "https://x.co/",
    "https://x.co/blog/",
    "https://x.co/blogs/news",
    "https://x.co/blogs/my-handle",
    "https://x.co/blog/de",
    "https://x.co/blog/page/2/",
    "https://x.co/category/news/",
    "https://x.co/tag/seo/",
    "https://x.co/pricing",
    "https://x.co/web-design-agency",
    "https://x.co/privacy-policy-and-cookie-terms/",
    "https://x.co/wp-content/uploads/a-b-c-d.jpg",
  ])("%s is not", (url) => expect(looksLikePost(url)).toBe(false));

  it("trusts a post list for a root-level slug, but not for the pages every site has", () => {
    expect(looksLikePost("https://x.co/short-post/", { fromPostList: true })).toBe(true);
    expect(looksLikePost("https://x.co/pricing/", { fromPostList: true })).toBe(false);
  });
});

describe("parsing", () => {
  it("reads lastmod beside each loc, and tells an index from a sitemap", () => {
    const xml = `<urlset><url><loc>https://x.co/a</loc><lastmod>2026-09-01</lastmod></url><url><loc>https://x.co/b&amp;c</loc></url></urlset>`;
    expect(sitemapEntries(xml)).toEqual([
      { loc: "https://x.co/a", lastmod: "2026-09-01T00:00:00.000Z" },
      { loc: "https://x.co/b&c", lastmod: null },
    ]);
    expect(isSitemapIndex(xml)).toBe(false);
    expect(isSitemapIndex(`<sitemapindex><sitemap><loc>https://x.co/p.xml</loc></sitemap></sitemapindex>`)).toBe(true);
  });

  it("ranks post sitemaps first and products, taxonomy and media last", () => {
    expect(childRank("https://x.co/post-sitemap.xml")).toBe(0);
    expect(childRank("https://x.co/wp-sitemap-posts-post-1.xml")).toBe(0);
    expect(childRank("https://x.co/sitemap_blogs_1.xml")).toBe(0);
    expect(childRank("https://x.co/page-sitemap.xml")).toBe(1);
    expect(childRank("https://x.co/sitemap_products_1.xml?from=1&to=9")).toBe(3);
    expect(childRank("https://x.co/category-sitemap.xml")).toBe(3);
    expect(childRank("https://x.co/wp-sitemap-taxonomies-post_tag-1.xml")).toBe(3);
  });

  it("reads RSS and Atom entries with their dates", () => {
    const rss = `<rss><channel><item><link>https://x.co/p1</link><pubDate>Tue, 30 Sep 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
    const atom = `<feed><entry><link rel="alternate" href="https://x.co/p2"/><published>2026-09-29T00:00:00Z</published></entry></feed>`;
    expect(feedEntries(rss)).toEqual([{ loc: "https://x.co/p1", lastmod: "2026-09-30T10:00:00.000Z" }]);
    expect(feedEntries(atom)).toEqual([{ loc: "https://x.co/p2", lastmod: "2026-09-29T00:00:00.000Z" }]);
  });

  it("finds the post feed a page declares, not its comment feed", () => {
    const head = `<link rel="alternate" type="application/rss+xml" href="/feed/"><link rel="alternate" type="application/rss+xml" href="/comments/feed/">`;
    expect(feedLinksIn(head, "https://x.co")).toEqual(["https://x.co/feed/"]);
  });

  it("follows rel=next, or a /page/N+1 link", () => {
    expect(nextPageOf(`<link rel="next" href="/blog/page/2/">`, "https://x.co/blog/")).toBe("https://x.co/blog/page/2/");
    expect(nextPageOf(`<a href="/blog/page/3/">3</a>`, "https://x.co/blog/page/2/")).toBe("https://x.co/blog/page/3/");
    expect(nextPageOf(`<a href="/about">about</a>`, "https://x.co/blog/")).toBeNull();
  });
});

describe("prioritiseSiteUrls", () => {
  it("puts posts first, newest first, undated posts after dated ones, then the rest in order", () => {
    const out = prioritiseSiteUrls([
      { url: "https://x.co/pricing", lastmod: "2026-10-01T00:00:00.000Z", fromPostList: false },
      { url: "https://x.co/blog/old", lastmod: "2025-01-01T00:00:00.000Z", fromPostList: false },
      { url: "https://x.co/blog/undated", lastmod: null, fromPostList: false },
      { url: "https://x.co/blog/new", lastmod: "2026-09-01T00:00:00.000Z", fromPostList: false },
      { url: "https://x.co/about", lastmod: null, fromPostList: false },
    ], 4).map((e) => e.url);
    expect(out).toEqual(["https://x.co/blog/new", "https://x.co/blog/old", "https://x.co/blog/undated", "https://x.co/pricing"]);
  });
});

describe("readSiteUrls", () => {
  const getFrom = (files: Record<string, string>, asked: string[] = []): SiteGet => async (url) => {
    asked.push(url);
    const body = files[url] ?? null;
    return { status: body === null ? 404 : 200, body, finalUrl: url };
  };

  it("probes the conventional sitemap paths only until one answers", async () => {
    const asked: string[] = [];
    const read = await readSiteUrls("x.co", {
      get: getFrom({ "https://x.co/sitemap.xml": `<urlset><url><loc>https://x.co/blog/a</loc></url></urlset>` }, asked),
    });
    expect(read.source).toBe("sitemap");
    expect(read.urls.map((u) => u.url)).toEqual(["https://x.co/blog/a"]);
    expect(asked).toEqual(["https://x.co/robots.txt", "https://x.co/sitemap.xml"]);
  });

  it("follows an index of indexes", async () => {
    const read = await readSiteUrls("x.co", {
      get: getFrom({
        "https://x.co/robots.txt": "Sitemap: https://x.co/root.xml",
        "https://x.co/root.xml": `<sitemapindex><sitemap><loc>https://x.co/mid.xml</loc></sitemap></sitemapindex>`,
        "https://x.co/mid.xml": `<sitemapindex><sitemap><loc>https://x.co/post-sitemap.xml</loc></sitemap></sitemapindex>`,
        "https://x.co/post-sitemap.xml": `<urlset><url><loc>https://x.co/hello-world</loc></url></urlset>`,
      }),
    });
    expect(read.urls).toEqual([{ url: "https://x.co/hello-world", lastmod: null, fromPostList: true }]);
  });

  // A night takes the page that is on no list for gone (./site-crawl.ts).
  it("says that the list is short when a file that the site names does not come", async () => {
    const list = `<urlset><url><loc>https://x.co/blog/a</loc></url></urlset>`;
    const index = `<sitemapindex>${["list", "lost"].map((name) => `<sitemap><loc>https://x.co/${name}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
    const cases: Array<[Record<string, string>, boolean]> = [
      [{ "robots.txt": "Sitemap: https://x.co/list.xml\nSitemap: https://x.co/lost.xml", "list.xml": list }, true],
      [{ "sitemap.xml": index, "list.xml": list }, true],
      [{ "sitemap.xml": index, "list.xml": list, "lost.xml": "<urlset></urlset>" }, false],
      [{ "sitemap_index.xml": list }, false], // found at the second place we look, and named nowhere
    ];
    for (const [files, truncated] of cases) {
      const get = getFrom(Object.fromEntries(Object.entries(files).map(([name, body]) => [`https://x.co/${name}`, body])));
      expect(await readSiteUrls("x.co", { get })).toMatchObject({ source: "sitemap", urls: [{ url: "https://x.co/blog/a" }], truncated });
    }
  });

  it("stops at the deadline and says so", async () => {
    const read = await readSiteUrls("x.co", { deadline: Date.now() - 1, get: getFrom({}) });
    expect(read.urls).toEqual([]);
    expect(read.truncated).toBe(true);
  });
});

describe("withSiteReads", () => {
  const counting = () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("<urlset></urlset>", { status: 200 });
    }) as typeof fetch;
    return { calls: () => calls, restore: () => { globalThis.fetch = original; } };
  };

  it("fetches a file once for every reader in the scope, even concurrent ones", async () => {
    const f = counting();
    try {
      await withSiteReads(async () => {
        await Promise.all([getSiteFile("https://x.co/sitemap.xml"), getSiteFile("https://x.co/sitemap.xml")]);
        await getSiteFile("https://x.co/sitemap.xml");
        expect(siteReadRequests()).toBe(1);
      });
      expect(f.calls()).toBe(1);
    } finally { f.restore(); }
  });

  it("caches nothing outside a scope", async () => {
    const f = counting();
    try {
      await getSiteFile("https://x.co/sitemap.xml");
      await getSiteFile("https://x.co/sitemap.xml");
      expect(f.calls()).toBe(2);
      expect(siteReadRequests()).toBeNull();
    } finally { f.restore(); }
  });

  it("lets a later reader retry a file that never answered", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) throw new Error("socket hang up");
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    try {
      await withSiteReads(async () => {
        expect((await getSiteFile("https://x.co/robots.txt")).status).toBe(0);
        expect((await getSiteFile("https://x.co/robots.txt")).body).toBe("ok");
      });
    } finally { globalThis.fetch = original; }
  });
});

describe("a site that turns the walk away", () => {
  const original = globalThis.fetch;
  const asked: string[] = [];
  /** `answer` gives a status, a body for a 200, or null to close the connection. */
  const serve = (answer: (path: string, bot: boolean) => number | string | null) => {
    asked.length = 0;
    resetHostCircuit();
    globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
      const path = new URL(url).pathname;
      const bot = init.headers["User-Agent"].startsWith("AltoRankBot/");
      asked.push(`${bot ? "AltoRankBot" : "own"} ${path}`);
      const said = answer(path, bot);
      if (said === null) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
      return typeof said === "string" ? new Response(said) : new Response("no", { status: said });
    }) as typeof fetch;
  };
  afterEach(() => { globalThis.fetch = original; resetHostCircuit(); });
  const files: Record<string, string> = {
    "/robots.txt": "User-agent: *\nSitemap: https://acme.example/sitemap.xml",
    "/sitemap.xml": "<urlset><url><loc>https://acme.example/blog/a</loc></url></urlset>",
  };
  const HAS_FEED = '<link rel="alternate" type="application/rss+xml" href="/feed.xml">';
  const FEED = "<rss><channel><item><link>https://acme.example/blog/a</link></item></channel></rss>";

  it("is walked as AltoRankBot when that is who it lets in", async () => {
    for (const no of [403, null]) {
      serve((path, bot) => (bot ? files[path] ?? 404 : no));
      expect((await readSiteUrls("acme.example")).urls).toHaveLength(1);
      expect(asked).toEqual(["own /robots.txt", "AltoRankBot /robots.txt", "AltoRankBot /sitemap.xml"]);
    }
  });

  // The homepage is asked for anyway where there is no sitemap: it tells a
  // site that turns us away from one that only lacks the file.
  it("is asked for no further file once its homepage is refused too", async () => {
    for (const [no, kind] of [[403, "refused"], [429, "rate"], [null, "dropped"]] as const) {
      serve(() => no);
      expect(await readSiteUrls("acme.example")).toMatchObject({ urls: [], refused: { at: "https://acme.example/", kind } });
      expect(asked).toEqual(["/robots.txt", "/sitemap.xml", "/"].flatMap((path) => [`own ${path}`, `AltoRankBot ${path}`]));
      expect(refusing("https://acme.example/")).toBe(true);
    }
  });

  it("is walked on when it only has no such file, on storage that says 403 for that", async () => {
    serve((path) => (path === "/" ? "<html></html>" : path === "/sitemap.xml" ? files[path] : 403));
    expect((await readSiteUrls("acme.example")).urls).toHaveLength(1);
    serve((path) => (path === "/" ? HAS_FEED : path === "/feed.xml" ? FEED : 403));
    expect(await readSiteUrls("acme.example")).toMatchObject({ source: "feed", urls: [{ url: "https://acme.example/blog/a" }] });
    expect(asked.filter((a) => a.endsWith(" /"))).toHaveLength(1);
    expect(refusing("https://acme.example/")).toBe(false);
  });

  /** A site without any file, whose homepage is what `home` answers. */
  const serveHome = (home: () => Response) => {
    serve(() => 404);
    const own = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: never) => {
      const res = await own(url, init);
      return new URL(url).pathname === "/" ? home() : res;
    }) as typeof fetch;
  };

  // The old name of a company forwards to the new one: they typed the old one,
  // and it is their site that we could not read.
  it("is taken to refuse us when its homepage leads to a host that does", async () => {
    serveHome(() => Object.defineProperty(new Response("", { status: 403 }), "url", { value: "https://acmepumps.example/" }));
    expect(await readSiteUrls("acme.example")).toMatchObject({ urls: [], refused: { at: "https://acme.example/" } });
    expect(refusing("https://acme.example/")).toBe(true);
  });

  it("is told by its own name when that host begins to refuse us after the crawl", async () => {
    let homes = 0;
    serveHome(() => (homes++ ? Object.defineProperty(new Response("", { status: 403 }), "url", { value: "https://acmepumps.example/" }) : new Response("<html></html>")));
    rememberDoubt("acme.example", 3);
    expect(await readSiteUrls("acme.example")).toMatchObject({ urls: [], refused: { at: "https://acme.example/" } });
    expect(refusing("https://acme.example/")).toBe(true);
  });

  it("is not taken to refuse us when its homepage breaks off in the middle", async () => {
    const lost = Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } });
    serveHome(() => new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode("<html>")), c.error(lost)) })));
    expect((await readSiteUrls("acme.example")).refused).toBeUndefined();
    expect(refusing("https://acme.example/")).toBe(false);
  });

  // A shop's index lists a file per hundred products.
  it("is not asked for every file of a sitemap index that it refuses, and its feed is read instead", async () => {
    const index = `<sitemapindex>${Array.from({ length: 12 }, (_, i) => `<sitemap><loc>https://acme.example/map-${i}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
    for (const robots of [files["/robots.txt"], ""]) {
      serve((path) => ({ "/robots.txt": robots, "/sitemap.xml": index, "/": HAS_FEED, "/feed.xml": FEED })[path] ?? 403);
      expect(await readSiteUrls("acme.example")).toMatchObject({ source: "feed", urls: [{ url: "https://acme.example/blog/a" }] });
      expect(asked.filter((a) => a.includes("/map-"))).toHaveLength(6);
    }
  });

  // Its files were read before the crawl met the ban, and are not asked for again.
  it("is asked for its homepage once more when it has no list of pages and the crawl left it in doubt", async () => {
    for (const banned of [true, false]) {
      let ban = false;
      serve((path) => (ban ? 403 : path === "/" ? "<html></html>" : 404));
      await withSiteReads(async () => {
        expect((await readSiteUrls("acme.example")).refused).toBeUndefined();
        expect(asked.filter((a) => a.endsWith(" /"))).toHaveLength(1); // nobody doubts it yet
        ban = banned;
        asked.length = 0;
        rememberDoubt("acme.example", 3);
        expect((await readSiteUrls("acme.example")).refused?.kind).toBe(banned ? "refused" : undefined);
        expect(asked).toEqual(banned ? ["own /", "AltoRankBot /"] : ["own /"]);
      });
    }
    // Not when its blog is the list, and not when the time is up.
    serve((path) => (path === "/" ? `<a href="/blog/">Blog</a>` : path === "/blog/" ? `<a href="/blog/a-post">A post</a>` : 404));
    rememberDoubt("acme.example", 3);
    expect(await readSiteUrls("acme.example")).toMatchObject({ source: "blog_index", urls: [{ url: "https://acme.example/blog/a-post" }] });
    expect(asked.filter((a) => a.endsWith(" /"))).toHaveLength(1);
    const opts = { deadline: Infinity };
    serve((path) => (path === "/blog/" && (opts.deadline = 0), path === "/" ? "<html></html>" : 404));
    rememberDoubt("acme.example", 3);
    await readSiteUrls("acme.example", opts);
    expect(asked.filter((a) => a.endsWith(" /"))).toHaveLength(1);
  });

  it("is asked for all files of an index that refuses some of them here and there", async () => {
    const index = `<sitemapindex>${Array.from({ length: 12 }, (_, i) => `<sitemap><loc>https://acme.example/map-${i}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
    serve((path) => {
      const n = Number(/map-(\d+)/.exec(path)?.[1] ?? NaN);
      if (n % 3 === 2) return `<urlset><url><loc>https://acme.example/blog/${n}</loc></url></urlset>`;
      return { "/robots.txt": files["/robots.txt"], "/sitemap.xml": index, "/": "<html></html>" }[path] ?? 403;
    });
    expect((await readSiteUrls("acme.example")).urls).toHaveLength(4);
  });

  // They lie with the company that made the shop, which turns us away.
  it("is not taken to refuse us for another host that keeps its sitemaps, even where the crawl has left it in doubt", async () => {
    serve((path) => ({ "/robots.txt": "Sitemap: https://files.example/a.xml\nSitemap: https://files.example/b.xml", "/": "<html></html>" })[path] ?? 403);
    rememberDoubt("acme.example", 3);
    expect(await readSiteUrls("acme.example")).toMatchObject({ urls: [], refused: { at: "https://files.example/b.xml" } });
    expect(refusing("https://acme.example/")).toBe(false);
  });

  // A cache went on answering for the homepage during a ban, and the first look
  // said that the site had no sitemap.
  it("needs two refused files to be known by where the crawl has left it in doubt, whatever a cache says for its homepage", async () => {
    const index = (n: number) => `<sitemapindex>${Array.from({ length: n }, (_, i) => `<sitemap><loc>https://acme.example/map-${i}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
    const paths = () => [...new Set(asked.map((a) => a.split(" ")[1]))];
    const cases: Array<[Record<string, string>, string[]]> = [
      [{}, ["/robots.txt", "/sitemap.xml"]],
      [{ ...files, "/sitemap.xml": index(12) }, ["/robots.txt", "/sitemap.xml", "/map-0.xml", "/map-1.xml"]],
      [{ ...files, "/sitemap.xml": index(1) }, ["/robots.txt", "/sitemap.xml", "/map-0.xml", "/", "/blog/"]],
    ];
    for (const [there, want] of cases) {
      for (const doubt of [3, 2]) {
        serve((path) => (path === "/" ? "<html></html>" : there[path] ?? 403));
        rememberDoubt("acme.example", doubt);
        const read = await readSiteUrls("acme.example");
        if (doubt === 3) expect(paths()).toEqual(want);
        expect(read.refused?.kind).toBe(doubt === 3 ? "refused" : undefined);
        expect(refusing("https://acme.example/")).toBe(doubt === 3);
      }
    }
  });

  // A run waited 45 seconds for a ban to clear, and then took the files it had
  // been refused before for the site's answer: "No sitemap we could read".
  it("is asked again for what it refused once its ban has been waited out", async () => {
    let banned = true;
    serve((path) => (banned ? 403 : files[path] ?? 404));
    await withSiteReads(async () => {
      await readSiteUrls("acme.example");
      expect((await getSiteFile("https://acme.example/")).refused).toBeDefined(); // no request
      expect(asked).toHaveLength(6);
      banned = false;
      clearRefusal("https://acme.example/");
      expect((await readSiteUrls("acme.example")).urls).toHaveLength(1);
      expect((await getSiteFile("https://acme.example/")).status).toBe(404);
    });
  });

  it("is asked once in a run for a file it refuses while the rest of it answers", async () => {
    serve((path) => (path === "/robots.txt" ? 403 : files[path] ?? "<html></html>"));
    await withSiteReads(async () => {
      for (let reader = 0; reader < 3; reader++) await readSiteUrls("acme.example");
      expect(asked.filter((a) => a.endsWith("/robots.txt"))).toHaveLength(2);
    });
  });

  it("is not taken to have refused us again when it was not asked", async () => {
    serve(() => 200);
    noteRefusal("https://acme.example/", Date.now() - 59_000, "rate");
    expect((await readSiteUrls("acme.example")).refused).toEqual({ at: "https://acme.example/", kind: "rate" });
    expect(asked).toEqual([]);
    expect(refusing("https://acme.example/", Date.now() + 2_000)).toBe(false);
  });
});

describe("a page already targets a search", () => {
  const covers = (term: string, url: string) => wordsCover(intentWords(term, "en"), intentWords(slugWords(url), "en"));

  it("when every word of the search is in the slug and makes up most of it", () => {
    expect(covers("gym management software", "https://x.co/blog/how-to-choose-gym-management-software/")).toBe(true);
    expect(covers("personal trainer app", "https://x.co/blog/best-personal-trainer-apps-2026")).toBe(true);
  });

  it("not when the search is broader than the page or shares a word", () => {
    expect(covers("gym software", "https://x.co/blog/how-to-choose-gym-management-software/")).toBe(false);
    expect(covers("crm software", "https://x.co/blog/gym-management-software")).toBe(false);
  });

  it("never on one word", () => {
    expect(covers("software", "https://x.co/software")).toBe(false);
  });
});
