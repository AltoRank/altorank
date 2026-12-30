/**
 * Agent-readiness checks: can an AI agent actually read this site?
 *
 * TypeScript port of tools/agent-readiness/agent_readiness.py (the Python
 * checker was verified against Cloudflare's isitagentready.com scanner on
 * 2026-08-15 across 272 live account sites). The two must give the same
 * verdict on the same site: change both, and add the site that taught you
 * something to __tests__/both-checkers.test.ts, which runs them side by side.
 *
 * This module is deliberately self-contained — no Supabase, no Next, no
 * imports from @/lib/types — so it lifts into packages/core unchanged when
 * the public repo seeds. The fetcher is injectable for the same reason tests
 * shouldn't need a network.
 *
 * Three lessons from the Python version are load-bearing here; each cost a
 * false finding in production before it was learned:
 *
 * 1. JSON-LD @type collection must recurse. Yoast and most WordPress schema
 *    plugins emit one block shaped {"@context":..., "@graph":[...]}. Reading
 *    only top-level @type reported 32% schema adoption where the truth was 94%.
 * 2. The User-Agent must be browser-shaped (while staying honestly
 *    identified). A bare tool UA gets a WAF challenge or a stripped page from
 *    a good share of real sites, which reads as "no structured data" on sites
 *    that plainly have it.
 * 3. A 5xx or 403 on /robots.txt is "the server refused us", not "you have no
 *    robots.txt". Reporting the second when the first happened is a false
 *    claim about someone's site. The same goes for the sitemap and llms.txt,
 *    and for an answer that comes too late.
 */

import { fetchLenient, isTlsChainError } from "./lenient-fetch";
import { FALLBACK_UA, isDroppedConnection } from "./crawler";
import { isSiteAnswer, noteRefusal, refusalOf, refusing, REFUSED_STATUSES, turnsAway } from "./host-circuit";
import { evaluateRobots, parseRobotsTxt } from "../robots/rfc9309";
import { findTags, jsonLdBlocks, metaMap, stripScripts, titleOf } from "../public-tools/html";
import { AI_CRAWLERS, crawlerVerdict } from "./ai-crawlers";
import { ENTITY_TYPES, SOMEONE_ELSE } from "./entity-types";
import { isHtmlPage } from "./html-utils";

export type ReadinessSeverity = "high" | "medium" | "low";

export type ReadinessCheckId =
  | "robots_reachable"
  | "ai_crawlers_allowed"
  | "sitemap"
  | "structured_data"
  | "entity_schema"
  | "machine_readable"
  | "title_meta"
  | "single_h1"
  | "content_signals";

export interface ReadinessFinding {
  check: ReadinessCheckId;
  passed: boolean;
  severity: ReadinessSeverity;
  detail: string;
  /**
   * The server's answer did not let us decide (lesson 3). The check is then
   * neither passed nor failed and stays out of the score; `passed` is false
   * because nothing was seen to pass. Lists of what failed must leave it out:
   * `sortFindings` in readiness-findings.ts does.
   */
  inconclusive?: boolean;
}

export interface ReadinessResult {
  domain: string;
  findings: ReadinessFinding[];
  /** 0-100, weighted by `CHECK_IMPACT`, over the checks we could decide. Null when they do not support a number (`scoreFindings`), and with an error. */
  score: number | null;
  error?: string;
  /**
   * The run hit its deadline and `findings` holds only the checks that
   * finished. Checks that are missing were never run: they are unknown, not
   * failed, and the score covers only what is present.
   */
  partial?: boolean;
}

/**
 * Thrown by a fetcher to stop the run at a deadline. `runAgentReadiness`
 * catches it and returns whatever findings it has, marked `partial`, rather
 * than letting the checks that never ran read as failures.
 */
export class ReadinessDeadline extends Error {
  constructor() {
    super("readiness checks stopped at their deadline");
    this.name = "ReadinessDeadline";
  }
}

export interface FetchedResource {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** We had just been refused, so this was never requested: `status` repeats that refusal. */
  notRequested?: boolean;
}

export type ResourceFetcher = (url: string) => Promise<FetchedResource>;

// `severity` on each finding is presentation only: consumers use it to order
// and colour findings. What a check is *worth* in the score is CHECK_IMPACT,
// because the two are genuinely different questions — a missing /llms.txt is
// worth saying out loud, and worth almost nothing.

