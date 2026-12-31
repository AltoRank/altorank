import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  answeredLately, askSite, clearRefusal, doubtAbout, FALLBACK_UA, lastWordOf, noteRefusal, refusalKind, refusalLine, refusalOf, refusing, rememberWord,
  resetHostCircuit, turnsAway,
} from "../host-circuit";
import { crawlSite, usablePages } from "../crawler";
import { fetchResource, recordingFetcher, runAgentReadiness } from "../agent-readiness";
import { buildReadinessReport } from "../readiness-report";

/**
 * packhub.io, measured 2026-09-10: ~20 requests in 40s trips a 403 that lasts
 * 15-40s, on a sliding window. Every request made while refused - a retry
 * with another agent, the next readiness resource, the pages phase - keeps it
 * over the line. After one refusal, the run goes quiet on that host.
 */
const HTML = `<html><head><title>P</title></head><body><h1>P</h1><p>${"words ".repeat(120)}</p><a href="https://packhub.io/a">a</a><a href="https://packhub.io/b">b</a></body></html>`;
const realFetch = globalThis.fetch;
/** What undici throws when the other side closes the connection under the request. */
const dropped = Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
beforeEach(() => resetHostCircuit());
afterEach(() => { globalThis.fetch = realFetch; resetHostCircuit(); });

describe("host circuit", () => {
  it("remembers a refusal, and forgets it when told", () => {
    expect(refusing("https://packhub.io/")).toBe(false);
    noteRefusal("https://packhub.io/x");
    expect(refusing("https://packhub.io/y")).toBe(true);
    expect(refusing("https://other.io/")).toBe(false);
    clearRefusal("https://packhub.io/");
    expect(refusing("https://packhub.io/")).toBe(false);
  });
  // The sitemap lists www, the workspace says the bare domain: one server.
  it("holds for www and the bare domain alike, and not for another host of the site", () => {
    noteRefusal("https://www.acme.example/x");
    expect(refusing("https://acme.example/")).toBe(true);
    expect(refusing("https://shop.acme.example/")).toBe(false);
  });
  it("expires on its own", () => {
    noteRefusal("https://packhub.io/", 1_000);
    expect(refusing("https://packhub.io/", 30_000)).toBe(true);
    expect(refusing("https://packhub.io/", 61_001)).toBe(false);
  });
});

// The page step comes a moment after the crawl. A page that has answered there
// is the best evidence there is when others turn us away.
describe("what an address said last", () => {
  const refusal = { at: "https://acme.example/c", kind: "refused" } as const;

  it("is kept for a minute, under every spelling of the address", () => {
    rememberWord("https://www.acme.example/a/", null, 0);
    expect(lastWordOf("https://acme.example/a#prices", 59_999)).toBeNull();
    expect(lastWordOf("https://acme.example/a?page=2", 1)).toBeUndefined();
    expect(lastWordOf("https://acme.example/a", 60_000)).toBeUndefined();
    expect(answeredLately(60_000)).toEqual([]);
  });

  it("is the latest, and those that answered are listed from the oldest", () => {
    for (const [i, page] of ["a", "b", "c", "a"].entries()) rememberWord(`https://acme.example/${page}`, page === "c" ? refusal : null, i);
    expect(answeredLately(10)).toEqual(["https://acme.example/b", "https://acme.example/a"]);
    expect(lastWordOf("https://acme.example/c", 10)).toEqual(refusal);
  });

  it("is forgotten with the refusal, once the ban has been waited out", () => {
    rememberWord("https://www.acme.example/a", null);
    rememberWord("https://shop.acme.example/a", null);
    clearRefusal("https://acme.example/");
    expect(answeredLately()).toEqual(["https://shop.acme.example/a"]);
  });
});

