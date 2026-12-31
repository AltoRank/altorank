import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * One onboarding run against a site that turns us away, with every reader of
 * the site running as it does in production: the voice read, the site check,
 * the crawl, the platform check, the page step and the link pool. Only the
 * paid providers and the clock are stand-ins.
 */

vi.mock("@/lib/domain/reachable", () => ({ checkDomainReachable: async () => ({ ok: true, verdict: "live", url: "https://acme.example" }) }));
vi.mock("@/lib/voice/train", () => ({ trainVoiceProfile: async () => undefined }));
vi.mock("@/lib/billing/default-spend", () => ({ recordSpendByDefault: () => undefined, spendClient: () => null }));
vi.mock("@/lib/seo/client", () => ({ hasDataForSEOCredentials: () => true }));
vi.mock("@/lib/audit/onpage", () => ({ fetchInstantPage: async () => null }));
vi.mock("@/lib/audit/pagespeed", () => ({ fetchPageSpeedDetailed: async () => ({ ok: false, kind: "unavailable", detail: "test" }) }));
vi.mock("@/lib/seo/backlinks", () => ({ syncBacklinks: async () => ({ fetched: 0, total: null, lost: 0 }) }));
vi.mock("@/lib/seo/domain-metrics", () => ({ fetchDomainMetrics: async () => ({ authority: 12, traffic: null, referringDomains: null }) }));
vi.mock("@/lib/keyword-research/discovery", () => ({
  discoverBuyerKeywords: async () => ({ fromCompetitors: [], fromIdeas: [], seeds: { seeds: [], basis: "none" }, seedsPriced: 0, competitorsAsked: [] }),
}));
vi.mock("@/lib/keyword-research/buyer-fit", () => ({
  judgeBuyerFit: async (_b: unknown, terms: string[]) => ({ basis: "model", verdicts: new Map(terms.map((t) => [t, { keep: true, reason: null }])) }),
}));
vi.mock("@/lib/seo/ranked-keywords", async () => ({
  ...(await vi.importActual<typeof import("@/lib/seo/ranked-keywords")>("@/lib/seo/ranked-keywords")),
  fetchRankedKeywords: async () => [],
}));

import { runOnboarding } from "../pipeline";
import type { OnboardingEvent } from "../events";
import { refusalLine, resetHostCircuit } from "@/lib/audit/host-circuit";
import { banAfter, DOMAIN, isAltoRankBot, pagesDb, stubHost, type Asked, type HostRules } from "./fixtures/stub-host";

const WS = {
  id: "ws1", domain: DOMAIN, account_id: "acc1", language: "en",
  business_profile: { name: "Acme Pumps", description: "Acme Pumps sells and services water pumps for homes and small farms.", audiences: ["Home owners"], offerings: ["Water pumps"], competitors: [] },
};

interface Run {
  /** Every request the run made to the site, in order. */
  asked: Asked[];
  /** The requests made from the moment the page step began. */
  pageStep: Asked[];
  /** What the run screen says under "Check your existing pages". */
  line: { status: string; detail?: string; cause?: string };
  /** What the first look counts, from the rows the run stored. */
  checked: number;
  withIssues: number;
  /** The status of each stored page. */
  stored: unknown[];
}

async function simulate(rules: HostRules): Promise<Run> {
  resetHostCircuit();
  const host = stubHost({ latencyMs: 120, ...rules });
  globalThis.fetch = host.fetch;
  const db = pagesDb();
  let from = 0;
  let line: Run["line"] = { status: "none" };
  const emit = (e: OnboardingEvent) => {
    if (e.phase !== "pages") return;
    if (e.status === "active") from = host.asked.length;
    else line = { status: e.status, detail: e.detail, ...(e.cause && { cause: e.cause }) };
  };
  let settled = false;
  // `stillWanted` ends the run once the site has been read: nothing after that asks it anything.
  const run = runOnboarding(db.client, WS as never, emit, { stillWanted: async () => false }).finally(() => { settled = true; });
  while (!settled) await vi.advanceTimersByTimeAsync(20);
  await run;
  const rows = [...db.pages.values()].filter((r) => r.tech_checked_at);
  return {
    asked: host.asked,
    pageStep: host.asked.slice(from),
    line,
    checked: rows.length,
    withIssues: rows.filter((r) => Number(r.tech_issue_count) > 0).length,
    stored: rows.map((r) => r.status),
  };
}

