// ---------------------------------------------------------------------------
// Opening setup with the check the owner came for
// ---------------------------------------------------------------------------
//
// Someone who runs the backlink checker and then signs up wanted to know who
// links to them. Setup opened on "Reading your site" and never mentioned it.
// So the two waiting screens open with that same check, on the site they are
// setting up.
//
// Nothing is carried over from the tool. Its page says it does not keep the
// site that was checked, and that site may have been somebody else's. The
// signup says only which tool it came from (lib/auth/signup-source.ts), and
// the answer is measured again here: from the owner's own homepage, or from
// the numbers the setup run fetches anyway (./tool-result.ts). No extra paid
// call is made for it.
//
// Client-safe and pure.

import { AI_SEARCH_CRAWLERS, nameSearchCrawlers } from "@/lib/audit/ai-crawlers";
import type { KvItem } from "@/lib/public-tools/blocks";

/** What setup can answer. Each tool below asks one of these. */
export const TOOL_CHECKS = ["links", "rankings", "metadata", "crawlers"] as const;
export type ToolCheck = (typeof TOOL_CHECKS)[number];

/** The free tools whose question setup can answer, by marketing-site slug. */
const TOOLS: Record<string, { name: string; check: ToolCheck }> = {
  "backlink-checker": { name: "backlink checker", check: "links" },
  "google-rank-checker": { name: "Google rank checker", check: "rankings" },
  "website-worth-calculator": { name: "website worth calculator", check: "rankings" },
  "website-metadata-checker": { name: "website metadata checker", check: "metadata" },
  "meta-description-generator": { name: "meta description generator", check: "metadata" },
  "seo-title-generator": { name: "SEO title generator", check: "metadata" },
  "ai-crawler-simulator": { name: "AI crawler simulator", check: "crawlers" },
  "robots-txt-tester": { name: "robots.txt tester", check: "crawlers" },
  "robots-txt-generator": { name: "robots.txt generator", check: "crawlers" },
  "sitemap-checker": { name: "sitemap checker", check: "crawlers" },
};

export interface ToolOpening {
  /** "backlink checker", for "From the backlink checker". */
  tool: string;
  check: ToolCheck;
}

function known(slug: string | undefined): ToolOpening | null {
  // `hasOwn`: the slug came off a URL, and "constructor" is on every object.
  if (!slug || !Object.hasOwn(TOOLS, slug)) return null;
  return { tool: TOOLS[slug].name, check: TOOLS[slug].check };
}

const pageTool = (path: unknown) => (typeof path === "string" ? path.match(/^\/tools\/([a-z0-9-]+)\/?$/)?.[1] : undefined);

/**
 * Which tool a signup came from, given what its event recorded: the last one
 * it ran, else the tool page it signed up from, else the one it landed on. A
 * paid tool asks for the account before it runs, so a signup from the
 * backlink checker often names the page and no run.
 */
export function toolOpeningFrom(source: { tool?: unknown; src?: unknown; lp?: unknown } | null | undefined): ToolOpening | null {
  if (!source) return null;
  const ran = typeof source.tool === "string" ? source.tool.split(",").reverse() : [];
  for (const slug of [...ran, pageTool(source.src), pageTool(source.lp)]) {
    const opening = known(slug);
    if (opening) return opening;
  }
  return null;
}

export interface ToolResult {
  headline: string;
  rows: KvItem[];
  /** What setup does about it, in one sentence. */
  next: string;
}

/** The route's answer. `waiting`: the run has not measured it yet, ask again. `none`: it will not be known. */
export type ToolResultAnswer = { state: "ready"; result: ToolResult } | { state: "waiting" } | { state: "none" };

const n = (x: number) => x.toLocaleString("en-US");

/** From the numbers the run stored. Null when the one the check is about was not measured. */
export function linksResult(domain: string, m: { referring_domains: number | null; authority: number | null }): ToolResult | null {
  const sites = m.referring_domains;
  if (sites === null) return null;
  return {
    headline: sites === 0 ? `We found no other sites linking to ${domain} yet` : `${n(sites)} ${sites === 1 ? "site links" : "sites link"} to ${domain}`,
    rows: m.authority === null ? [] : [{ label: "Authority", value: `${m.authority} of 100`, status: "info" }],
    next: "Other sites link to pages worth quoting. Setup is preparing your first one.",
  };
}

export function rankingsResult(domain: string, m: { ranking_keywords: number | null; traffic: number | null }): ToolResult | null {
  const searches = m.ranking_keywords;
  // The run stores null for "none" and for "not looked up" alike.
  if (!searches) return null;
  return {
    headline: `${domain} shows up in Google for ${n(searches)} ${searches === 1 ? "search" : "searches"}`,
    rows: m.traffic === null ? [] : [{ label: "Visits a month from Google, estimated", value: n(m.traffic), status: "info" }],
    next: "Setup reads these before it picks your first topics.",
  };
}

/** The metadata checker's own items, kept to the ones a homepage is judged on. */
const JUDGED = ["Title", "Meta description", "H1 headings", "Open Graph", "Structured data (JSON-LD)", "Indexable"];

export function metadataResult(domain: string, items: readonly KvItem[]): ToolResult {
  const judged = items.filter((i) => JUDGED.includes(i.label));
  const wrong = judged.filter((i) => i.status === "fail" || i.status === "warn");
  wrong.sort((a, b) => Number(b.status === "fail") - Number(a.status === "fail"));
  return {
    headline: wrong.length
      ? `${wrong.length} ${wrong.length === 1 ? "thing" : "things"} to fix in the metadata on ${domain}`
      : `The metadata on ${domain}’s homepage is in good shape`,
    rows: (wrong.length ? wrong : judged).slice(0, 3),
    next: "Every article we write comes with its own title and meta description.",
  };
}

/** A blocked training crawler is worth showing, but it is not a problem: only a search crawler makes the headline. */
export function crawlersResult(domain: string, r: { blocked: readonly string[]; google: boolean; sitemap: boolean }): ToolResult {
  const search = r.blocked.filter((bot) => bot in AI_SEARCH_CRAWLERS);
  return {
    headline: search.length
      ? `${domain}’s robots.txt blocks ${search.length} of ${Object.keys(AI_SEARCH_CRAWLERS).length} AI search crawlers`
      : `${domain}’s robots.txt lets AI search crawlers in`,
    rows: [
      ...(search.length
        ? [{ label: "Blocked", value: nameSearchCrawlers(search), status: "warn" as const }]
        : r.blocked.length
          ? [{ label: "Blocked, but not used for AI search", value: r.blocked.join(", "), status: "info" as const }]
          : []),
      { label: "Google", value: r.google ? "Allowed" : "Blocked", status: r.google ? "pass" : "fail" },
      { label: "Sitemap in robots.txt", value: r.sitemap ? "Listed" : "Not listed", status: r.sitemap ? "pass" : "warn" },
    ],
    next: "Your articles go on this site, so the same rules decide who can read them.",
  };
}