describe("the crawl behind a refusing host", () => {
  it("knocks twice on the first refusal, then not at all", async () => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return new Response("no", { status: 403, headers: { "content-type": "text/html" } }); }) as typeof fetch;
    const pages = await crawlSite("https://packhub.io", 5, 1, 0);
    expect(usablePages(pages)).toHaveLength(0);
    expect(n).toBe(2); // crawler agent, then the reader's agent - and silence
    expect(refusing("https://packhub.io/")).toBe(true);
  });

  // Its last links may be the only closed pages of the site: whoever reads it
  // next has others, and needs two of them to know.
  it("reads a page, is refused on the next four, stops and leaves the site in doubt", async () => {
    const links = Array.from({ length: 12 }, (_, i) => `<a href="https://acme.example/${i}">${i}</a>`).join("");
    // In a first look the page is the homepage, which the site check has read already.
    for (const [answer, seedHtml] of [[() => new Response("no", { status: 403 }), null], [() => Promise.reject(dropped), null], [() => new Response("no", { status: 403 }), HTML + links]] as const) {
      resetHostCircuit();
      let n = seedHtml ? 1 : 0;
      globalThis.fetch = (async () => { n += 1; return n === 1 ? new Response(HTML + links, { headers: { "content-type": "text/html" } }) : answer(); }) as typeof fetch;
      const pages = await crawlSite("https://acme.example", 20, 1, 0, { seedHtml });
      expect(usablePages(pages)).toHaveLength(1);
      expect(pages).toHaveLength(5);
      expect(n).toBe(10); // the page, four refused ones, three of them under both names, and the page once more
      expect(refusing("https://acme.example/")).toBe(false);
      expect(doubtAbout("acme.example")).toBe(3);
    }
  });

  // Sign in, wishlist and cart come first, orders and the search last: the page furthest from the closed ones is closed too.
  it("reads a shop whose closed pages stand at both ends of its menu", async () => {
    const open = Array.from({ length: 8 }, (_, i) => `/coffee-${i}`);
    const menu = ["/customer/login", "/checkout/cart", "/wishlist", ...open, "/sales/guest", "/catalogsearch/advanced"];
    const page = HTML + menu.map((path) => `<a href="https://acme.example${path}">x</a>`).join("");
    const asked: Array<{ pathname: string; at: number }> = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push({ pathname, at: Date.now() });
      return pathname === "/" || open.includes(pathname) ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("no", { status: 403 });
    }) as typeof fetch;
    expect(usablePages(await crawlSite("https://acme.example", 20, 1, 20))).toHaveLength(1 + open.length);
    // The page that settled it is asked for with the pause that every other gets.
    expect(asked.filter(({ pathname }) => pathname === "/")).toHaveLength(2);
    const pauses = asked.flatMap(({ pathname, at }, i) => (i && pathname !== asked[i - 1].pathname ? [at - asked[i - 1].at] : []));
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(15);
  });
});

describe("the readiness check behind a refusing host", () => {
  // Amazon's captcha turns us away by its header, not by its status.
  it.each([[403, {}], [405, { "x-amzn-waf-action": "captcha" }]])("answers from the circuit instead of the network: %i", async (status, headers) => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return new Response("no", { status, headers: headers as Record<string, string> }); }) as typeof fetch;
    const a = await fetchResource("https://packhub.io/", 1000);
    const b = await fetchResource("https://packhub.io/robots.txt", 1000);
    const c = await fetchResource("https://packhub.io/sitemap.xml", 1000);
    expect([a.status, b.status, c.status]).toEqual([status, 403, 403]);
    expect(n).toBe(2); // one resource, two agents; the other two never left
    await fetchResource("https://b\u00fccher.example/", 1000);
    await fetchResource("https://acme.example:443/", 1000);
    expect(n).toBe(6); // a homepage however it is written, and not a third time
    expect([a.notRequested, b.notRequested, c.notRequested]).toEqual([undefined, true, true]);
  });
});