/**
 * Score weight per check, 1-5, anchored to how practitioners rate its effect
 * rather than to how bad the finding looks.
 *
 * Source: Zyppy "Google Ranking Factors Expert Survey 2026", which asked
 * search practitioners to rate each factor's effect on appearing in Google AI
 * answers from -3 to +3. Those ratings are expert opinion, not a measured
 * correlation, so they set the ordering here and not literal coefficients.
 *
 * The ordering it forced, versus what severity alone used to imply:
 *   - AI crawl access is the single strongest factor (+2.20). It was already
 *     weighted top; it now pulls further ahead.
 *   - Structured data is near the bottom (+0.80), and /llms.txt is
 *     indistinguishable from zero (+0.05). Under pure severity weighting the
 *     two schema checks plus llms.txt were 8 of 18 points — 44% of the score
 *     rode on the survey's three weakest factors.
 *   - Extractable structure (+1.69) and answer prominence (+1.65) are strong,
 *     and were pinned at 1 point each as `low`.
 *
 * entity_schema stays above nothing but below crawl access on purpose: the
 * factor that scores +2.08 is brand/entity prominence in LLM memory, which
 * Organization markup is a weak proxy for, not a cause of.
 */
export const CHECK_IMPACT: Readonly<Record<ReadinessCheckId, number>> = {
  ai_crawlers_allowed: 5, // +2.20 AI crawl access & snippet eligibility
  robots_reachable: 3, // the gate the above is read through
  sitemap: 3, // discovery; feeds crawl access
  title_meta: 3, // +1.65 answer prominence
  single_h1: 3, // +1.69 extractable content structure
  structured_data: 2, // +0.80 structured data
  entity_schema: 2, // +0.80 as markup; entity prominence is not markup
  machine_readable: 1, // +0.05 llms.txt file
  content_signals: 1, // not surveyed; emerging proposal
};

// Lesson 2: browser-shaped but honestly identified.
const USER_AGENT =
  "Mozilla/5.0 (compatible; AltoRank-AgentReadiness/1.0; " +
  "+https://altorank.co; site readiness audit)";

export const FETCH_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 1_500_000;

/** Default fetcher. Never throws; unreachable is {status: 0}. */
export const defaultFetcher: ResourceFetcher = (url) => fetchResource(url);

/**
 * `defaultFetcher` that keeps every response, so the caller can hand the
 * homepage to the crawl and robots.txt and the sitemap to URL discovery
 * instead of fetching each of them again. Against a host that rate-bans after
 * ten requests (packhub.io), those repeats were the difference between a
 * first look and "too little readable text".
 */
export function recordingFetcher(timeoutMs?: number): ResourceFetcher & { resources: Map<string, FetchedResource> } {
  const resources = new Map<string, FetchedResource>();
  const f = (async (url: string) => {
    const hit = resources.get(url);
    if (hit) return hit;
    const r = await fetchResource(url, timeoutMs);
    resources.set(url, r);
    return r;
  }) as ResourceFetcher & { resources: Map<string, FetchedResource> };
  f.resources = resources;
  return f;
}

/**
 * One GET with the checker's User-Agent and a caller-chosen timeout. Never
 * throws; unreachable (or timed out) is {status: 0}. Split from
 * `defaultFetcher` so a caller with an overall deadline can hand each fetch
 * only the time that is left.
 */