const original = globalThis.fetch;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.fetch = original;
  resetHostCircuit();
});

const turnedAway = (run: Run) => run.asked.filter((a) => a.status === 403 || a.status === 429 || a.status === 0).length;
const onlyAltoRankBot = (no: number | "drop"): HostRules => ({ refuse: ({ agent }) => !isAltoRankBot(agent) && no });
const closed = (isClosed: (path: string) => boolean, by: number | "challenge" | "drop"): HostRules => ({ refuse: ({ path }) => isClosed(path) && by });

// In brackets what the same run did when one refusal closed the site in the
// crawl, and the page step took no notice of any.
describe("a first look at a site", () => {
  it("asks a healthy one for what it always asked, each page once", async () => {
    const run = await simulate({});
    expect(run.asked).toHaveLength(72);
    expect(run.pageStep.map((a) => a.agent)).toEqual(Array(40).fill("auditor"));
    expect(new Set(run.pageStep.map((a) => a.path)).size).toBe(40);
    // One page of its sitemap is gone, and that is the one thing to fix.
    expect(run).toMatchObject({ checked: 40, withIssues: 1, line: { status: "done" } });
    expect(run.line.detail).toBe("Read 39 pages. Found 1 technical issue on 1 of them. Stopped at 40 of 51; the nightly pass reads the rest. 1 page did not load.");
  });

  it.each<[string, HostRules, { requests: number; turnedAway: number }]>([
    ["lets only AltoRankBot in", onlyAltoRankBot(403), { requests: 76, turnedAway: 5 }], // 21, and no page read
    ["closes the connection on all but AltoRankBot", onlyAltoRankBot("drop"), { requests: 76, turnedAway: 5 }], // 64, and no page read
    ["answers 403 for missing files", { missing: 403 }, { requests: 76, turnedAway: 8 }], // 24, and no page read
    ["has a bot check on one page of its menu", closed((path) => path === "/services", "challenge"), { requests: 73, turnedAway: 2 }], // 17, and no page read
    ["answers 429 for one page of its menu", closed((path) => path === "/services", 429), { requests: 73, turnedAway: 2 }], // 17, and no page read
    ["answers 403 for one page of its menu", closed((path) => path === "/services", 403), { requests: 73, turnedAway: 2 }], // 17, and no page read
    ["closes the connection on one page of its menu", closed((path) => path === "/services", "drop"), { requests: 73, turnedAway: 2 }], // 73
  ])("reads one that %s like any other", async (_, rules, { requests, turnedAway: refusals }) => {
    const run = await simulate(rules);
    expect(run.line).toEqual((await simulate({})).line);
    expect(run).toMatchObject({ checked: 40, withIssues: 1 });
    expect(run.asked).toHaveLength(requests);
    expect(turnedAway(run)).toBe(refusals);
  });

  it("reads all but the one post that is behind a bot check, and says that it left it out", async () => {
    const run = await simulate(closed((path) => path === "/blog/pump-care-guide-part-7", "challenge"));
    expect(run.asked).toHaveLength(74); // 29, and no page read
    expect(run).toMatchObject({ checked: 39, withIssues: 1, line: { status: "done" } });
    expect(run.line.detail).toMatch(/^Read 38 pages\..* 1 page turned our reader away, so we left it out\.$/);
  });

  it("reads all but the blog of one that keeps us out of its blog", async () => {
    const run = await simulate(closed((path) => path.startsWith("/blog/"), 403));
    expect(run.asked).toHaveLength(36); // 22, and no page read
    expect(turnedAway(run)).toBe(15);
    expect(run).toMatchObject({ checked: 5, withIssues: 0, line: { status: "done" } });
    expect(run.line.detail).toMatch(/^Read 5 pages\. Nothing technical to fix\. \/blog turned our reader away, so we left 46 pages out\./);
  });

  // The crawl has nothing else left to ask for, and stops there. The page step has.
  it("reads all that is open of one whose menu ends in five closed pages", async () => {
    const run = await simulate({
      menu: ["/about", "/blog/", "/blog/pump-care-guide-part-1", "/blog/pump-care-guide-part-2", "/contact", "/pricing"],
      ...closed((path) => path.startsWith("/blog/") || path === "/contact" || path === "/pricing", 403),
    });
    expect(run).toMatchObject({ checked: 3, withIssues: 0, line: { status: "done" } });
    expect(run.line.detail).toMatch(/^Read 3 pages\. Nothing technical to fix\. \/blog turned our reader away, so we left 46 pages out\. .* 2 pages turned our reader away, so we left them out\.$/);
  });

  it("stops at one that bans us during the page step, and says so", async () => {
    const run = await simulate({ refuse: banAfter(42) });
    expect(run.asked).toHaveLength(51); // 72
    expect(turnedAway(run)).toBe(9); // 30
    expect(run).toMatchObject({ checked: 10, withIssues: 1, line: { status: "done" } }); // 40 and 31
    expect(run.line.detail).toMatch(/^Read 9 pages\. Found 1 technical issue on 1 of them\. 1 page did not load\. 5 pages turned our reader away, so we left 41 pages out\. If it was a rate limit, the next look tries again;/);
  });

  it("stops at one that bans us during the crawl, as soon as the page step has seen it too", async () => {
    const run = await simulate({ refuse: banAfter(20) });
    expect(run.asked).toHaveLength(32); // 23
    // A page, one that the crawl had read, and whether it is a Shopify store behind its bot wall.
    expect(run.pageStep.filter((a) => a.status === 403).map((a) => a.path)).toEqual(["/pricing", "/", "/", "/robots.txt"]);
    expect(run).toMatchObject({ checked: 0, line: { status: "skipped", detail: refusalLine("refused") } });
  });

  it("leaves one alone that refuses everyone", async () => {
    const run = await simulate({ refuse: () => 403 });
    expect(run.asked).toHaveLength(12); // 12
    expect(run).toMatchObject({ checked: 0, line: { status: "skipped", detail: refusalLine("refused") } });
  });

  // Amazon's firewall and SiteGround: 202, and a page that waits for a browser.
  it.each<[string, HostRules["refuse"]]>([
    ["everybody", () => 202],
    ["AltoRankBot, and refuses the others", ({ agent }) => (isAltoRankBot(agent) ? 202 : 403)],
  ])("takes the waiting page that one shows %s for a bot check, and not for its pages", async (_, refuse) => {
    const run = await simulate({ refuse });
    expect(run.asked).toHaveLength(12);
    expect(run).toMatchObject({ checked: 0, stored: [], line: { status: "skipped", detail: refusalLine("challenge") } });
  });

  it("reads one whose bot check is over once the crawl has waited for it", async () => {
    const run = await simulate({ noSitemap: true, refuse: ({ at }) => at < 40_000 && 202 });
    expect(run).toMatchObject({ checked: 12, line: { status: "done", detail: "Read 12 pages. Nothing technical to fix." } });
  });

  it("says of a ban what is true of all of it, and not of the one page with a bot check", async () => {
    const ban = banAfter(20)!;
    const run = await simulate({ refuse: (request) => ban(request) && (request.path === "/blog/pump-care-guide-part-2" ? "challenge" : 403) });
    expect(run.line).toEqual({ status: "skipped", detail: refusalLine("refused") });
  });

  // Its robots.txt is open to everybody, and a store can be read by connecting it.
  it.each([1, 20])("offers to connect a Shopify store that turns us away after %i requests", async (limit) => {
    const run = await simulate({ robots: "# we use Shopify as our ecommerce platform", cached: (path) => path === "/robots.txt", refuse: banAfter(limit) });
    expect(run.checked).toBe(0);
    expect(run.line).toMatchObject({ status: "skipped", cause: "shopify_wall", detail: expect.stringContaining("Connect your Shopify store") });
  });

  // From the first request to the last page, with the homepage in a cache and
  // without, and on a host that had counted twenty requests before the run.
  it.each([1, 8, 14, 20, 26, 33, 34, 50, 66])("blames no page for a ban that starts after %i requests", async (limit) => {
    for (const [rules, already] of <Array<[HostRules, number]>>[[{}, 0], [{ cached: (path) => path === "/" }, 0], [{}, 20]]) {
      const run = await simulate({ ...rules, refuse: banAfter(limit, { already }) });
      expect(run.line.detail).toContain("turned our reader away");
      expect(run.stored).not.toContain(403);
      expect(run.withIssues).toBeLessThanOrEqual(1);
    }
  });
});