describe("the readiness report after a refused robots.txt", () => {
  it("does not claim an answer for the files it never asked for", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(new URL(url).pathname);
      return asked.length === 1 ? new Response(HTML) : new Response("no", { status: 403 });
    }) as typeof fetch;
    const { findings } = await runAgentReadiness("acme.example");
    expect(asked).toEqual(["/", "/robots.txt", "/robots.txt", "/"]);
    const said = Object.fromEntries(findings.filter((f) => f.inconclusive).map((f) => [f.check, f.detail]));
    expect(said).toMatchObject({
      robots_reachable: "server returned 403 for /robots.txt, not conclusive",
      sitemap: "/sitemap.xml was not requested after the server refused us, not conclusive",
      machine_readable: "/llms.txt was not requested after the server refused us, not conclusive",
    });
  });
});

/**
 * Storage such as S3 answers 403, not 404, for a file that does not exist. A
 * missing llms.txt closed the whole host for a minute: the first look read one
 * page of four, and a second check blamed the homepage.
 */
describe("a site that refuses only one file", () => {
  const PAGE = (links = "") => `<html><head><title>Acme</title></head><body><h1>Acme</h1><p>${"words ".repeat(120)}</p>${links}</body></html>`;
  const HOME = PAGE(["/services", "/about", "/contact"].map((p) => `<a href="https://acme.example${p}">${p}</a>`).join(""));

  /** `refuse` answers for the paths it knows; every other page is there. */
  function site(refuse: Record<string, () => Response>) {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push(pathname);
      return refuse[pathname]?.() ?? new Response(pathname === "/" ? HOME : PAGE(), { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    return asked;
  }
  const no = (status: number, headers: Record<string, string> = {}) => () => new Response("no", { status, headers });

  it("is crawled all the same", async () => {
    for (const answer of [no(403), no(403, { "cf-mitigated": "challenge" }), no(202), no(405, { "x-amzn-waf-action": "captcha" })]) {
      for (const file of ["/llms.txt", "/sitemap.xml", "/robots.txt"]) {
        resetHostCircuit();
        site({ [file]: answer });
        const fetcher = recordingFetcher();
        await runAgentReadiness("acme.example", fetcher);
        expect(refusing("https://acme.example/"), file).toBe(false);
        const pages = await crawlSite("https://acme.example", 10, 2, 0, { seedHtml: fetcher.resources.get("https://acme.example/")!.body });
        expect(usablePages(pages), file).toHaveLength(4);
      }
    }
  });

  it("is left alone when the answer is a rate limit", async () => {
    for (const [first, second] of [[no(429), no(429)], [no(429), no(403)], [no(403), no(429)]]) {
      resetHostCircuit();
      let n = 0;
      const asked = site({ "/llms.txt": () => (n++ ? second : first)() });
      await runAgentReadiness("acme.example");
      expect(refusalKind("https://acme.example/")).toBe("rate");
      expect(asked.filter((path) => path === "/")).toHaveLength(1);
    }
  });

  it.each([["refused", no(403)], ["challenge", no(405, { "x-amzn-waf-action": "captcha" })]] as const)("is left alone when the homepage is refused too: %s", async (kind, home) => {
    let banned = false; // a ban that starts at llms.txt
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push(pathname);
      if ((banned ||= pathname === "/llms.txt")) return (pathname === "/" ? home : no(403))();
      return new Response(HOME, { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    await runAgentReadiness("acme.example");
    expect(refusalKind("https://acme.example/")).toBe(kind);
    expect(asked.slice(-3)).toEqual(["/llms.txt", "/llms.txt", "/"]);
  });

  // The first look of a site with one old link on S3-like storage read the
  // pages before that link, and then nothing for a minute.
  it("is crawled past a dead link, which is recorded without the error page's words", async () => {
    const asked = site({ "/about": () => new Response("<title>403 Forbidden</title>", { status: 403, headers: { "content-type": "text/html" } }) });
    const pages = await crawlSite("https://acme.example", 10, 2, 0);
    expect(usablePages(pages)).toHaveLength(3);
    expect(pages.find((p) => p.url.endsWith("/about"))).toMatchObject({ status: 403, title: "" });
    expect(pages.some((p) => p.error)).toBe(false);
    expect(refusing("https://acme.example/")).toBe(false);
    expect(asked).toEqual(["/", "/services", "/about", "/about", "/contact"]);
  });

  // A booking link behind a bot check was all it took: no page read, and "your
  // site sits behind a bot check".
  it.each([["a bot check", 403, { "cf-mitigated": "challenge" }], ["a rate limit", 429, {}]] as const)("is crawled past %s on one page in its menu", async (_, status, headers) => {
    site({ "/services": no(status, headers) });
    const pages = await crawlSite("https://acme.example", 10, 2, 0);
    expect(pages.map((p) => p.status)).toEqual([200, status, 200, 200]);
    expect(refusing("https://acme.example/")).toBe(false);
  });

  it("is crawled past a folder that is closed to us, which costs five pages however many it has", async () => {
    const menu = [...Array.from({ length: 9 }, (_, i) => `/members/${i}`), "/services", "/about", "/contact"];
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push(pathname);
      const links = menu.map((p) => `<a href="https://acme.example${p}">${p}</a>`).join("");
      return pathname.startsWith("/members/") ? no(403)() : new Response(PAGE(links), { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const pages = await crawlSite("https://acme.example", 40, 2, 0);
    expect(usablePages(pages)).toHaveLength(4);
    expect(pages).toHaveLength(9);
    expect(pages.some((p) => p.error)).toBe(false);
    expect(asked).toHaveLength(12);
    expect(refusing("https://acme.example/")).toBe(false);
  });

  // The booking page of another service turned us away, and the customer's own
  // site was told that it sits behind a bot check.
  it("is not taken to refuse us when a link of its menu leads to a host that does", async () => {
    globalThis.fetch = (async (url: string) => {
      const res = /services|about|contact/.test(url) ? no(403, { "cf-mitigated": "challenge" })() : new Response(HOME, { headers: { "content-type": "text/html" } });
      return Object.defineProperty(res, "url", { value: res.status === 403 ? "https://booking.example/" : url });
    }) as typeof fetch;
    expect(usablePages(await crawlSite("https://acme.example", 10, 2, 0))).toHaveLength(1);
    expect(refusing("https://acme.example/")).toBe(false);
  });

  // acme.example is the old name and acmepumps.example the new one: the run
  // screen told the owner about "acmepumps", and offered no way to connect.
  it("is taken to refuse us when its own homepage leads to a host that does", async () => {
    let n = 0;
    globalThis.fetch = (async () => {
      n += 1;
      return Object.defineProperty(no(403, { "cf-mitigated": "challenge" })(), "url", { value: "https://acmepumps.example/" });
    }) as typeof fetch;
    expect(usablePages(await crawlSite("https://acme.example", 10, 2, 0))).toHaveLength(0);
    expect(refusalKind("https://acme.example/")).toBe("challenge");
    await fetchResource("https://acme.example/robots.txt", 1000);
    expect(n).toBe(2); // the homepage under both names, and nothing after it
  });

  // A firewall that refuses our own agents and lets AltoRankBot through: its
  // answer about a missing file was taken for a second refusal.
  it.each([404, 410])("is believed when it tells AltoRankBot that the file is gone (%i)", async (gone) => {
    const agents: string[] = [];
    globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
      const { pathname } = new URL(url);
      agents.push(init.headers["User-Agent"]);
      if (init.headers["User-Agent"] !== FALLBACK_UA) return no(403)();
      return pathname === "/" ? new Response(HOME, { headers: { "content-type": "text/html" } }) : no(gone)();
    }) as typeof fetch;
    expect(await fetchResource("https://acme.example/llms.txt", 1000)).toMatchObject({ status: gone });
    expect(agents).toHaveLength(2);
    resetHostCircuit();
    const pages = await crawlSite("https://acme.example/old", 1, 0, 0);
    expect(pages.map((p) => p.status)).toEqual([gone]);
    expect(agents).toHaveLength(4);
    expect(refusing("https://acme.example/")).toBe(false);
  });

  // A firewall answered 403 and then nothing: the check said that the file
  // "did not answer", and that the next was not requested "after the server
  // refused us".
  it("stays refused when the requests after it get no answer", async () => {
    for (const answered of [1, 2, 3]) {
      resetHostCircuit();
      const signals: AbortSignal[] = [];
      globalThis.fetch = (async (_: string, { signal }: { signal: AbortSignal }) => {
        const asked = signals.push(signal);
        signal.throwIfAborted();
        const cut = (fail: (why: unknown) => void) => signal.addEventListener("abort", () => fail(signal.reason));
        if (asked > answered) return new Promise<Response>((_, fail) => cut(fail));
        // Like a real connection: what nobody has read is gone when time is up.
        const body = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode("no")), c.close(), cut((why) => c.error(why))) });
        return new Response(body, { status: asked === 3 ? 200 : 403 });
      }) as typeof fetch;
      expect(await fetchResource("https://acme.example/robots.txt", 50)).toMatchObject({ status: 403, body: "no" });
      expect(refusing("https://acme.example/")).toBe(answered < 3);
      expect(signals.map((s) => s.aborted)).toEqual([true, true, true]); // no answer keeps its connection
    }
  });

  it("can be checked again at once", async () => {
    const asked = site({ "/llms.txt": no(403) });
    const first = await runAgentReadiness("acme.example");
    expect((await buildReadinessReport("acme.example")).result).toEqual(first);
    expect(asked.filter((path) => path === "/")).toHaveLength(4); // each check asks it, and again after the refusal
  });
});

