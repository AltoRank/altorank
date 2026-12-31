import { describe, it, expect } from "vitest";
import {
  blockedCrawlers,
  collectJsonLdTypes,
  runAgentReadiness,
  scoreFindings,
  siteEntityTypes,
  CHECK_IMPACT,
  type FetchedResource,
  type ReadinessCheckId,
  type ReadinessFinding,
  type ResourceFetcher,
} from "../agent-readiness";
import { AI_CRAWLERS } from "../ai-crawlers";
import { evaluateRobots as evaluateForTester, parseRobotsTxt as parseForTester } from "@/lib/public-tools/robots";

/** Fake fetcher: exact-URL map, anything else is unreachable. */
function fakeFetcher(routes: Record<string, Partial<FetchedResource>>): ResourceFetcher {
  return async (url) => {
    const hit = routes[url];
    if (!hit) return { status: 0, headers: {}, body: "" };
    return { status: hit.status ?? 200, headers: hit.headers ?? {}, body: hit.body ?? "" };
  };
}

const ldJson = (obj: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

/** A homepage that passes every on-page check. */
const GOOD_HOME =
  `<html><head><title>Acme</title>` +
  `<meta name="description" content="Acme account" />` +
  ldJson({ "@context": "https://schema.org", "@type": "Organization", name: "Acme" }) +
  `</head><body><h1>Acme</h1></body></html>`;

/** All nine findings, passed unless named: false failed, null could not be decided, "absent" never ran. */
function findings(named: Partial<Record<ReadinessCheckId, false | null | "absent">> = {}): ReadinessFinding[] {
  return (Object.keys(CHECK_IMPACT) as ReadinessCheckId[])
    .filter((check) => named[check] !== "absent")
    .map((check) => ({ check, passed: !(check in named), severity: "low", detail: "", ...(named[check] === null ? { inconclusive: true } : {}) }));
}

describe("scoreFindings", () => {
  it("scores the checks it could decide", () => {
    expect(scoreFindings(findings())).toBe(100);
    expect(scoreFindings(findings({ sitemap: null, machine_readable: null }))).toBe(100);
    expect(scoreFindings(findings({ sitemap: null, single_h1: false }))).toBe(85); // 17 of 20 points
  });

  // A site that answered 403 for robots.txt got 100/100, "Readable", with the
  // question the check exists for unanswered.
  it("has no number while nobody knows whether AI crawlers may read the site", () => {
    expect(scoreFindings(findings({ ai_crawlers_allowed: null }))).toBeNull();
    expect(scoreFindings(findings({ ai_crawlers_allowed: null, title_meta: false }))).toBeNull();
    expect(scoreFindings(findings({ ai_crawlers_allowed: "absent" }))).toBeNull();
    expect(scoreFindings([])).toBeNull();
  });

  it("has no number for the first checks of a run that was cut short", () => {
    const cut = { structured_data: "absent", entity_schema: "absent", machine_readable: "absent", title_meta: "absent", single_h1: "absent", content_signals: "absent" } as const;
    expect(scoreFindings(findings({ ...cut, sitemap: "absent" }))).toBeNull(); // 8 of 23 points
    expect(scoreFindings(findings({ ...cut, structured_data: null, entity_schema: false }))).toBe(85); // 13 of 23
  });
});

// ── collectJsonLdTypes ────────────────────────────────────────────────────────

describe("collectJsonLdTypes", () => {
  it("reads a flat block", () => {
    expect(collectJsonLdTypes(ldJson({ "@type": "Organization" }))).toEqual(["Organization"]);
  });

  it("recurses into @graph (the Yoast shape that caused the 32%-vs-94% false negative)", () => {
    const html = ldJson({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", publisher: { "@type": "Organization", name: "Acme" } },
        { "@type": "WebPage" },
      ],
    });
    expect(collectJsonLdTypes(html).sort()).toEqual(["Organization", "WebPage", "WebSite"]);
  });

  it("handles array-valued @type and multiple blocks", () => {
    const html =
      ldJson({ "@type": ["LocalBusiness", "Organization"] }) + ldJson({ "@type": "FAQPage" });
    expect(collectJsonLdTypes(html).sort()).toEqual(["FAQPage", "LocalBusiness", "Organization"]);
  });

  it("skips malformed JSON without losing valid blocks", () => {
    const html =
      `<script type="application/ld+json">{not json}</script>` + ldJson({ "@type": "Article" });
    expect(collectJsonLdTypes(html)).toEqual(["Article"]);
  });
});