export async function fetchResource(
  url: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<FetchedResource> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // A host that has refused this run is not asked again (host-circuit.ts):
    // the readiness check has four resources to fetch and every one of them
    // would keep a sliding-window ban alive.
    if (refusing(url)) return { status: 403, headers: {}, body: "", notRequested: true };
    const ask = (address: string, agent: string) =>
      fetch(address, { signal: controller.signal, headers: { "User-Agent": agent, Accept: "*/*" }, redirect: "follow" });
    // A connection dropped instead of answered is the same bot rule as a 403
    // (isDroppedConnection): the one more try below, made here.
    let res = await ask(url, USER_AGENT).catch((err: unknown) => {
      if (isDroppedConnection(err)) return ask(url, FALLBACK_UA);
      throw err;
    });
    // One more try the way the wizard's reader asks - once. Refused again: a
    // bot check, a rate limit or a refused homepage is the host's rule, and the
    // run goes quiet on it. A plain 403 for one file is only about that file as
    // long as the homepage answers: storage such as S3 gives it for files that
    // do not exist, and closing the host on it left the crawl of such a site
    // with one page.
    if (turnsAway(res)) {
      // Read before anything else is asked: a request that then takes the rest
      // of the time must not turn this refusal into "did not answer".
      const refusal = new Response(await res.text(), { status: res.status, headers: res.headers });
      const again = await ask(url, FALLBACK_UA).catch(() => refusal);
      const homepage = new URL("/", url).href;
      // A 404 to the second name is the site's answer too: there is no such file.
      const answered = isSiteAnswer(again.status);
      res = answered ? again : refusal;
      if (!answered) {
        const settled = new URL(url).href === homepage || refusalOf(refusal, again) !== "refused";
        const home = settled ? refusal : await ask(homepage, USER_AGENT).catch(() => refusal);
        if (turnsAway(home)) noteRefusal(url, Date.now(), refusalOf(refusal, again, home));
      }
    }
    const body = (await res.text()).slice(0, MAX_BODY_BYTES);
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return { status: res.status, headers, body };
  } catch (err) {
    // A chain Node cannot verify is not "unreachable". Read it anyway and
    // let the checks see the real robots.txt and homepage; the incomplete
    // chain is reported by the crawl audit, which sees the same flag.
    if (isTlsChainError(err)) {
      try {
        const r = await fetchLenient(url, { userAgent: USER_AGENT, timeoutMs, maxBytes: MAX_BODY_BYTES });
        return { status: r.status, headers: r.headers, body: r.body };
      } catch {
        return { status: 0, headers: {}, body: "" };
      }
    }
    return { status: 0, headers: {}, body: "" };
  } finally {
    clearTimeout(timeout);
    controller.abort(); // lets go of an answer nobody read
  }
};

// ── robots.txt ────────────────────────────────────────────────────────────────

/**
 * Which of the given bots may not fetch the homepage.
 *
 * RFC 9309 via `lib/robots/rfc9309.ts`: a group applies to a bot only when it
 * names the bot's product token exactly, so `User-agent: Applebot` says
 * nothing about Applebot-Extended and `User-agent: Google` nothing about
 * Google-Extended. Full path semantics apply to "/" (longest match wins,
 * Allow wins a tie), so `Allow: /$` carves the homepage out of `Disallow: /`.
 * `tools/agent-readiness/agent_readiness.py` mirrors this; change both.
 */
export function blockedCrawlers(
  robotsBody: string,
  bots: readonly string[] = AI_CRAWLERS,
): string[] {
  const parsed = parseRobotsTxt(robotsBody);
  return bots.filter((bot) => !evaluateRobots(parsed, bot, "/").allowed);
}

// ── JSON-LD ───────────────────────────────────────────────────────────────────

/** Every @type in the page's JSON-LD blocks, however deeply nested (lesson 1), except under the properties in `skip`. */
export function collectJsonLdTypes(html: string, skip?: ReadonlySet<string>): string[] {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const t = record["@type"];
    if (Array.isArray(t)) found.push(...t.map(String));
    else if (t) found.push(String(t));
    for (const [property, value] of Object.entries(record)) {
      if (typeof value === "object" && value !== null && !skip?.has(property)) walk(value);
    }
  };

  for (const block of jsonLdBlocks(html)) {
    try {
      walk(JSON.parse(block));
    } catch {
      // Malformed JSON-LD contributes nothing rather than failing the run.
    }
  }
  return found;
}

/** The types in the page's JSON-LD that say which business the site belongs to. */
export function siteEntityTypes(html: string): string[] {
  return [...new Set(collectJsonLdTypes(html, SOMEONE_ELSE))].filter((t) => ENTITY_TYPES.has(t));
}

// ── the run ───────────────────────────────────────────────────────────────────

/**
 * Impact-weighted 0-100 (see `CHECK_IMPACT`) over the findings we could decide.
 *
 * Null when they do not support a number: nobody knows whether AI crawlers may
 * read the site, or most of the points are undecided. A server that refused us
 * every file but the homepage scored 100/100 on four checks of nine.
 */
export function scoreFindings(findings: ReadinessFinding[]): number | null {
  const worth = (checks: ReadinessCheckId[]) => checks.reduce((sum, check) => sum + CHECK_IMPACT[check], 0);
  const known = findings.filter((f) => !f.inconclusive);
  const checks = known.map((f) => f.check);
  const total = worth(checks);
  const all = worth(Object.keys(CHECK_IMPACT) as ReadinessCheckId[]);
  if (!checks.includes("ai_crawlers_allowed") || 2 * total < all) return null;
  return Math.round((100 * worth(known.filter((f) => f.passed).map((f) => f.check))) / total);
}