describe("a second check while the host is refusing us", () => {
  it("says that the homepage was not requested, not that it was refused", async () => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return new Response("no", { status: 403 }); }) as typeof fetch;
    expect((await runAgentReadiness("acme.example")).error).toBe("homepage returned 403");
    expect((await runAgentReadiness("acme.example")).error).toBe("the server had just refused us, so the homepage was not requested again");
    expect(n).toBe(2);
  });
});

describe("how a host refused us", () => {
  const res = (status: number, headers: Record<string, string> = {}) => new Response("", { status, headers });

  it("tells a bot check from a rate limit from a plain 403", () => {
    expect(refusalOf(res(403, { "cf-mitigated": "challenge" }))).toBe("challenge");
    expect(refusalOf(res(429))).toBe("rate");
    expect(refusalOf(res(403))).toBe("refused");
  });

  // Amazon's firewall and SiteGround answer 202 with a page that waits for a
  // browser. It was read as the page: "280 technical issues on 40 pages".
  it.each([
    [202, {}], [202, { "x-amzn-waf-action": "challenge" }], [405, { "x-amzn-waf-action": "captcha" }],
    [202, { "sg-captcha": "challenge" }], [405, { "sg-captcha": "challenge" }], [403, { "cf-mitigated": "challenge" }],
  ])("knows a waiting page for a bot check: %i %o", async (status, headers) => {
    expect(turnsAway(res(status, headers))).toBe(true);
    expect(refusalOf(res(403), res(status, headers))).toBe("challenge");
    const asked = await askSite("https://acme.example/a", "own", async (_, agent) => (agent === "own" ? res(403) : res(status, headers)));
    expect(asked.refused).toEqual({ at: "https://acme.example/a", kind: "challenge" });
  });

  it("takes no other answer for a refusal", () => {
    for (const status of [200, 301, 401, 404, 405, 410, 500, 503]) expect(turnsAway(res(status)), String(status)).toBe(false);
    expect(turnsAway(res(200, { "x-amzn-waf-action": "allow" }))).toBe(false);
    expect(turnsAway(res(500, { "retry-after": "60" }))).toBe(false);
  });

  // Wordfence blocks with a 503 and says for how long. Varnish says five seconds
  // when a page has failed behind it: that is the page's own error, like one
  // without a time.
  it.each([["60", true], ["6", true], ["5", false], [undefined, false], ["Wed, 30 Dec 2026 12:00:00 GMT", false]])("takes a 503 for one when it says to come back later: in %s", async (seconds, away) => {
    const answer = () => res(503, seconds ? { "retry-after": seconds } : {});
    expect(turnsAway(answer())).toBe(away);
    const agents: string[] = [];
    const { refused } = await askSite("https://acme.example/a", "own", async (_, agent) => (agents.push(agent), answer()));
    expect(refused).toEqual(away ? { at: "https://acme.example/a", kind: "refused" } : null);
    expect(agents).toEqual(away ? ["own", FALLBACK_UA] : ["own"]);
  });

  it("does not crawl a waiting page", async () => {
    const page = `<html><head><title>Acme</title></head><body><h1>Acme</h1><a href="/a">a</a><a href="/b">b</a></body></html>`;
    globalThis.fetch = (async (url: string) => new Response(page, {
      status: url.endsWith("/a") ? 202 : 200, headers: { "content-type": "text/html" },
    })) as typeof fetch;
    const pages = await crawlSite("https://acme.example", 5, 1, 0);
    expect(pages.map(({ status, title }) => [status, title])).toEqual([[200, "Acme"], [202, ""], [200, "Acme"]]);
    expect(usablePages(pages)).toHaveLength(2);
  });

  it("remembers it while the host is refusing, and forgets it after", () => {
    noteRefusal("https://wall.example/", 1_000, "challenge");
    expect(refusalKind("https://wall.example/x", 2_000)).toBe("challenge");
    expect(refusalKind("https://wall.example/x", 62_000)).toBeNull();
    expect(refusalKind("https://open.example/")).toBeNull();
  });

  it("does not let a later plain 403 demote a challenge", () => {
    noteRefusal("https://wall.example/", 1_000, "challenge");
    noteRefusal("https://wall.example/", 2_000, "refused");
    expect(refusalKind("https://wall.example/", 3_000)).toBe("challenge");
    clearRefusal("https://wall.example/");
    expect(refusalKind("https://wall.example/", 3_000)).toBeNull();
  });

  it("keeps the kind that says most about the host", () => {
    for (const kind of ["dropped", "refused", "rate", "refused"] as const) noteRefusal("https://wall.example/", 1_000, kind);
    expect(refusalKind("https://wall.example/", 2_000)).toBe("rate");
  });

  it("records a challenge from the crawl", async () => {
    globalThis.fetch = (async () => res(403, { "cf-mitigated": "challenge" })) as typeof fetch;
    await crawlSite("https://wall.example/", 3, 1, 0);
    expect(refusalKind("https://wall.example/")).toBe("challenge");
  });

  it("only tells a challenged site to wait when it is a rate limit, and nobody to wait for a night", () => {
    expect(refusalLine("challenge")).toMatch(/bot check.*\. Allow AltoRankBot .* and the next look tries again\.$/);
    expect(refusalLine("rate")).toMatch(/rate-limiting/);
    expect(refusalLine("dropped")).toMatch(/closed the connection/);
    expect(refusalLine(null)).toBe(refusalLine("refused"));
    // An account without a plan has no nightly pass, and a 406 is not a 403.
    // A site may have more pages than the next look reads.
    for (const kind of ["challenge", "rate", "refused", "dropped"] as const) expect(refusalLine(kind)).not.toMatch(/night|HTTP|reads/);
  });
});