// ── robots parsing ────────────────────────────────────────────────────────────

describe("blockedCrawlers", () => {
  it("reports nothing blocked for an allow-all file", () => {
    expect(blockedCrawlers("User-agent: *\nAllow: /\n")).toEqual([]);
  });

  it("blocks a specifically named bot", () => {
    const robots = "User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n";
    expect(blockedCrawlers(robots)).toEqual(["GPTBot"]);
  });

  it("wildcard Disallow / blocks every bot without a specific group", () => {
    expect(blockedCrawlers("User-agent: *\nDisallow: /\n")).toEqual([...AI_CRAWLERS]);
  });

  it("a specific Allow group overrides a blocking * group", () => {
    const robots = "User-agent: *\nDisallow: /\n\nUser-agent: ClaudeBot\nAllow: /\n";
    expect(blockedCrawlers(robots)).not.toContain("ClaudeBot");
    expect(blockedCrawlers(robots)).toContain("GPTBot");
  });

  it("Allow / beats Disallow / inside one group (least-restrictive tie-break)", () => {
    const robots = "User-agent: GPTBot\nDisallow: /\nAllow: /\n";
    expect(blockedCrawlers(robots)).toEqual([]);
  });

  it("empty Disallow means nothing disallowed", () => {
    expect(blockedCrawlers("User-agent: *\nDisallow:\n")).toEqual([]);
  });

  it('treats "Disallow: /*" as blocking the root', () => {
    expect(blockedCrawlers("User-agent: GPTBot\nDisallow: /*\n")).toEqual(["GPTBot"]);
  });

  it("is case-insensitive on agent names and shares rules across consecutive User-agent lines", () => {
    const robots = "User-agent: gptbot\nUser-agent: claudebot\nDisallow: /\n";
    expect(blockedCrawlers(robots)).toEqual(["GPTBot", "ClaudeBot"]);
  });

  it("keeps User-agent lines in one group across a Crawl-delay or Sitemap line, as the robots.txt tester does", () => {
    for (const between of ["Crawl-delay: 5", "Sitemap: https://x.com/sitemap.xml"]) {
      const file = `User-agent: OAI-SearchBot\n${between}\nUser-agent: GPTBot\nDisallow: /\n`;
      expect(blockedCrawlers(file)).toEqual(["OAI-SearchBot", "GPTBot"]);
      const tester = parseForTester(file);
      expect(AI_CRAWLERS.filter((bot) => !evaluateForTester(tester, bot, "/").allowed)).toEqual(["OAI-SearchBot", "GPTBot"]);
    }
  });

  it("ignores path-specific rules that do not affect the homepage", () => {
    const robots = "User-agent: GPTBot\nDisallow: /private/\n";
    expect(blockedCrawlers(robots)).toEqual([]);
  });

  // Regressions: group selection used to be substring-in-both-directions.
  it("does not apply a group for a longer token to a bot it contains (Applebot vs Applebot-Extended)", () => {
    const robots = "User-agent: *\nAllow: /\n\nUser-agent: Applebot\nDisallow: /\n";
    expect(blockedCrawlers(robots)).toEqual([]);
    expect(blockedCrawlers("User-agent: Applebot-Extended\nDisallow: /\n")).toEqual(["Applebot-Extended"]);
  });

  it("does not apply a group for a shorter token to bots whose name contains it", () => {
    expect(blockedCrawlers("User-agent: Google\nDisallow: /\n")).toEqual([]);
    expect(blockedCrawlers("User-agent: bot\nDisallow: /\n")).toEqual([]);
    expect(blockedCrawlers("User-agent: GPT\nDisallow: /\n")).toEqual([]);
  });

  it("reads a versioned agent line as the bare token", () => {
    expect(blockedCrawlers("User-agent: GPTBot/1.0\nDisallow: /\n")).toEqual(["GPTBot"]);
  });

  it("merges repeated groups for one bot before deciding (RFC 9309 §2.2.1)", () => {
    const robots = "User-agent: GPTBot\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n";
    expect(blockedCrawlers(robots)).toEqual([]);
  });

  it("lets Allow: /$ carve the homepage out of Disallow: /", () => {
    expect(blockedCrawlers("User-agent: GPTBot\nAllow: /$\nDisallow: /\n")).toEqual([]);
  });
});

