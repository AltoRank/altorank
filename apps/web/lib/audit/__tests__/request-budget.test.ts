import { describe, it, expect, afterEach } from "vitest";
import { crawlSite, usablePages } from "../crawler";
import { recordingFetcher } from "../agent-readiness";
import { recordedBodies } from "../domain-analysis";
import { resetHostCircuit } from "../host-circuit";
import { discoverUrls } from "@/lib/seo/site-crawl";

/**
 * packhub.io rate-bans an address after ten requests in about forty seconds
 * and answers 403 (measured 2026-09-10 from a residential address: ten 200s,
 * then 403s, 200 again after the window). The onboarding minute fetched "/"
 * three times and robots.txt and the sitemap twice, and the crawl arrived
 * after the tenth request. Fewer requests, and stop when the door closes.
 */

const HTML = (title: string, links = "") =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${"words ".repeat(120)}</p>${links}</body></html>`;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetHostCircuit(); });

/** A host that answers N requests, then 403s. */
function hostWithBudget(n: number) {
  let count = 0;
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input); urls.push(url); count += 1;
    if (count > n) return new Response("banned", { status: 403, headers: { "content-type": "text/html" } });
    const links = [..."abcdefghijkl"].map((p) => `/${p}`).map((p) => `<a href="https://packhub.io${p}">${p}</a>`).join("");
    return new Response(HTML(url, links), { status: 200, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  return { urls, requests: () => count };
}

describe("crawlSite against a host that counts requests", () => {
  it("stops once it is the host that refuses, instead of spending the rest of the budget", async () => {
    const host = hostWithBudget(3);
    const pages = await crawlSite("https://packhub.io", 40, 2, 0);
    expect(usablePages(pages)).toHaveLength(3);
    // 3 answered, then four pages were refused, the first three of them under
    // both names, and so was one of those that had answered. There it stopped,
    // and nine pages were not asked for.
    expect(host.requests()).toBe(3 + 7 + 2);
    expect(pages.map((p) => p.status)).toEqual([200, 200, 200, 403, 403, 403, 403]);
  });

  it("follows links as far as it was told to, and no further", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(new URL(url).pathname);
      return new Response(HTML(url, `<a href="${url}a">next</a>`), { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    await crawlSite("https://packhub.io/", 10, 2, 0);
    expect(asked).toEqual(["/", "/a", "/aa"]);
  });

  it("does not fetch the homepage when the caller already holds it", async () => {
    const host = hostWithBudget(100);
    const pages = await crawlSite("https://packhub.io", 1, 0, 0, { seedHtml: HTML("Seeded") });
    expect(usablePages(pages)).toHaveLength(1);
    expect(pages[0].title).toBe("Seeded");
    expect(host.requests()).toBe(0);
  });
});

describe("recordingFetcher", () => {
  it("fetches each URL once and remembers the answer", async () => {
    const host = hostWithBudget(100);
    const f = recordingFetcher(5_000);
    await f("https://packhub.io/"); await f("https://packhub.io/"); await f("https://packhub.io/robots.txt");
    expect(host.requests()).toBe(2);
    expect(f.resources.get("https://packhub.io/")?.status).toBe(200);
  });
});

describe("the files that the site check hands on", () => {
  // A bot check's waiting page would stand for the homepage all through the run, also when the check is over.
  it("are those that came back, and no waiting page", () => {
    const answers = { "/": 202, "/robots.txt": 200, "/sitemap.xml": 404, "/llms.txt": 403 };
    const held = recordedBodies(new Map(Object.entries(answers).map(([path, status]) => [path, { status, headers: {}, body: "text" }])));
    expect([...held.keys()]).toEqual(["/robots.txt"]);
  });
});

describe("discoverUrls with bodies the caller already holds", () => {
  it("does not fetch robots.txt or the sitemap again", async () => {
    const host = hostWithBudget(100);
    const bodies = new Map([
      ["https://packhub.io/robots.txt", "User-agent: *\nSitemap: https://packhub.io/sitemap.xml\n"],
      ["https://packhub.io/sitemap.xml", `<urlset><url><loc>https://packhub.io/</loc></url><url><loc>https://packhub.io/product</loc></url></urlset>`],
    ]);
    const urls = await discoverUrls("packhub.io", { timeoutMs: 1000, maxUrls: 50, bodies });
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(host.requests()).toBe(0);
  });
});
