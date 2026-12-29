import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { askSite, FALLBACK_UA, noteRefusal, refusing, clearRefusal, resetHostCircuit, refusalKind, refusalLine, refusalOf } from "../host-circuit";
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

describe("the crawl behind a refusing host", () => {
  it("knocks twice on the first refusal, then not at all", async () => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return new Response("no", { status: 403, headers: { "content-type": "text/html" } }); }) as typeof fetch;
    const pages = await crawlSite("https://packhub.io", 5, 1, 0);
    expect(usablePages(pages)).toHaveLength(0);
    expect(n).toBe(2); // crawler agent, then the reader's agent - and silence
    expect(refusing("https://packhub.io/")).toBe(true);
  });

  it("reads a page, is refused on the next and on the homepage, and stops", async () => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return n === 1 ? new Response(HTML, { status: 200, headers: { "content-type": "text/html" } }) : new Response("no", { status: 403, headers: { "content-type": "text/html" } }); }) as typeof fetch;
    const pages = await crawlSite("https://packhub.io", 10, 1, 0);
    expect(usablePages(pages)).toHaveLength(1);
    expect(n).toBe(4); // page 1 (200), page 2 (403), page 2 fallback (403), the homepage (403) - then stop
  });
});

describe("the readiness check behind a refusing host", () => {
  it("answers from the circuit instead of the network", async () => {
    let n = 0;
    globalThis.fetch = (async () => { n += 1; return new Response("no", { status: 403 }); }) as typeof fetch;
    const a = await fetchResource("https://packhub.io/", 1000);
    const b = await fetchResource("https://packhub.io/robots.txt", 1000);
    const c = await fetchResource("https://packhub.io/sitemap.xml", 1000);
    expect([a.status, b.status, c.status]).toEqual([403, 403, 403]);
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
    for (const file of ["/llms.txt", "/sitemap.xml", "/robots.txt"]) {
      site({ [file]: no(403) });
      const fetcher = recordingFetcher();
      await runAgentReadiness("acme.example", fetcher);
      expect(refusing("https://acme.example/"), file).toBe(false);
      const pages = await crawlSite("https://acme.example", 10, 2, 0, { seedHtml: fetcher.resources.get("https://acme.example/")!.body });
      expect(usablePages(pages), file).toHaveLength(4);
    }
  });

  it("is left alone when the answer is a rate limit or a bot check", async () => {
    const challenge = no(403, { "cf-mitigated": "challenge" });
    for (const [kind, first, second] of [["rate", no(429), no(429)], ["rate", no(429), no(403)], ["challenge", challenge, no(403)], ["challenge", no(429), challenge]] as const) {
      resetHostCircuit();
      let n = 0;
      const asked = site({ "/llms.txt": () => (n++ ? second : first)() });
      await runAgentReadiness("acme.example");
      expect(refusalKind("https://acme.example/")).toBe(kind);
      expect(asked.filter((path) => path === "/")).toHaveLength(1);
    }
  });

  it("is left alone when the homepage is refused too", async () => {
    let banned = false; // a ban that starts at llms.txt
    // A copy of the homepage in a cache answers whoever asks, banned or not.
    for (const cached of [false, true]) {
      resetHostCircuit();
      banned = false;
      const asked: string[] = [];
      globalThis.fetch = (async (url: string) => {
        const { pathname, search } = new URL(url);
        asked.push(pathname);
        banned ||= pathname === "/llms.txt";
        if (banned && !(cached && pathname === "/" && !search)) return no(403)();
        return new Response(HOME, { headers: { "content-type": "text/html" } });
      }) as typeof fetch;
      await runAgentReadiness("acme.example");
      expect(refusalKind("https://acme.example/")).toBe("refused");
      expect(asked.slice(-3)).toEqual(["/llms.txt", "/llms.txt", "/"]);
    }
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
    expect(asked).toEqual(["/", "/services", "/about", "/about", "/", "/contact"]);
  });

  it("is not crawled through a part that is closed to us, page after page", async () => {
    const closed = Array.from({ length: 9 }, (_, i) => `/members/${i}`);
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const { pathname } = new URL(url);
      asked.push(pathname);
      const links = closed.map((p) => `<a href="https://acme.example${p}">${p}</a>`).join("");
      return pathname === "/" ? new Response(PAGE(links), { headers: { "content-type": "text/html" } }) : no(403)();
    }) as typeof fetch;
    const pages = await crawlSite("https://acme.example", 40, 2, 0);
    expect(pages.map((p) => p.status)).toEqual([200, 403, 403, 403]);
    expect(asked).toHaveLength(10); // the homepage, then three pages at three requests each
    expect(refusing("https://acme.example/")).toBe(false);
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
    expect(agents).toHaveLength(4); // and the homepage is not asked either time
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

  it("only tells a challenged site to wait for the night when it is a rate limit", () => {
    expect(refusalLine("challenge")).toMatch(/bot check/);
    expect(refusalLine("challenge")).not.toMatch(/nightly/);
    expect(refusalLine("rate")).toMatch(/rate-limiting/);
    expect(refusalLine("refused")).toMatch(/HTTP 403/);
    expect(refusalLine(null)).toMatch(/HTTP 403/);
    expect(refusalLine("dropped")).toMatch(/closed the connection/);
    expect(refusalLine("dropped")).not.toMatch(/HTTP/);
  });
});

describe("the agent that asks", () => {
  it("is the one the host answers, until it does not", async () => {
    let admits = "";
    const asked: string[] = [];
    const page = () => askSite("https://acme.example/a", "own", async (_, agent) => {
      asked.push(agent);
      return new Response("", { status: agent === admits ? 200 : 403 });
    });
    admits = FALLBACK_UA;
    await page(); await page();
    admits = "own";
    await page(); await page();
    expect(asked).toEqual(["own", FALLBACK_UA, FALLBACK_UA, FALLBACK_UA, "own", "own"]);
  });

  it("does not try again when another reader has learned meanwhile that the host refuses us", async () => {
    const dropped = Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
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
});