// ── whose site it is ──────────────────────────────────────────────────────────

describe("siteEntityTypes", () => {
  it.each<[string, unknown, string[]]>([
    ["the school a consultant went to", { "@type": "Person", alumniOf: { "@type": "CollegeOrUniversity" } }, []],
    ["the band at an event and the place it plays", { "@type": "Event", performer: [{ "@type": "MusicGroup" }], location: { "@type": "NightClub" } }, []],
    ["the brand of a product", { "@type": "Product", brand: { "@type": "Organization" }, review: { author: { "@type": "Organization" } } }, []],
    ["the restaurants in a guide", { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: { "@type": "Restaurant" } }] }, []],
    ["the publisher of a site", { "@type": "WebSite", publisher: { "@type": "Organization" } }, ["Organization"]],
    ["the employer of a consultant", { "@type": "Person", alumniOf: { "@type": "School" }, worksFor: { "@type": "LegalService" } }, ["LegalService"]],
    ["the seller of a product", { "@type": "Product", brand: { "@type": "Organization" }, offers: { "@type": "Offer", seller: { "@type": "OnlineStore" } } }, ["OnlineStore"]],
    ["a school's own site", { "@graph": [{ "@type": "School", alumni: { "@type": "Person" } }, { "@type": "WebPage" }] }, ["School"]],
  ])("%s", (_, block, expected) => expect(siteEntityTypes(ldJson(block))).toEqual(expected));
});

// ── the full run ──────────────────────────────────────────────────────────────