/** The file itself came back, and not a bot check's waiting page. */
export const answered = (r: FetchedResource) => r.status >= 200 && r.status < 300 && !REFUSED_STATUSES.has(r.status);

/**
 * Why `path` could not be read, or null when the answer settles it. A 404 or
 * a 410 does: there is no such file. A refusal, a server error or no answer in
 * time says nothing about the site (lesson 3).
 */
function unreadable(path: string, r: FetchedResource): string | null {
  if (answered(r) || r.status === 404 || r.status === 410) return null;
  if (r.notRequested) return `${path} was not requested after the server refused us, not conclusive`;
  return r.status === 0 ? `${path} did not answer, not conclusive` : `server returned ${r.status} for ${path}, not conclusive`;
}

/**
 * Run all nine checks against a domain.
 *
 * Network access is confined to the injected fetcher: homepage, /robots.txt,
 * /sitemap.xml, /llms.txt. Public site configuration only — nothing here reads
 * content beyond the homepage or touches anything personal.
 */
export async function runAgentReadiness(
  rawDomain: string,
  fetcher: ResourceFetcher = defaultFetcher,
): Promise<ReadinessResult> {
  const domain = rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  const findings: ReadinessFinding[] = [];
  try {
    return await runChecks(domain, fetcher, findings);
  } catch (err) {
    if (!(err instanceof ReadinessDeadline)) throw err;
    // Whatever finished is reported; whatever did not is absent, not failed.
    return {
      domain,
      findings,
      score: scoreFindings(findings),
      partial: true,
      ...(findings.length ? {} : { error: "the site did not answer before the deadline" }),
    };
  }
}