describe("the agent that asks", () => {
  it("is the one the host answers, until it does not", async () => {
    let admits = "";
    const asked: string[] = [];
    const page = () => askSite("https://acme.example/a", "own", async (_, agent) => {
      asked.push(agent);
      return new Response("", { status: agent === admits ? 200 : 403 });
    }).then(({ res, refused }) => expect([res.status, refused]).toEqual([200, null]));
    admits = FALLBACK_UA;
    await page(); await page();
    admits = "own";
    await page(); await page();
    expect(asked).toEqual(["own", FALLBACK_UA, FALLBACK_UA, FALLBACK_UA, "own", "own"]);
  });

  it("does not try again when another reader has learned meanwhile that the host refuses us", async () => {
    for (const answer of [async () => new Response("", { status: 403 }), () => Promise.reject(dropped)]) {
      resetHostCircuit();
      const asked: string[] = [];
      await askSite("https://acme.example/a", "own", (_, agent) => {
        asked.push(agent);
        noteRefusal("https://acme.example/");
        return answer();
      }).catch((err) => expect(err).toBe(dropped));
      expect(asked).toEqual(["own"]);
    }
  });

  /** How often each address is asked for by a site that turns everybody away. */
  const requests = async (...addresses: string[]) => {
    const asked: string[] = [];
    for (const url of addresses) {
      await askSite(url, "own", async (at) => (asked.push(at), new Response("a login page", { status: 403 }))).then(async ({ res, refused }) => {
        expect(refused).toEqual({ at: url, kind: "refused" });
        expect(await res.text()).toBe(""); // an error page's words are not the site's
      });
    }
    return addresses.map((url) => asked.filter((at) => at === url).length);
  };

  // In a ban every request counts, and by then it is not the name.
  it("leaves the second name out once it was no help at three addresses, but not for the homepage", async () => {
    const [a, b, c, d, home] = ["/a", "/b", "/c", "/d", "/"].map((p) => `https://acme.example${p}`);
    expect(await requests(a, b, c, d, home, "https://www.acme.example/e", "https://other.example/")).toEqual([2, 2, 2, 1, 2, 1, 2]);
    clearRefusal(home); // the ban has been waited out
    expect(await requests(d)).toEqual([2]);
  });

  it("tries the second name again after a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await requests("https://acme.example/a", "https://acme.example/b", "https://acme.example/c");
      vi.setSystemTime(Date.now() + 61_000);
      expect(await requests("https://acme.example/d")).toEqual([2]);
    } finally { vi.useRealTimers(); }
  });

  it("is never AltoRankBot where robots.txt keeps AltoRankBot out, even if the host prefers it", async () => {
    const asked: string[] = [];
    const ask = async (_: string, agent: string) => (asked.push(agent), new Response("", { status: agent === FALLBACK_UA ? 200 : 403 }));
    await askSite("https://acme.example/a", "own", ask);
    expect((await askSite("https://acme.example/members", "own", ask, { asBot: false })).refused).not.toBeNull();
    expect(asked).toEqual(["own", FALLBACK_UA, "own"]);
  });

  it("tells what says most of its two answers, and passes on an error page as one", async () => {
    const both = (own: () => Response | Promise<never>, bot: Response) => askSite("https://acme.example/a", "own", async (_, agent) => (agent === "own" ? own() : bot));
    const check = new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } });
    expect((await both(() => new Response("", { status: 403 }), check)).refused?.kind).toBe("challenge");
    const { res, refused } = await both(() => Promise.reject(dropped), new Response("", { status: 500 }));
    expect([res.status, refused]).toEqual([500, null]);
  });

  it("tries the second name again as soon as it has helped", async () => {
    await requests("https://acme.example/a", "https://acme.example/b");
    await askSite("https://acme.example/c", "own", async (_, agent) => new Response("", { status: agent === FALLBACK_UA ? 200 : 403 }));
    expect(await requests("https://acme.example/d", "https://acme.example/e")).toEqual([2, 2]);
  });

  it("says who turned us away: the address a redirect led to", async () => {
    const elsewhere = Object.defineProperty(new Response("", { status: 429 }), "url", { value: "https://booking.example/slots" });
    const { refused } = await askSite("https://acme.example/book", "own", async () => elsewhere);
    expect(refused).toEqual({ at: "https://booking.example/slots", kind: "rate" });
  });
});