describe("runAgentReadiness", () => {
  const base = "https://acme.example";

  it("scores 100 when everything passes", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: {
        body: "User-agent: *\nAllow: /\nContent-Signal: ai-train=yes\nSitemap: https://acme.example/sitemap.xml\n",
      },
      [`${base}/llms.txt`]: { headers: { "content-type": "text/plain" }, body: "# Acme\n\n> Machine-readable index of the site." },
    }));
    expect(result.error).toBeUndefined();
    expect(result.findings).toHaveLength(9);
    expect(result.findings.every((f) => f.passed)).toBe(true);
    expect(result.score).toBe(100);
  });

  it("matches the Python scorer: three structure/signal failures score 70 (altorank.co parity case)", async () => {
    // Passing everything except content_signals, single_h1, title_meta:
    // earned 16 of 23 impact points -> 70. This was 83 while severity drove
    // the score; the drop is the point. Two of the three failures here are
    // extractable structure (+1.69) and answer prominence (+1.65), which the
    // survey ranks far above the schema and llms.txt checks this site passes.
    const home =
      `<html><head>` +
      ldJson({ "@type": "Organization" }) +
      `</head><body><h1>a</h1><h1>b</h1></body></html>`;
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: home },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://acme.example/s.xml\n" },
      [`${base}/llms.txt`]: { headers: { "content-type": "text/plain" }, body: "# Acme\n\n> Machine-readable index of the site." },
    }));
    const failed = result.findings.filter((f) => !f.passed).map((f) => f.check).sort();
    expect(failed).toEqual(["content_signals", "single_h1", "title_meta"]);
    expect(result.score).toBe(70);
  });

  it("weights AI crawl access above schema, and schema above llms.txt", async () => {
    // The survey ordering this file is anchored to (+2.20 crawl access,
    // +0.80 structured data, +0.05 llms.txt). A future edit that quietly
    // promotes llms.txt back to parity with schema should fail here.
    const without = (check: ReadinessCheckId) => scoreFindings(findings({ [check]: false })) ?? NaN;
    expect(without("ai_crawlers_allowed")).toBeLessThan(without("structured_data"));
    expect(without("structured_data")).toBeLessThan(without("machine_readable"));
  });

  it("reports a refused robots.txt as inconclusive, not absent (5xx !== 404)", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { status: 503 },
      [`${base}/sitemap.xml`]: { body: "<urlset/>" },
    }));
    const robots = result.findings.find((f) => f.check === "robots_reachable");
    expect(robots?.passed).toBe(false);
    expect(robots?.detail).toContain("503");
    expect(robots?.detail).toContain("not conclusive");
    expect(robots?.detail).not.toContain("no robots.txt");
  });

  it("a genuinely missing robots.txt is reported as absent", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { status: 404 },
      [`${base}/sitemap.xml`]: { body: "<urlset/>" },
    }));
    expect(result.findings.find((f) => f.check === "robots_reachable")?.detail).toContain(
      "no robots.txt",
    );
  });

  it("flags a blocked AI search crawler as the high-severity finding", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: "User-agent: OAI-SearchBot\nDisallow: /\nUser-agent: *\nAllow: /\n" },
    }));
    expect(result.findings.find((f) => f.check === "ai_crawlers_allowed")).toEqual({
      check: "ai_crawlers_allowed",
      passed: false,
      severity: "high",
      detail: "blocked: OAI-SearchBot (ChatGPT search)",
    });
  });

  // Blocking GPTBot used to cost 5 points and "the assistants cannot read this
  // site". It opts out of OpenAI's training and changes nothing in ChatGPT search.
  it("does not fail or mark down a site for blocking GPTBot", async () => {
    const run = (robots: string) => runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: robots },
    }));
    const open = await run("User-agent: *\nAllow: /\n");
    const optedOut = await run("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n");
    expect(optedOut.score).toBe(open.score);
    expect(optedOut.findings.find((f) => f.check === "ai_crawlers_allowed")).toMatchObject({
      passed: true,
      detail: "AI search crawlers allowed. Blocked, but not used for AI search: GPTBot",
    });
  });

  it("accepts markdown content negotiation as machine-readable", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME, headers: { "content-type": "text/markdown" } },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://x/s.xml" },
    }));
    const finding = result.findings.find((f) => f.check === "machine_readable");
    expect(finding?.passed).toBe(true);
    expect(finding?.detail).toBe("serves markdown");
  });


  it("rejects an llms.txt that is really a redirect to an HTML page", () => {
    // Regression: cloudflare.com and agenziabrand.it 301 /llms.txt to the
    // homepage; following the redirect yields 200 text/html, which passed.
    return runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://x/s.xml" },
      [`${base}/llms.txt`]: {
        headers: { "content-type": "text/html; charset=UTF-8" },
        body: "<html><head><title>Home</title></head><body>lots of markup here</body></html>",
      },
    })).then((result) => {
      const f = result.findings.find((x) => x.check === "machine_readable");
      expect(f?.passed).toBe(false);
    });
  });

  it("accepts a genuine plain-text llms.txt", () => {
    return runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://x/s.xml" },
      [`${base}/llms.txt`]: {
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: "# Acme\n\n> A real machine-readable index with content.",
      },
    })).then((result) => {
      expect(result.findings.find((x) => x.check === "machine_readable")?.passed).toBe(true);
    });
  });

  it("rejects an empty llms.txt", () => {
    return runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://x/s.xml" },
      [`${base}/llms.txt`]: { headers: { "content-type": "text/plain" }, body: "  " },
    })).then((result) => {
      expect(result.findings.find((x) => x.check === "machine_readable")?.passed).toBe(false);
    });
  });

  it("returns an error result for an unreachable domain", async () => {
    const result = await runAgentReadiness("gone.example", fakeFetcher({}));
    expect(result.error).toBe("unreachable over https");
    expect(result.score).toBeNull();
    expect(result.findings).toHaveLength(0);
  });

  it("returns an error result when the homepage 4xxes", async () => {
    const result = await runAgentReadiness("acme.example", fakeFetcher({
      [`${base}/`]: { status: 403, body: "denied" },
    }));
    expect(result.error).toBe("homepage returned 403");
  });

  it("normalizes scheme and trailing slashes off the input domain", async () => {
    const result = await runAgentReadiness("https://acme.example/", fakeFetcher({
      [`${base}/`]: { body: GOOD_HOME },
      [`${base}/robots.txt`]: { body: "User-agent: *\nAllow: /\nSitemap: https://x/s.xml" },
      [`${base}/llms.txt`]: { headers: { "content-type": "text/plain" }, body: "# Acme\n\n> Machine-readable index of the site." },
    }));
    expect(result.domain).toBe("acme.example");
    expect(result.error).toBeUndefined();
  });
});
