import { describe, it, expect, vi, beforeEach } from "vitest";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/seo/client", () => ({
  post,
  hasDataForSEOCredentials: () => true,
  DataForSEOError: class DataForSEOError extends Error {},
}));
vi.mock("@/lib/billing/default-spend", () => ({ recordSpendByDefault: vi.fn(), spendClient: () => null }));

import { dfs, ctx, quiet, issue, kvOf, tableOf, textOf, item } from "./paid-helpers";
import { googleRankChecker as tool, sameSite } from "../tools/google-rank-checker";

beforeEach(() => {
  post.mockReset();
});
const taskOf = (endpoint: string) => (post.mock.calls.find((c) => c[0] === endpoint)![1] as Array<Record<string, unknown>>)[0];

const org = (rank: number, domain: string, path = "/") => ({ type: "organic", rank_group: rank, rank_absolute: rank + 1, domain, url: `https://${domain}${path}`, title: `${domain} title` });

describe("google-rank-checker", () => {
  it("finds the domain's best organic position, subdomains included", async () => {
    post.mockResolvedValue(
      dfs({
        datetime: "2026-09-25 08:19:13 +00:00",
        items: [{ type: "ai_overview" }, org(1, "www.reddit.com"), org(2, "productive.io"), org(3, "www.zoho.com", "/crm/agencies/"), org(12, "help.zoho.com", "/x")],
      }),
    );
    const blocks = await tool.run(tool.input.parse({ domain: "https://www.Zoho.com/crm", keyword: "crm for agencies", country: "de" }), ctx());
    expect(taskOf("/serp/google/organic/live/advanced")).toMatchObject({ keyword: "crm for agencies", location_code: 2276, language_code: "de", depth: 100 });
    const k = kvOf(blocks);
    expect(item(k, "Position")).toMatchObject({ value: "#3 in organic results", status: "pass" });
    expect(item(k, "Ranking URL")?.value).toBe("https://www.zoho.com/crm/agencies/");
    expect(item(k, "Also ranks")?.value).toMatch(/#12/);
    const t = tableOf(blocks, "Top 10 organic results");
    expect(t.rows[2]).toEqual([3, "zoho.com", "https://www.zoho.com/crm/agencies/", "www.zoho.com title", "yes"]);
  });

  it("says not found without inventing a position", async () => {
    post.mockResolvedValue(dfs({ items: [org(1, "a.com"), org(2, "b.com")] }));
    const blocks = await tool.run(tool.input.parse({ domain: "example.com", keyword: "x" }), ctx());
    expect(item(kvOf(blocks), "Position")).toMatchObject({ value: "not in the top 2 organic results", status: "warn" });
  });

  it("asks DataForSEO to put back the results page Google poisoned", async () => {
    post.mockResolvedValue(dfs({ items: [org(1, "a.com")] }));
    await tool.run(tool.input.parse({ domain: "example.com", keyword: "x" }), ctx());
    expect(taskOf("/serp/google/organic/live/advanced")).toMatchObject({ resolve_poisoned_results: true });
  });

  describe("behind Google's goto redirect", () => {
    // "backlink checker", US desktop, 2026-12-03: every organic row came back
    // with domain google.com and a goto url; the site only in the breadcrumb.
    // The tool answered "not in the top 74" for ahrefs.com, which is first.
    const wrapped = (rank: number, breadcrumb: string, website_name: string, title: string) => ({
      type: "organic",
      rank_group: rank,
      rank_absolute: rank + 1,
      domain: "google.com",
      url: `https://google.com/goto?url=CAES${rank}HEIkXX&gsessionid=YoDO8VY`,
      breadcrumb,
      website_name,
      title,
    });
    const items = [
      { type: "ai_overview" },
      wrapped(1, "https://ahrefs.com › Free SEO Tools", "Ahrefs", "Free Backlink Checker by Ahrefs"),
      wrapped(2, "https://www.semrush.com › analytics › backlinks", "Semrush", "Free Backlink Checker"),
      wrapped(3, "23.2K+ views  ·  2 months ago", "YouTube · Daniel | Tech & Data", "Is This the Best Free Backlink Checker?"),
      wrapped(4, "https://ahrefs.com › blog › backlink-checkers", "Ahrefs", "The 9 Best Backlink Checkers"),
    ];

    it("finds the site from the breadcrumb and shows where Google says it is", async () => {
      post.mockResolvedValue(dfs({ datetime: "2026-12-03 08:12:51 +00:00", items }));
      const blocks = await tool.run(tool.input.parse({ domain: "ahrefs.com", keyword: "backlink checker", country: "us" }), ctx());
      const k = kvOf(blocks);
      expect(item(k, "Position")).toMatchObject({ value: "#1 in organic results", status: "pass" });
      // Never the redirect: it is Google's address for one session.
      expect(item(k, "Ranking URL")?.value).toBe("https://ahrefs.com › Free SEO Tools");
      expect(item(k, "Also ranks")?.value).toBe("#4 https://ahrefs.com › blog › backlink-checkers");
      const t = tableOf(blocks, "Top 10 organic results");
      expect(t.rows[0]).toEqual([1, "ahrefs.com", "https://ahrefs.com › Free SEO Tools", "Free Backlink Checker by Ahrefs", "yes"]);
      expect(t.rows[1]).toEqual([2, "semrush.com", "https://www.semrush.com › analytics › backlinks", "Free Backlink Checker", ""]);
      // A video row names no host: say what it is, link nothing.
      expect(t.rows[2]).toEqual([3, "YouTube · Daniel | Tech & Data", "", "Is This the Best Free Backlink Checker?", ""]);
      expect(JSON.stringify(t.rows)).not.toMatch(/google\.com/);
      expect(textOf(blocks, "About this result")?.text).toMatch(/redirect/);
    });

    it("still says not found when the domain is not among the sites it could read", async () => {
      post.mockResolvedValue(dfs({ items }));
      const blocks = await tool.run(tool.input.parse({ domain: "example.com", keyword: "backlink checker" }), ctx());
      expect(item(kvOf(blocks), "Position")).toMatchObject({ value: "not in the top 4 organic results", status: "warn" });
    });

    it("says it cannot tell, rather than not found, when most rows name no site", async () => {
      // The failure this replaces was silent: every row unreadable, and the
      // answer was a confident "not in the top 74".
      post.mockResolvedValue(dfs({ items: [wrapped(1, "1.2M views · 3 years ago", "YouTube", "a"), wrapped(2, "230+ comments · 1 year ago", "Reddit", "b"), items[1]] }));
      const blocks = await tool.run(tool.input.parse({ domain: "example.com", keyword: "backlink checker" }), ctx());
      expect(item(kvOf(blocks), "Position")).toMatchObject({
        value: "unknown: Google did not say which site 2 of the 3 organic results belong to",
        status: "warn",
      });
    });
  });

  it("matches hosts, not substrings", () => {
    expect(sameSite("www.example.com", "example.com")).toBe(true);
    expect(sameSite("blog.example.com", "example.com")).toBe(true);
    expect(sameSite("notexample.com", "example.com")).toBe(false);
  });

  it("maps a provider failure to upstream", async () => {
    const restore = quiet();
    post.mockImplementation(async () => {
      throw new Error("50000 internal error");
    });
    await expect(tool.run(tool.input.parse({ domain: "example.com", keyword: "x" }), ctx())).rejects.toMatchObject({ code: "upstream" });
    restore();
  });

  it("validates the fields", () => {
    expect(issue(tool.input, { domain: "localhost", keyword: "x" })).toMatch(/domain/);
    expect(issue(tool.input, { domain: "example.com" })).toMatch(/Enter a keyword/);
    expect(issue(tool.input, { domain: "example.com", keyword: "x", country: "zz" })).toMatch(/Choose a country/);
  });
});