async function runChecks(
  domain: string,
  fetcher: ResourceFetcher,
  findings: ReadinessFinding[],
): Promise<ReadinessResult> {
  const base = `https://${domain}`;

  const home = await fetcher(`${base}/`);
  if (home.status === 0) {
    return { domain, findings, score: null, error: "unreachable over https" };
  }
  if (home.notRequested) {
    return { domain, findings, score: null, error: "the server had just refused us, so the homepage was not requested again" };
  }
  if (home.status >= 400 || REFUSED_STATUSES.has(home.status)) {
    return { domain, findings, score: null, error: `homepage returned ${home.status}` };
  }

  // One refused file and the others are not asked for: on a host that counts
  // requests, each one more keeps the ban going (host-circuit.ts).
  let refused = false;
  const file = async (path: string): Promise<FetchedResource> => {
    if (refused) return { status: 403, headers: {}, body: "", notRequested: true };
    const r = await fetcher(`${base}${path}`);
    refused = turnsAway({ status: r.status, headers: new Headers(r.headers) });
    return r;
  };

  // 1. robots.txt reachable (lesson 3: refused !== absent). A web page is not
  // one: a site that answers every address with its homepage has no robots.txt.
  const robots = await file("/robots.txt");
  const robotsOk = answered(robots) && robots.body.trim() !== "" && !isHtmlPage(robots.body);
  const robotsUnread = unreadable("/robots.txt", robots);
  // The checks below that read the file read this, so an error page or a
  // homepage in its place says nothing about crawlers, sitemaps or signals.
  const robotsBody = robotsOk ? robots.body : "";
  findings.push({
    check: "robots_reachable",
    passed: robotsOk,
    severity: "medium",
    detail: robotsOk ? "robots.txt found" : (robotsUnread ?? "no robots.txt, crawlers get no guidance"),
    ...(robotsUnread ? { inconclusive: true } : {}),
  });

  // 2. AI search crawlers allowed — the finding that opens conversations. Only
  // a crawler that AI answers depend on can fail it; a blocked training
  // crawler is reported and passes (ai-crawlers.ts). With no robots.txt
  // nothing is blocked, which is a pass when the file is absent and an unknown
  // when the server refused to show it to us.
  const { passed, detail } = crawlerVerdict(blockedCrawlers(robotsBody));
  findings.push({
    check: "ai_crawlers_allowed",
    passed: passed && !robotsUnread,
    severity: "high",
    detail: robotsUnread ? "robots.txt could not be read, so crawler rules are unknown" : detail,
    ...(robotsUnread ? { inconclusive: true } : {}),
  });

  // 3. sitemap declared or discoverable. Not finding one at the usual address
  // settles it only when robots.txt, which may name another, was read too.
  const declared = parseRobotsTxt(robotsBody).sitemaps.length;
  let sitemapOk = declared > 0;
  let sitemapUnread: string | null = null;
  let sitemapDetail = `declared in robots.txt (${declared})`;
  if (!sitemapOk) {
    const probe = await file("/sitemap.xml");
    sitemapOk = answered(probe) && !isHtmlPage(probe.body);
    if (!sitemapOk) {
      sitemapUnread =
        unreadable("/sitemap.xml", probe) ??
        (robotsUnread && "no sitemap found at /sitemap.xml, and robots.txt, which may declare another, could not be read");
    }
    sitemapDetail = sitemapOk ? "/sitemap.xml reachable" : (sitemapUnread ?? "no sitemap declared or at /sitemap.xml");
  }
  findings.push({
    check: "sitemap",
    passed: sitemapOk,
    severity: "medium",
    detail: sitemapDetail,
    ...(sitemapUnread ? { inconclusive: true } : {}),
  });

  // 4 + 5. structured data and entity schema
  const types = collectJsonLdTypes(home.body);
  const uniqueTypes = [...new Set(types)].sort();
  findings.push({
    check: "structured_data",
    passed: types.length > 0,
    severity: "high",
    detail: types.length
      ? `JSON-LD present: ${uniqueTypes.slice(0, 5).join(", ")}`
      : "no JSON-LD on the homepage",
  });
  const hasEntity = siteEntityTypes(home.body).length > 0;
  const elsewhere = uniqueTypes.filter((t) => ENTITY_TYPES.has(t));
  findings.push({
    check: "entity_schema",
    passed: hasEntity,
    severity: "high",
    detail: hasEntity
      ? "Organization-type schema present"
      : elsewhere.length
        ? `no Organization schema for the site itself, only inside other markup (${elsewhere.slice(0, 5).join(", ")})`
        : "no Organization schema on the homepage",
  });

  // 6. machine-readable copy of the content
  //
  // Status alone is not enough. A site that 301s /llms.txt to its homepage
  // returns 200 text/html after the redirect and would pass, which is how
  // cloudflare.com and agenziabrand.it were recorded as having an llms.txt they
  // do not have. Require a non-HTML body that is not just a redirect landing.
  const llms = await file("/llms.txt");
  const llmsType = (llms.headers["content-type"] ?? "").toLowerCase();
  const llmsBody = llms.body.trimStart();
  const llmsOk = answered(llms) && !llmsType.includes("html") && !llmsBody.startsWith("<") && llmsBody.length > 20;
  const negotiated = (home.headers["content-type"] ?? "").toLowerCase().includes("markdown");
  const llmsUnread = llmsOk || negotiated ? null : unreadable("/llms.txt", llms);
  findings.push({
    check: "machine_readable",
    passed: llmsOk || negotiated,
    severity: "medium",
    detail: llmsOk
      ? "/llms.txt present"
      : negotiated
        ? "serves markdown"
        : (llmsUnread ?? "no /llms.txt or markdown version"),
    ...(llmsUnread ? { inconclusive: true } : {}),
  });

  // 7. title + meta description. Read as the metadata checker reads them, so
  // two of our tools cannot disagree about one page.
  const page = stripScripts(home.body);
  const bothPresent = Boolean(titleOf(page)) && Boolean(metaMap(page).get("description")?.some(Boolean));
  findings.push({
    check: "title_meta",
    passed: bothPresent,
    severity: "low",
    detail: bothPresent
      ? "title and meta description present"
      : "missing title or meta description",
  });

  // 8. single h1
  const h1Count = findTags(page, "h1").length;
  findings.push({
    check: "single_h1",
    passed: h1Count === 1,
    severity: "low",
    detail: h1Count === 1 ? "one h1" : `${h1Count} h1 elements`,
  });

  // 9. content signals (informational; the proposal is young)
  const hasSignal = /^[^\S\r\n]*content-signal\s*:/im.test(robotsBody);
  findings.push({
    check: "content_signals",
    passed: hasSignal,
    severity: "low",
    detail: hasSignal
      ? "content-signal directive present"
      : robotsUnread
        ? "robots.txt could not be read, so content signals are unknown"
        : "no content-signal directive (optional, emerging)",
    ...(robotsUnread ? { inconclusive: true } : {}),
  });

  return { domain, findings, score: scoreFindings(findings) };
}
