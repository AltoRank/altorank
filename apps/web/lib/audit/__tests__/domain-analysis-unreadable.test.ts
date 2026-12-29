import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * A site the product has just declared unreadable buys nothing.
 *
 * Measured on example.com, 2026-09-07 (R4-4-blank-flow.md, B1): phase 1 said
 * "Skipped reading your site — Too little readable text on the site to learn
 * from" and the run then stored 100 keywords ("ry domain", "explam",
 * "hotel best auto hogar barcelona"), planned 30 articles and wrote seven of
 * them, for $1.63.
 *
 * The cause was that both quality filters are disabled in exactly this case:
 * ranked rows were exempt from relevance because "the SERP already decided",
 * and with no profile `!usable` waved everything else through too. So the one
 * account with no basis for judging a keyword was the one account where
 * nothing was judged.
 */

const ranked = vi.fn();
const discover = vi.fn();
const fit = vi.fn();
const insert = vi.fn();
const update = vi.fn();
const readiness = vi.fn(async (): Promise<unknown> => ({ error: "not run in this test", score: 0, findings: [] }));

vi.mock("@/lib/e2e/stubs", () => ({ e2eStubsEnabled: () => false, stubAnalyseDomain: vi.fn() }));
vi.mock("../agent-readiness", () => ({ recordingFetcher: () => Object.assign(async () => ({ status: 0, headers: {}, body: "" }), { resources: new Map() }), runAgentReadiness: () => readiness() }));
vi.mock("../crawler", () => ({ crawlSite: async () => [], usablePages: () => [] }));
vi.mock("../pagespeed", () => ({ fetchPageSpeedDetailed: async () => ({ ok: false, kind: "unavailable", detail: "test" }) }));
vi.mock("@/lib/cms/detect", () => ({ detectPlatform: async () => null }));
vi.mock("@/lib/seo/client", () => ({ hasDataForSEOCredentials: () => true }));
vi.mock("@/lib/seo/backlinks", () => ({ syncBacklinks: async () => ({ fetched: 0, total: null, lost: 0 }) }));
vi.mock("@/lib/seo/domain-metrics", () => ({ fetchDomainMetrics: async () => ({ authority: null, traffic: null, referringDomains: null }) }));
vi.mock("@/lib/keyword-research/discovery", () => ({ discoverBuyerKeywords: (...a: unknown[]) => discover(...a) }));
vi.mock("@/lib/keyword-research/buyer-fit", () => ({ judgeBuyerFit: (...a: unknown[]) => fit(...a) }));
vi.mock("@/lib/seo/ranked-keywords", async () => {
  const real = await vi.importActual<typeof import("@/lib/seo/ranked-keywords")>("@/lib/seo/ranked-keywords");
  return { ...real, fetchRankedKeywords: (...a: unknown[]) => ranked(...a) };
});

import { analyseDomain } from "../domain-analysis";

/** example.com's actual ranked rows, which is what made this so cheap to miss. */
const junk = ["ry domain", "explam", "www example com minecraft", "fb history surf game"].map((keyword, i) => ({
  keyword,
  position: 3 + i,
  url: "https://example.com/",
  volume: 5_000,
  difficulty: 10,
  cpc: 0,
  isBlogUrl: false,
}));

/**
 * A Supabase double that records which table each insert went to, so "stored
 * no keywords" is checkable without also forbidding the `domain_audits` row
 * this function is supposed to write.
 */
function supabase() {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () =>
          Object.assign(Promise.resolve({ data: [] }), {
            single: async () => ({ data: { business_profile: null } }),
          }),
      }),
      insert: (rows: unknown) => {
        insert(table, rows);
        return { select: async () => ({ data: [] }) };
      },
      update: (patch: Record<string, unknown>) => {
        update(table, patch);
        return { eq: async () => ({}) };
      },
    }),
  } as never;
}

/** The last patch written to `workspaces`. */
const workspacePatch = () =>
  (update.mock.calls.filter((c) => c[0] === "workspaces").at(-1)?.[1] ?? {}) as Record<string, unknown>;

const insertedTables = () => insert.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  for (const m of [ranked, discover, fit, insert, update]) m.mockReset();
  ranked.mockResolvedValue(junk);
  discover.mockResolvedValue({ fromCompetitors: [], fromIdeas: [], seeds: { seeds: [], basis: "none" }, seedsPriced: 0, competitorsAsked: [] });
  fit.mockResolvedValue({ verdicts: new Map(), basis: "none" });
});

describe("a site with no readable text", () => {
  it("stores no keywords, however well it ranks for nonsense", async () => {
    const a = await analyseDomain({ domain: "example.com", supabase: supabase(), workspaceId: "w" });
    expect(a.keywordsFound).toBe(0);
    expect(insertedTables()).not.toContain("keywords");
    expect(insertedTables()).not.toContain("keyword_rankings");
    // The audit row itself is still written: the analysis happened and its
    // result is "nothing could be judged", which is a finding, not a failure.
    expect(insertedTables()).toContain("domain_audits");
  });

  it("does not count a check nobody could decide as failing, or as passing", async () => {
    readiness.mockResolvedValueOnce({
      domain: "example.com",
      score: 100,
      findings: [
        { check: "sitemap", passed: false, inconclusive: true, severity: "medium", detail: "" },
        { check: "title_meta", passed: true, severity: "low", detail: "" },
      ],
    });
    const a = await analyseDomain({ domain: "example.com", supabase: supabase(), workspaceId: "w" });
    expect(a.layers.find((l) => l.id === "readiness")?.detail).toBe("score 100/100, 0 of 1 checks failing, 1 could not be read");
    expect(a.headline).toMatch(/^Agent readiness 100\/100, 1 of the checks could not be read\./);
  });

  it("gives no score where the check gives none", async () => {
    readiness.mockResolvedValueOnce({
      domain: "example.com",
      score: null,
      findings: [{ check: "ai_crawlers_allowed", passed: false, inconclusive: true, severity: "high", detail: "" }],
    });
    const a = await analyseDomain({ domain: "example.com", supabase: supabase(), workspaceId: "w" });
    expect(a.layers.find((l) => l.id === "readiness")?.detail).toBe("no score, 0 of 0 checks failing, 1 could not be read");
    expect(a.headline).toMatch(/^Agent readiness not scored, 1 of the checks could not be read\./);
  });

  it("counts the run as an attempt, and settles it: nothing fetched is not a blip", async () => {
    // This file's crawler returns no pages at all, which the crawl layer
    // reports as "blocked, redirected off-domain, or JavaScript-rendered" -
    // a reason tomorrow will not change. That is a look, and it is stamped,
    // with the attempt on record. The transient case, where the stamp is
    // withheld and the attempts are bounded, is pinned in
    // domain-analysis-crawl-retry.test.ts and first-look.test.ts.
    const a = await analyseDomain({ domain: "example.com", supabase: supabase(), workspaceId: "w" });
    expect(a.firstLook).toEqual({ attempts: 1, settled: true, reason: "unreachable" });
    const patch = workspacePatch();
    expect(patch.analysis_attempts).toBe(1);
    expect(patch.first_analysed_at).toEqual(expect.any(String));
  });

  it("buys nothing else either: no rival rankings, no buyer ideas, no buyer test", async () => {
    // The three paid calls all sat downstream of a filter that ran after them.
    await analyseDomain({ domain: "example.com", supabase: supabase(), workspaceId: "w" });
    expect(discover).not.toHaveBeenCalled();
    expect(fit).not.toHaveBeenCalled();
  });

  it("says why, in words the run screen can quote", async () => {
    const a = await analyseDomain({ domain: "example.com" });
    const layer = a.layers.find((l) => l.id === "keywords");
    expect(layer?.status).toBe("unavailable");
    expect(layer?.detail).toContain("too little readable text");
    // Not "nothing rankable found": that is a claim about the market, and
    // this is a fact about the site.
    expect(layer?.detail).not.toMatch(/nothing rankable/i);
  });

  it("still returns the layers the workspace has already paid for", async () => {
    // Readiness, crawl, PageSpeed and authority all run: refusing the keyword
    // phase is not refusing the analysis.
    const a = await analyseDomain({ domain: "example.com" });
    expect(a.layers.map((l) => l.id)).toContain("readiness");
    expect(a.layers.map((l) => l.id)).toContain("authority");
  });
});
