// ---------------------------------------------------------------------------
// The pages a site already has
// ---------------------------------------------------------------------------
//
// Everything AltoRank knew about a customer's content, it had written itself.
// A site arriving with 204 published posts looked empty: the internal-link
// resolver found no targets, the first look scored hygiene across whatever the
// homepage linked to, and the refresh queue could only see our own drafts.
//
// This reads their sitemap, fetches each page, extracts the body, and scores
// it with the same three scorers a generated draft gets. Two deliberate
// choices:
//
//   Sitemap, not a crawl. domain-analysis walks links breadth-first to depth 2
//   and on fitsuite.co reached 2 of 204 posts, because a paginated blog index
//   hides everything past the first page. A sitemap is the site telling us
//   what it has.
//
//   Our own fetch, not the On-Page API. Both were measured on 2026-09-04.
//   `content_parsing` returns clean text blocks and costs $0.00015 a page, but
//   it returns TEXT: the anchors are gone, and links are the whole point here.
//   A plain GET plus `extractMainContent` returned `source=main`,
//   `heuristic=false` and all 31 anchors intact, for nothing. The fetch is
//   isolated in `fetchPage` so a JavaScript-rendered site can be switched to
//   On-Page's rendering later without touching anything else.

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  askSite, hostOf, isDroppedConnection, isSiteAnswer, lastWordOf, noteRefusal, refusalKind, refusing, strongest,
  type Refusal, type RefusalKind,
} from "@/lib/audit/host-circuit";
import { CLOSED, folderOf, IN_DOUBT, TurnedAway } from "@/lib/audit/turned-away";
import { extractMainContent } from "@/lib/audit/markdown";
import { decodeEntities, headingText } from "@/lib/audit/html-utils";
import { collectJsonLdTypes } from "@/lib/audit/agent-readiness";
import { scoreArticle } from "./scoring";
import { scoreCitationReadiness } from "./aeo-scoring";
import { auditArticle } from "./article-audit";
import { extractLinks } from "./links";
import { groupByPage, type RankedKeyword } from "./ranked-keywords";
import { fetchInstantPage, type OnPageFacts } from "@/lib/audit/onpage";
import { ARTICLE_SCHEMA, POST_SEGMENTS, extractFetchedPage, type SitePageExtract } from "@/lib/audit/site-extract";
import type { CrawlResult } from "@/lib/audit/crawler";
import { hasDataForSEOCredentials } from "./client";
import { ALLOW_EVERYTHING, isAllowed, loadRobots, type RobotsRules } from "./robots";
import { readWorkspaceLanguage } from "@/lib/i18n/workspace-language";
import { getSiteFile, looksLikePost, prioritiseSiteUrls, readSiteUrls, siteAsk, type SiteUrl } from "./site-urls";
import {
  canonicalOf,
  checkPage,
  countH1,
  countImages,
  duplicateFindings,
  openGraphOf,
  robotsDirectivesOf,
  summarise,
  type RedirectHop,
  type TechFacts,
  type TechFinding,
  type TechSummary,
} from "./tech-audit";

const SITE_PAGES_UPSERT_CHUNK = 10;

/** The crawl read the site but could not store (all of) it. */
export class SitePagesWriteError extends Error {
  constructor(message: string, public readonly storedBefore: number) {
    super(message);
    this.name = "SitePagesWriteError";
  }
}

const UA =
  "Mozilla/5.0 (compatible; AltoRank-Auditor/1.0; +https://altorank.co; site audit)";

/** The User-Agent the crawl sends. The found-on-site check reads the same sites as the same crawler. */
export const CRAWLER_USER_AGENT = UA;

/**
 * Below this a fetched page has no readable body: almost always a shell whose
 * content arrives from JavaScript. A genuinely thin page exists, but scoring
 * one on fifty words says nothing either. The found-on-site check uses the
 * same line to say a site's pages cannot be read without a browser.
 */
export const MIN_READABLE_WORDS = 60;

/**
 * Words in a page's main content (`main`, the longest `article`, or the body
 * without its chrome), counted the one way both the crawl and the
 * found-on-site check count them.
 */
export function mainContentWords(html: string): number {
  return extractMainContent(html).html.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length;
}

/** Bounds, so one site cannot become an hour of fetching. */
export const DEFAULTS = {
  maxPages: 200,
  concurrency: 4,
  timeoutMs: 15_000,
  /** Skip a page whose body is byte-identical to the stored one. */
  skipUnchanged: true,
  /**
   * The whole crawl, wall-clock. Nothing enforced this before: the caller was
   * a cron with 300 seconds to itself and a page cap that fitted inside it.
   * Onboarding shares its 300 seconds with keyword discovery and cannot, so
   * the crawl needs a stop it applies to itself. Whatever has been read when
   * the budget runs out is stored; the rest is left for the nightly cron,
   * which is self-healing by `last_pages_crawl_at`.
   */
  budgetMs: 240_000,
  /** Hops the crawler will follow before giving up on a URL. */
  maxRedirects: 5,
};

/** How the crawler names itself, everywhere. Also the name robots.txt matches. */
export const CRAWLER_NAME = "AltoRank-Auditor";
/** The name it goes by when it is turned away under its own (host-circuit.ts FALLBACK_UA). */
const FALLBACK_NAME = "AltoRankBot";

// Path segments that name a blog (POST_SEGMENTS) and the schema types that
// say "this page is a piece of writing" (ARTICLE_SCHEMA; a page that declares
// one is an article whatever its URL looks like) live in
// lib/audit/site-extract.ts, which needs the same lists to keep a post from
// being read as the contact page. Same blog list `lib/cms/blog-url.ts`
// reasons over.

/** Two-letter locale segments, so /blog/de reads as a section, not a post. */
const LOCALE_SEGMENT = /^[a-z]{2}(-[a-z]{2})?$/i;

/** Pages that are never content: feeds, assets, and the index pages themselves. */
export const NOT_CONTENT =
  /\.(xml|json|txt|rss|atom|pdf|jpg|jpeg|png|gif|svg|webp|ico|css|js|zip)(\?|$)/i;

export type PageType = "article" | "listing" | "page";

export interface SitePage {
  url: string;
  path: string;
  page_type: PageType;
  content_hash: string | null;
  title: string | null;
  meta_description: string | null;
  h1: string | null;
  word_count: number | null;
  keyword: string | null;
  keyword_source: "ranked" | "heading" | null;
  position: number | null;
  seo_score: number | null;
  seo_checks: unknown;
  aeo_score: number | null;
  aeo_checks: unknown;
  audit: unknown;
  internal_links: number | null;
  external_links: number | null;
  published_at: string | null;
  modified_at: string | null;
  schema_types: string[] | null;
  status: number;
  error: string | null;
  /**
   * Set when our own fetch read nothing and DataForSEO's browser was used
   * instead. Those pages have facts but no scores: the API returns counts and
   * checks, not markup, and the scorers need to see headings and anchors.
   */
  rendered_by?: "dataforseo" | null;
  /** DataForSEO's own 0-100 score, only on a rendered page. */
  onpage_score?: number | null;
  /**
   * What is mechanically wrong with the page (migration 078). Null means
   * nobody has checked; `[]` means checked and clean, and the two must stay
   * distinguishable or an unchecked site reads as a perfect one.
   */
  tech_findings?: TechFinding[] | null;
  /** `tech_findings.length`, so the dashboard can sort and count in SQL. */
  tech_issue_count?: number | null;
  tech_checked_at?: string | null;
  /**
   * What the page says about the business, when it is the home, services,
   * portfolio, about, contact or pricing page (migration 095). The writer's
   * site facts are built from it (lib/content/site-facts.ts).
   *
   *   an extract  read from a 2xx HTML body just now
   *   null        read just now and not such a page, or definitively gone
   *               (404/410)
   *   undefined   this crawl did not read the page's HTML - it timed out,
   *               was refused or rate-limited, answered 5xx, or was read
   *               through the render service - so the stored extract is
   *               left as it is
   *
   * So a non-null extract always means: the last definitive answer for this
   * page was a 2xx, and this is what it said. One 429 in a nightly run no
   * longer erases a business page from what the writer knows.
   */
  extract?: SitePageExtract | null;
}

export interface CrawlSummary {
  discovered: number;
  fetched: number;
  failed: number;
  skipped: number;
  pages: SitePage[];
  /**
   * The technical assessment over the pages this run read, or null when the
   * crawl was not asked for one.
   */
  tech: TechSummary | null;
  /** URLs robots.txt told us not to fetch. Not failures: we did not ask. */
  disallowed: number;
  /**
   * Of the allowed URLs, how many look like posts (./site-urls.ts
   * looksLikePost). Read newest first, so when the cap bites the old posts
   * are the ones left to the nightly pass.
   */
  postsDiscovered?: number;
  /** Where the URL list came from: the sitemap, or the feed or blog index of a site without one. */
  discoveredFrom?: "sitemap" | "feed" | "blog_index" | "none";
  /** True when the budget or the page cap stopped the crawl short. */
  truncated: boolean;
  /** Set when robots.txt itself refused us the site. */
  robotsBlocked: boolean;
  /** The pages `pages` leaves out because we were turned away, by who did it. */
  leftOut?: LeftOut[];
}

/** Cart, checkout, account and login, in seven languages: sites close those to readers on purpose. */
const CLOSED_ON_PURPOSE = new RegExp(`/(${[
  "cart|basket|warenkorb|panier|carrello|carrito|carrinho|winkelwagen",
  "checkout|kasse|commande|cassa|finalizar-compra|afrekenen",
  "(my-|mio-)?account|mein-konto|mon-compte|mi-cuenta|minha-conta|mijn-account",
  "log-?in|sign-?in|register|anmelden|connexion|accedi|iniciar-sesion|entrar|inloggen",
].join("|")})(\\.\\w+)?(/|$)`, "i");

/** Pages we were turned away from: refused, or not asked for any more after that. */
export interface LeftOut {
  /** The folder ("/blog") or the other host ("docs.acme.example") that did it; null for single pages and for the site as a whole. */
  who: string | null;
  kind: RefusalKind;
  refused: number;
  /** All of them. None, when we were turned away before we knew of any page. */
  pages: number;
  /** Set when all of them are pages that sites close on purpose. */
  onPurpose?: boolean;
}

// ── Discovery ───────────────────────────────────────────────────────────────
//
// The walk itself lives in ./site-urls.ts, shared with every other reader of
// the sitemap and, inside an onboarding run, sharing its fetches with them.

export function locsIn(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) =>
    decodeEntities(m[1]),
  );
}

/**
 * Every page URL the site declares, from robots.txt to sitemap to sitemap
 * index (an index of indexes is followed too, post sitemaps first).
 *
 * `deadline` is a wall-clock stop, in `Date.now()` terms, and it is not
 * optional in practice: this walk is sequential and every fetch in it is
 * bounded only by `timeoutMs`. One Yoast-style `sitemap_index.xml` on a slow
 * host is up to 20 child sitemaps at 10 s each, times up to three roots -
 * about 210 seconds before a single page has been fetched. `syncSitePages`
 * used to compute its budget and then consult it only inside the page loop,
 * so all of that ran outside it, on an onboarding worker with 300 seconds
 * that had already spent 61-174 s in `analyseDomain`. Past 300 s Vercel kills
 * the invocation, the `onboarding_runs` row stays `running`, and the progress
 * screen polls forever - the exact failure the poll-based rewrite removed.
 *
 * Out of time returns what has been found so far rather than throwing: a
 * partial sitemap is a partial crawl, which is the outcome the page loop's
 * own deadline already produces and which `truncated` already describes. The
 * nightly cron/site-pages picks up the rest.
 *
 * The sitemap only: a caller judging which pages are the site's own
 * (domain-analysis) must not mistake a feed's ten newest posts for the site.
 * `syncSitePages` reads the feed and blog index fallbacks through
 * `readSiteUrls` itself.
 */
export async function discoverUrls(
  domain: string,
  opts: { timeoutMs?: number; maxUrls?: number; declaredSitemaps?: string[]; bodies?: ReadonlyMap<string, string>; deadline?: number } = {},
): Promise<string[]> {
  const read = await readSiteUrls(domain, {
    timeoutMs: opts.timeoutMs ?? DEFAULTS.timeoutMs,
    maxUrls: opts.maxUrls ?? 5000,
    declaredSitemaps: opts.declaredSitemaps,
    bodies: opts.bodies,
    deadline: opts.deadline,
    fallback: false,
  });
  return read.urls.map((u) => u.url).filter((u) => !NOT_CONTENT.test(u));
}

/**
 * Posts first, newest first, then everything else.
 *
 * A blog post is what a draft wants to link to and what the refresh queue is
 * about; a pricing page is a valid link target but rarely the interesting one.
 * When the cap bites, it should bite the marketing pages - and among the
 * posts, the old ones: the newest say what the site writes about now.
 */
export function prioritise(urls: Array<string | SiteUrl>, maxPages: number): string[] {
  const entries = urls.map((u) => (typeof u === "string" ? { url: u, lastmod: null, fromPostList: false } : u));
  return prioritiseSiteUrls(entries, maxPages).map((e) => e.url);
}

// ── One page ────────────────────────────────────────────────────────────────

function metaContent(html: string, names: string[]): string | null {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)["']|` +
        `<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${name}["']`,
      "i",
    );
    const m = html.match(re);
    const v = (m?.[1] ?? m?.[2] ?? "").trim();
    if (v) return decodeEntities(v);
  }
  return null;
}

function isoOrNull(value: string | null): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function textOf(html: string, tag: string): string | null {
  const m = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? headingText(m[1]) || null : null;
}

/**
 * Function words, in the languages this product writes. Dropped from a guessed
 * keyword because nobody searches them and they push the real terms past the
 * length cap.
 */
const STOPWORDS = new Set([
  // en
  "the", "a", "an", "of", "for", "to", "in", "on", "and", "or", "with", "your",
  "how", "what", "why", "best", "guide", "vs",
  // it
  "il", "lo", "la", "i", "gli", "le", "un", "uno", "una", "di", "del", "della",
  "dei", "delle", "per", "con", "da", "in", "su", "e", "o", "che", "come",
  "quali", "cosa", "migliori", "guida", "tuo", "tua",
  // es / fr / de, lightly
  "el", "los", "las", "de", "para", "con", "y", "les", "des", "pour", "avec",
  "der", "die", "das", "und", "fur", "mit",
]);

function brandWords(domain: string): Set<string> {
  return new Set(domain.toLowerCase().replace(/^www\./, "").split(".")[0].split(/[-_]/));
}

function usableWords(words: string[], brand: Set<string>): string[] {
  return words.filter((w) => w.length > 1 && !brand.has(w) && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

/**
 * Every word of a page's slug that could be part of a search: function and
 * framing words ("how", "best", "guida"), numbers and the brand dropped, in
 * the slug's order. `keywordForPage` keeps the first three; the planner's
 * "already covered" check (lib/seo/recommendations.ts) compares all of them.
 */
export function pageSlugWords(path: string, domain: string): string[] {
  let last = path.split("/").filter(Boolean).pop() ?? "";
  try {
    last = decodeURIComponent(last);
  } catch { /* keep it as written */ }
  return usableWords(last.toLowerCase().replace(/\.(html?|php|aspx?)$/, "").split(/[-_+]+/), brandWords(domain));
}

/**
 * The term a page appears to target, when the SERP has not told us.
 *
 * From the slug rather than the H1. A slug is already the keyword, written by
 * whoever published the page: "app-personal-trainer". An H1 is a headline,
 * "Le 5 Funzionalità Essenziali di un'App per Personal Trainer", and scoring
 * against that made three checks unpassable by construction - a full headline
 * will not appear inside its own H2, its own opening sentence, or a 155-char
 * meta description. Measured on fitsuite.co 2026-09-04: 38 of 40 pages
 * "failed" the meta-description check purely because of this.
 *
 * Three words, not five. A slug is often the whole descriptive title
 * ("coaching-powerlifting-programmazione-federazione") and a real target term
 * is two or three words; the extra words only make an exact-match test less
 * likely to mean anything.
 *
 * The H1 remains the fallback for a page whose slug carries no words, like a
 * dated or numeric permalink.
 */
export function keywordForPage(
  path: string,
  h1: string | null,
  domain: string,
): string | null {
  const brand = brandWords(domain);
  const usable = (words: string[]) => usableWords(words, brand).slice(0, 3);

  const slugWords = pageSlugWords(path, domain).slice(0, 3);
  if (slugWords.length >= 2) return slugWords.join(" ");

  if (!h1) return slugWords.length ? slugWords.join(" ") : null;
  const headWords = usable(
    h1
      .toLowerCase()
      .replace(/[|–—:].*$/, "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/),
  );
  return headWords.length ? headWords.join(" ") : null;
}

/**
 * What kind of page this is.
 *
 * The question that matters is "is this a piece of writing, or the index that
 * lists the writing", because only the first can be scored or linked to
 * meaningfully. Three signals, in order of how much they know:
 *
 *   1. the page's own schema. Article/BlogPosting is the site saying so.
 *   2. a published date. Indexes do not have one; posts almost always do.
 *   3. the shape of the path. A last segment that is a section name
 *      ("/blog"), a locale ("/blog/de") or a page number ("/blog/page/2") is
 *      an index. Anything with a slug on the end is not.
 *
 * Defaults to "page" rather than "article": a pricing page is not writing
 * either, and scoring it against a guessed keyword produces the same
 * unactionable noise the indexes did.
 */
export function classifyPageType(
  path: string,
  opts: { schemaTypes?: string[] | null; publishedAt?: string | null } = {},
): PageType {
  if ((opts.schemaTypes ?? []).some((t) => ARTICLE_SCHEMA.test(t))) return "article";

  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  const isSectionRoot =
    segments.length === 0 ||
    POST_SEGMENTS.test(`/${last}/`) ||
    LOCALE_SEGMENT.test(last) ||
    /^\d+$/.test(last) ||
    last === "page";
  if (isSectionRoot) return "listing";

  if (opts.publishedAt) return "article";
  // Under a blog directory with a slug of its own: a post whose markup simply
  // says nothing about itself.
  return POST_SEGMENTS.test(path) ? "article" : "page";
}

/** One response, plus how many hops it took to get there. */
interface FetchedPage {
  status: number;
  finalUrl: string;
  redirects: RedirectHop[];
  headers: Record<string, string>;
  body: string;
  tlsUnverified: boolean;
}

/**
 * Fetch a page, following redirects by hand.
 *
 * `fetch()` follows them itself and reports only `redirected: boolean`, which
 * cannot tell "your sitemap lists the http:// URL" from "four hops through a
 * legacy path structure" - and those are different findings with different
 * fixes. So: `redirect: "manual"`, one hop at a time, each hop re-entering
 * `fetchSite` and therefore re-running `assertPublicUrl`, which is what stops
 * a public site from bouncing the crawler onto a private address.
 *
 * The TLS-lenient fallback inside `fetchSite` follows redirects internally, so
 * a page read that way reports no hops. That is stated rather than guessed:
 * `tlsUnverified` is on the result and is a finding of its own.
 *
 * Each hop is asked for the way every reader of a site asks (host-circuit.ts
 * askSite): turned away, once more as AltoRankBot.
 */
async function fetchChain(
  url: string,
  opts: { timeoutMs: number; maxRedirects?: number } & Pick<PageContext, "asBot" | "closed" | "onRefused">,
): Promise<FetchedPage> {
  const max = opts.maxRedirects ?? DEFAULTS.maxRedirects;
  const redirects: RedirectHop[] = [];
  let current = url;

  for (let hop = 0; ; hop++) {
    // A redirect into somewhere that has refused this run: not asked again.
    if (refusing(current) || opts.closed?.(current)) {
      opts.onRefused?.({ at: current, kind: refusalKind(current) ?? "refused" });
      return { status: 403, finalUrl: current, redirects, headers: {}, body: "", tlsUnverified: false };
    }
    const { res, refused } = await askSite(current, UA, siteAsk(opts.timeoutMs, "manual"), { asBot: opts.asBot?.(current) }).catch((err) => {
      if (isDroppedConnection(err)) opts.onRefused?.({ at: current, kind: "dropped" });
      throw err;
    });
    if (refused) opts.onRefused?.(refused);
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location && hop < max) {
      const next = new URL(location, current).toString();
      redirects.push({ status: res.status, from: current, to: next });
      // Read and discard the body so the socket is released before the next hop.
      await res.text().catch(() => "");
      current = next;
      continue;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return {
      status: res.status,
      finalUrl: current,
      redirects,
      headers,
      body: res.ok && (headers["content-type"] ?? "").includes("text/html") ? await res.text() : "",
      tlsUnverified: headers["x-altorank-tls-unverified"] === "1",
    };
  }
}

export interface PageContext {
  domain: string;
  /**
   * Pay for a browser when our own fetch returns nothing usable.
   *
   * Off by default and deliberately so: rendering costs $0.0051 a page
   * against $0.00015 unrendered and nothing for a plain GET, so 204 pages
   * would be $1.04 instead of free. It earns that only on a site we cannot
   * read at all, where the alternative is an empty first look.
   */
  renderFallback?: boolean;
  /** Best-positioned ranked keyword per pathname, when the SERP told us. */
  rankedByPath?: Map<string, { keyword: string; position: number | null }>;
  timeoutMs?: number;
  /**
   * Run the technical checks and store their findings on the row. Off by
   * default so nothing that already calls `crawlPage` changes shape without
   * asking; `syncSitePages` turns it on for the assessment.
   */
  techChecks?: boolean;
  /**
   * `workspaces.language`: the scores and the audit read the page with its
   * rules. `syncSitePages` looks it up.
   */
  language?: string | null;
  /** Whether robots.txt lets AltoRankBot ask for this address too. Yes when left out. */
  asBot?: (url: string) => boolean;
  /** Whether this run has given up on this address, so that no redirect is followed there. */
  closed?: (url: string) => boolean;
  /** Told when we were turned away, from the page or from where it redirects to. */
  onRefused?: (refusal: Refusal) => void;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/\/$/, "") || "/";
  } catch {
    return url;
  }
}

/** Fetch one page, extract its body, and score it. Never throws. */
export async function crawlPage(url: string, ctx: PageContext): Promise<SitePage> {
  const path = pathOf(url);

  const base: SitePage = {
    url, path, page_type: classifyPageType(path), content_hash: null, title: null, meta_description: null, h1: null,
    word_count: null, keyword: null, keyword_source: null, position: null,
    seo_score: null, seo_checks: null, aeo_score: null, aeo_checks: null, audit: null,
    internal_links: null, external_links: null, published_at: null, modified_at: null,
    schema_types: null, status: 0, error: null,
  };

  // A page nothing could be established about still carries the one finding
  // that can be: it did not load. The checks refuse to say more (see
  // `checkPage`), so a 404 reports as a 404 rather than as five missing tags.
  //
  // Its extract: gone (404/410) is gone, and clears it. Anything else - no
  // answer, a refusal, a rate limit, a 5xx - says nothing about what the page
  // says, so the key is left out and the stored extract stands (see
  // `SitePage.extract`).
  const failure = (status: number, error: string): SitePage => {
    const gone = status === 404 || status === 410 ? { extract: null } : {};
    return ctx.techChecks
      ? {
          ...base,
          ...gone,
          status,
          error,
          tech_findings: checkPage(emptyFacts(url, path, status)),
          tech_issue_count: 1,
          tech_checked_at: new Date().toISOString(),
        }
      : { ...base, ...gone, status, error };
  };

  let fetched: FetchedPage;
  try {
    fetched = await fetchChain(url, { ...ctx, timeoutMs: ctx.timeoutMs ?? DEFAULTS.timeoutMs });
  } catch (err) {
    const e = err as { name?: string; cause?: { code?: string }; message?: string };
    return failure(
      0,
      e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "timed out"
        : e?.cause?.code ?? e?.message ?? "fetch failed",
    );
  }
  const status = fetched.status;
  if (status < 200 || status >= 400) return failure(status, `HTTP ${status}`);
  if (!(fetched.headers["content-type"] ?? "").includes("text/html")) {
    // Answered, and not a page about the business.
    return { ...base, status, error: "not HTML", extract: null };
  }
  const html = fetched.body;

  // `main` or the longest `article`, falling back to body-minus-chrome. The
  // whole page would score the nav and footer as part of the article.
  const main = extractMainContent(html);
  const body = main.html;

  // A client-rendered page returns its shell: a valid 200 with no words in it.
  // That is the one case worth paying a browser for, and only if the caller
  // has opted in.
  const words = body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length;
  if (words < MIN_READABLE_WORDS && ctx.renderFallback && hasDataForSEOCredentials()) {
    const rendered = await renderPage(url, path, ctx);
    if (rendered) return rendered;
  }

  const title = metaContent(html, ["og:title"]) ?? textOf(html, "title");
  const h1 = textOf(body, "h1") ?? textOf(html, "h1");
  const metaDescription = metaContent(html, ["description", "og:description"]);

  const schemaTypes = collectJsonLdTypes(html);
  const publishedAt = isoOrNull(metaContent(html, ["article:published_time", "datePublished"]));
  const pageType = classifyPageType(path, { schemaTypes, publishedAt });

  const ranked = ctx.rankedByPath?.get(path);
  // Only writing gets a keyword. An index has no term it is trying to win,
  // and giving it one ("blog") produced a scored page nobody could act on.
  const keyword = pageType === "article" ? ranked?.keyword ?? keywordForPage(path, h1, ctx.domain) : null;
  const keywordSource: SitePage["keyword_source"] = !keyword
    ? null
    : ranked
      ? "ranked"
      : "heading";

  const links = extractLinks(body, ctx.domain);

  // Scoring needs a keyword. With none, store the page as a link target and
  // leave the scores null rather than scoring against an empty string, which
  // would read as a measured zero.
  const seo = keyword ? scoreArticle(body, keyword, { siteDomain: ctx.domain, metaDescription, title, language: ctx.language }) : null;
  const aeo = keyword ? scoreCitationReadiness(body, keyword, { siteDomain: ctx.domain, language: ctx.language }) : null;
  const audit = keyword
    ? auditArticle({
        html: body, keyword, siteDomain: ctx.domain, title, metaDescription, language: ctx.language,
        slug: path.split("/").filter(Boolean).pop() ?? "",
        keywordConfidence: keywordSource === "ranked" ? "known" : "guessed",
        // A published page's hero is in the template, not the body, so the
        // featured-image check would fail every page for a reason nobody can
        // act on from here.
        featuredImageUrl: metaContent(html, ["og:image"]),
      })
    : null;

  const internalLinks = links.filter((l) => l.kind === "internal").length;
  const externalLinks = links.filter((l) => l.kind === "external").length;

  // The technical read. Everything below comes out of the response already in
  // hand - no second fetch, no API - and none of it is an opinion about the
  // writing: counts, lengths, presence, and what the page tells crawlers.
  // `images` and `h1Count` are taken over the whole document rather than the
  // extracted body, because a hero image in the template with no alt is still
  // an image on the page with no alt, and a second H1 in the header is exactly
  // the ambiguity the check is about.
  let techFindings: TechFinding[] | null = null;
  if (ctx.techChecks) {
    const imgs = countImages(html);
    const facts: TechFacts = {
      url,
      finalUrl: fetched.finalUrl,
      status,
      redirects: fetched.redirects,
      tlsUnverified: fetched.tlsUnverified,
      pageType,
      title,
      metaDescription,
      h1Count: countH1(html),
      wordCount: words,
      canonical: canonicalOf(html, fetched.finalUrl),
      robotsDirectives: robotsDirectivesOf(html, fetched.headers),
      images: imgs.total,
      imagesMissingAlt: imgs.missingAlt,
      internalLinks,
      externalLinks,
      jsonLdTypes: schemaTypes,
      openGraph: openGraphOf(html),
    };
    techFindings = checkPage(facts);
  }

  return {
    url, path, page_type: pageType,
    content_hash: createHash("sha256").update(body).digest("hex").slice(0, 32),
    title, meta_description: metaDescription, h1,
    word_count: words,
    keyword, keyword_source: keywordSource, position: ranked?.position ?? null,
    seo_score: seo?.score ?? null, seo_checks: seo?.checks ?? null,
    aeo_score: aeo?.score ?? null, aeo_checks: aeo?.checks ?? null,
    audit: audit ? { verdict: audit.verdict, counts: audit.counts, items: audit.items } : null,
    internal_links: internalLinks,
    external_links: externalLinks,
    published_at: publishedAt,
    modified_at: isoOrNull(metaContent(html, ["article:modified_time", "dateModified"])),
    schema_types: schemaTypes,
    // Read off the response already in hand (lib/audit/site-extract.ts, which
    // also tells a post from a business page) and judged on where the
    // redirects ended. This row is the URL asked for, so a page that ended
    // somewhere else keeps no extract here: the page it ended on is its own
    // row when the sitemap lists it.
    extract: samePageKey(fetched.finalUrl) === samePageKey(url) ? extractFetchedPage(html, url, fetched.finalUrl, { h1, title }) : null,
    status, error: null,
    ...(techFindings
      ? {
          tech_findings: techFindings,
          tech_issue_count: techFindings.length,
          tech_checked_at: new Date().toISOString(),
        }
      : {}),
  };
}

/** The facts of a page that never answered: enough for the one honest finding. */
function emptyFacts(url: string, path: string, status: number): TechFacts {
  return {
    url,
    finalUrl: url,
    status,
    redirects: [],
    tlsUnverified: false,
    pageType: classifyPageType(path),
    title: null,
    metaDescription: null,
    h1Count: 0,
    wordCount: 0,
    canonical: null,
    robotsDirectives: [],
    images: 0,
    imagesMissingAlt: 0,
    internalLinks: 0,
    externalLinks: 0,
    jsonLdTypes: [],
    openGraph: [],
  };
}

// ── The whole site ──────────────────────────────────────────────────────────

export interface SyncOptions {
  maxPages?: number;
  concurrency?: number;
  timeoutMs?: number;
  skipUnchanged?: boolean;
  /** Only URLs matching this substring, for a targeted re-crawl. */
  only?: string;
  onProgress?: (done: number, total: number) => void;
  /**
   * Run the technical checks and store their findings. The crawl is the same
   * either way - same fetches, same parse - so this only decides whether the
   * findings are computed and written.
   */
  techChecks?: boolean;
  /** Wall-clock stop for the whole crawl. See `DEFAULTS.budgetMs`. */
  budgetMs?: number;
  /**
   * Obey robots.txt. On by default and there is no good reason to turn it off
   * outside a test: this crawler visits sites that never asked for it, and a
   * `Disallow` is the one instruction they can leave.
   */
  respectRobots?: boolean;
  /**
   * The site's ranked keywords, when the caller already holds them. A first
   * look reads its pages while the domain analysis is still running, before
   * `domain_audits` has them: without this every page got a keyword guessed
   * from its slug, and the planner's "already covered" check compared topics
   * against those guesses.
   */
  ranked?: RankedKeyword[];
}

/**
 * Discover, fetch, score and store every page of a site.
 *
 * Ranked keywords come from the workspace's last domain analysis rather than a
 * fresh lookup: that call was already paid for, and re-fetching would make a
 * free crawl cost money.
 */
export async function syncSitePages(
  supabase: SupabaseClient,
  workspaceId: string,
  domain: string,
  opts: SyncOptions = {},
): Promise<CrawlSummary> {
  const maxPages = opts.maxPages ?? DEFAULTS.maxPages;
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULTS.concurrency);
  const skipUnchanged = opts.skipUnchanged ?? DEFAULTS.skipUnchanged;
  const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs;
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULTS.budgetMs);
  const techChecks = opts.techChecks ?? false;

  // Ask permission before reading anything. `loadRobots` is handed the same
  // guarded fetch every other request here uses, so a robots.txt on a private
  // address is refused before it leaves.
  const origin = domain.startsWith("http") ? domain : `https://${domain}`;
  // One file, read for both names we may ask under. Status and body both: the
  // RFC's 4xx/5xx split needs the status. Shared with every other reader of
  // robots.txt in an onboarding run (./site-urls.ts withSiteReads).
  let robotsFile: ReturnType<typeof getSiteFile> | undefined;
  const rulesFor = async (name: string): Promise<RobotsRules> =>
    opts.respectRobots === false ? ALLOW_EVERYTHING : loadRobots(origin, name, (u) => (robotsFile ??= getSiteFile(u, timeoutMs)));
  const robots = await rulesFor(CRAWLER_NAME);
  const robotsForBot = await rulesFor(FALLBACK_NAME);

  const read = await readSiteUrls(domain, {
    timeoutMs,
    declaredSitemaps: robots.source === "fetched" ? robots.sitemaps : undefined,
    // The same budget the page loop below obeys. Discovery is the half that
    // runs first and used not to have it: see discoverUrls.
    deadline,
  });
  const all = read.urls.filter((u) => !NOT_CONTENT.test(u.url));
  // Whether the sitemap walk gave up early. Recorded here rather than inferred
  // later, because a discovery that stopped at 8 of 400 URLs then fetches all
  // 8 and would otherwise report a complete crawl of an eight-page site.
  const discoveryTruncated = Date.now() >= deadline;
  const filtered = opts.only ? all.filter((u) => u.url.includes(opts.only!)) : all;
  const allowed = filtered.filter((u) => isAllowed(robots, u.url));
  const disallowed = filtered.length - allowed.length;
  // Everything refused, and there were URLs to refuse: the site said no.
  const robotsBlocked = filtered.length > 0 && allowed.length === 0;
  const postsDiscovered = allowed.filter((u) => looksLikePost(u.url, { fromPostList: u.fromPostList })).length;

  // A `Crawl-delay` is the site asking for space between requests. Honour it
  // by dropping to one worker and pausing, rather than by ignoring it because
  // it is not in the RFC: it is what the site owner wrote down.
  const crawlDelayMs = Math.min((robots.crawlDelaySeconds ?? 0) * 1000, 5_000);
  const workers = crawlDelayMs > 0 ? 1 : concurrency;

  const rankedByPath = opts.ranked?.length ? bestByPage(opts.ranked) : await loadRankedKeywords(supabase, workspaceId);
  const language = await readWorkspaceLanguage(supabase, workspaceId, "site-crawl");

  const { data: existing } = await supabase
    .from("site_pages")
    .select("url, content_hash, tech_checked_at")
    .eq("workspace_id", workspaceId);
  const knownHash = new Map(
    (existing ?? []).map((r) => [r.url as string, r.content_hash as string | null]),
  );

  const tried: SitePage[] = [];
  let skipped = 0;
  let done = 0;

  // A site that turns us away part-way: whose refusal it was, and what to ask
  // for next, is for `TurnedAway` to say. The list goes on past the cap, so
  // that a folder closed to us leaves its places to the rest of the site.
  // A stored hash is a page that has been read.
  const away = new TurnedAway((url) => Boolean(knownHash.get(url)));
  const refusals = new Map<string, Refusal>();
  const listed = prioritiseSiteUrls(allowed, allowed.length);
  /** What the crawl was told a moment ago: those pages count below, asked for again or not. */
  const refusalsBefore = listed.flatMap(({ url }) => {
    const refusal = lastWordOf(url);
    return refusal ? [[url, refusal] as const] : [];
  });
  const queue = [...listed];
  const underWay = new Set<string>();
  /** Readers with nothing to ask for until the next page has come back. */
  const waiting: Array<() => void> = [];
  let asked = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, queue.length) }, async () => {
      // The budget is checked between pages, not inside one: a page already
      // in flight is cheaper to finish than to abandon, and the per-request
      // timeout bounds it anyway.
      while (Date.now() < deadline) {
        const at = away.next(queue, maxPages - asked, [...underWay]);
        if (at < 0 && (!queue.length || asked >= maxPages)) return;
        if (at < 0 && underWay.size) {
          // Closed, going by what we know. A page under way may be answered
          // yet, and then the rest is worth asking for after all.
          await new Promise<void>((wake) => waiting.push(wake));
          continue;
        }
        const read = at < 0 ? away.witness(queue) : null;
        if (at < 0 && !read) return;
        const url = read ?? queue.splice(at, 1)[0].url;
        if (!read) asked++;
        underWay.add(url);
        let refusal = null as Refusal | null;
        const page = await crawlPage(url, {
          domain, rankedByPath, timeoutMs: opts.timeoutMs, techChecks, language,
          asBot: (u) => isAllowed(robotsForBot, u),
          closed: (u) => away.closed(u) !== null,
          onRefused: (r) => { refusal = r; },
        });
        underWay.delete(url);
        refusal = away.told(url, page.status, refusal);
        for (const wake of waiting.splice(0)) wake();
        // A page asked for once more only says whether it still answers.
        if (!read) {
          // Unchanged pages still get their timestamp moved, so a later run can
          // tell "checked and identical" from "never looked at".
          if (skipUnchanged && page.content_hash && knownHash.get(url) === page.content_hash) {
            skipped++;
          }
          tried.push(page);
          if (refusal) refusals.set(url, refusal);
          opts.onProgress?.(++done, Math.min(maxPages, listed.length));
        }
        if (crawlDelayMs > 0 && queue.length && asked < maxPages) await new Promise((r) => setTimeout(r, crawlDelayMs));
      }
    }),
  );

  // "The server returned 403" is a finding about a page when the site went on
  // answering after it, and it was one or two of them. More than that, a bot
  // check, a rate limit, or somebody else's refusal is about us: a first look
  // said "40 checked, 40 with something to fix" about a healthy site that had
  // banned us after eight. Those pages are left out, and counted.
  // The site is the name they typed, and the one that it forwards to.
  const names = [origin, (await robotsFile)?.finalUrl || origin].map(hostOf);
  const own = (url: string) => names.includes(hostOf(url));
  const everyRefusal = new Map([...refusalsBefore, ...refusals]);
  const ownRefusals = [...everyRefusal.values()].filter((r) => own(r.at));
  // The site itself: whoever reads it next in this run leaves it alone.
  if (ownRefusals.some((r) => away.closed(r.at) === "host") && !refusing(origin)) noteRefusal(origin, Date.now(), strongest(ownRefusals.map((r) => r.kind)));
  const itsOwnFault = (page: SitePage, i: number) => {
    const { at, kind } = refusals.get(page.url)!;
    // Nor is a cart or an account at fault: a shop closes those to readers on purpose.
    if (!own(at) || kind === "challenge" || kind === "rate" || ownRefusals.length >= IN_DOUBT || CLOSED_ON_PURPOSE.test(pathOf(page.url))) return false;
    return tried.slice(i).filter((p) => own(p.url) && !refusals.has(p.url) && isSiteAnswer(p.status)).length >= CLOSED;
  };
  const pages = tried.filter((p, i) => !refusals.has(p.url) || itsOwnFault(p, i));

  const stored = new Set(pages.map((p) => p.url));
  const unread = listed.filter((u) => !stored.has(u.url)).map((u) => u.url);
  const partOf = (url: string) => `${hostOf(url)}${folderOf(url)}`;
  /** Who turned us away from a folder. Not the site itself, where its pages redirect to somebody else. */
  const awayFrom = new Map([...everyRefusal].map(([url, { at }]) => [partOf(url), at]));
  /** Folders that answered us. It is not they that turned us away, but some of their pages. */
  const answered = new Set(pages.filter((p) => isSiteAnswer(p.status)).map((p) => partOf(p.url)));
  const parts = new Map<string | null, Array<{ url: string; at: string; kind?: RefusalKind }>>();
  for (const url of unread) {
    const closed = away.closed(url);
    if (!refusals.has(url) && !closed) continue;
    const refusal = everyRefusal.get(url);
    const at = refusal?.at ?? (closed === "folder" ? awayFrom.get(partOf(url)) : null) ?? url;
    const who = !own(at) ? hostOf(at) : away.closed(at) === "folder" && !answered.has(partOf(at)) ? folderOf(at) : null;
    parts.set(who, [...(parts.get(who) ?? []), { url, at, kind: refusal?.kind }]);
  }
  const leftOut = [...parts].map(([who, left]): LeftOut => {
    const kinds = left.flatMap((page) => page.kind ?? []);
    return {
      who,
      kind: new Set(kinds).size === 1 ? kinds[0] : "refused", // what is true of all of them
      refused: kinds.length,
      pages: left.length,
      ...(left.every((page) => [page.url, page.at].some((url) => CLOSED_ON_PURPOSE.test(pathOf(url)))) && { onPurpose: true }),
    };
  });
  // Turned away before there was a page to ask for: "no sitemap" would be the wrong thing to say.
  if (read.refused) leftOut.push({ who: own(read.refused.at) ? null : hostOf(read.refused.at), kind: read.refused.kind, refused: 1, pages: 0 });

  // Duplicates are the one question a single page cannot answer, so they are
  // asked here, over what this run actually read - which is the whole site
  // when it fitted inside the cap and the budget, and a subset otherwise.
  // `truncated` says which, and the surfaces that render this say so too.
  const truncated = discoveryTruncated || unread.length > leftOut.reduce((n, part) => n + part.pages, 0);
  if (techChecks) {
    const dupes = duplicateFindings(
      pages.map((p) => ({ url: p.url, title: p.title, metaDescription: p.meta_description, status: p.status })),
    );
    for (const page of pages) {
      const extra = dupes.get(page.url);
      if (!extra?.length) continue;
      page.tech_findings = [...(page.tech_findings ?? []), ...extra];
      page.tech_issue_count = page.tech_findings.length;
    }
  }

  // One or two pages that give no answer, or a 503, may be down by themselves.
  // From three on it may be the server's bad night, or its limit on us, which nginx
  // answers with a 503: at night, what is known about those pages stands. A 500 is
  // the page's own.
  const down = (p: SitePage) => p.status === 0 || p.status > 500;
  const badNight = skipUnchanged && pages.filter(down).length >= IN_DOUBT;

  // Upsert in chunks: one statement per page would be hundreds of round trips,
  // but 50 rows carrying audit and seo_checks JSON blew PostgREST's 8 s
  // statement_timeout. Ten is well inside it; a failure after some chunks
  // have landed is reported as a write failure so the caller can retry
  // tomorrow instead of marking the site crawled.
  for (let i = 0; i < pages.length; i += SITE_PAGES_UPSERT_CHUNK) {
    // Every row in a statement carries the same keys: PostgREST refuses an
    // array whose objects differ ("All object keys must match"). Rows that
    // leave a column alone go in a statement of their own.
    const statements = new Map<string, Record<string, unknown>[]>();
    for (const page of pages.slice(i, i + SITE_PAGES_UPSERT_CHUNK)) {
      const row = {
        ...columnsToWrite(page, { stored: knownHash.has(page.url), techChecks: techChecks && !(badNight && down(page)) }),
        workspace_id: workspaceId,
        last_crawled_at: new Date().toISOString(),
      };
      const keys = Object.keys(row).sort().join();
      statements.set(keys, [...(statements.get(keys) ?? []), row]);
    }
    for (const rows of statements.values()) {
      const { error } = await supabase
        .from("site_pages")
        .upsert(rows, { onConflict: "workspace_id,url" });
      if (error) throw new SitePagesWriteError(`site_pages upsert: ${error.message}`, i);
    }
  }

  // A finding stands for as long as a night reads its page. Taken out of the
  // sitemap or moved, a page would keep it for ever: nobody would look again.
  // One past the cap may be read again when the order changes, and then it is
  // found again. Only where the whole list was there.
  const ofTonight = new Set([...tried, ...listed.slice(0, maxPages)].map((p) => p.url));
  const whole = techChecks && skipUnchanged && read.source === "sitemap" && !read.truncated && !robotsBlocked && !opts.only;
  const gone = whole ? (existing ?? []).filter((r) => r.tech_checked_at && !ofTonight.has(r.url as string)) : [];
  for (let i = 0; i < gone.length; i += SITE_PAGES_UPSERT_CHUNK) {
    const { error } = await supabase.from("site_pages").upsert(
      gone.slice(i, i + SITE_PAGES_UPSERT_CHUNK).map(({ url }) => ({
        workspace_id: workspaceId, url, path: pathOf(url as string), tech_findings: null, tech_issue_count: null, tech_checked_at: null,
      })),
      { onConflict: "workspace_id,url" },
    );
    if (error) throw new SitePagesWriteError(`site_pages upsert: ${error.message}`, pages.length);
  }

  // The addresses we would have read are the site's all the same. The planner
  // tells from them what the site has written about already, and the nightly
  // check which of its pages is new. A row that is there stays as it is.
  const known = refusals.size ? prioritise(allowed, maxPages).filter((url) => !stored.has(url)) : [];
  if (known.length) {
    const { error } = await supabase
      .from("site_pages")
      .upsert(
        known.map((url) => ({ workspace_id: workspaceId, url, path: pathOf(url), page_type: classifyPageType(pathOf(url)) })),
        { onConflict: "workspace_id,url", ignoreDuplicates: true },
      );
    if (error) throw new SitePagesWriteError(`site_pages upsert: ${error.message}`, pages.length);
  }

  return {
    discovered: all.length,
    postsDiscovered,
    discoveredFrom: read.source,
    fetched: pages.filter((p) => p.status >= 200 && p.status < 400).length,
    failed: pages.filter((p) => p.status === 0 || p.status >= 400).length,
    skipped,
    pages,
    tech: techChecks
      ? summarise(pages.map((p) => ({ findings: p.tech_findings ?? [] })))
      : null,
    disallowed,
    truncated,
    robotsBlocked,
    leftOut,
  };
}

/**
 * The columns one page's row may write.
 *
 * All of them, for a page that was read. A page that was not (refused, timed
 * out, a 5xx) says nothing about itself, only that it did not load, and that
 * is all its row says: the title, the description, the keyword and the scores
 * of the last read stand, as its extract does (`SitePage.extract`). A column
 * is left alone by not naming it; supabase-js writes a named-but-undefined one
 * as null.
 */
function columnsToWrite(page: SitePage, { stored, techChecks }: { stored: boolean; techChecks: boolean }): Record<string, unknown> {
  const tech = {
    tech_findings: page.tech_findings ?? null,
    tech_issue_count: page.tech_issue_count ?? null,
    tech_checked_at: page.tech_checked_at ?? null,
  };
  const { extract, ...facts } = page;
  if (extract === undefined && !page.rendered_by) {
    return {
      url: page.url, path: page.path, status: page.status, error: page.error,
      // Guessed from the address, so only for a page nobody has read yet.
      ...(stored ? {} : { page_type: page.page_type }),
      ...(techChecks ? tech : {}),
    };
  }
  return { ...facts, ...tech, ...(extract === undefined ? {} : { extract }) };
}

/**
 * The best-positioned ranked keyword for each of the site's own pages, from
 * the stored domain analysis. Null when nobody has analysed the domain, which
 * is not the same as the site ranking for nothing.
 */
async function loadRankedKeywords(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Map<string, { keyword: string; position: number | null }>> {
  const out = new Map<string, { keyword: string; position: number | null }>();
  const { data } = await supabase
    .from("domain_audits")
    .select("ranked_keywords")
    .eq("workspace_id", workspaceId)
    .not("ranked_keywords", "is", null)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const ranked = (data?.ranked_keywords as RankedKeyword[] | null) ?? null;
  if (!ranked?.length) return out;
  return bestByPage(ranked);
}

/** Each page's best-positioned ranked keyword. */
function bestByPage(ranked: RankedKeyword[]): Map<string, { keyword: string; position: number | null }> {
  const out = new Map<string, { keyword: string; position: number | null }>();
  for (const [path, kws] of groupByPage(ranked)) {
    const best = kws
      .filter((k) => k.position !== null)
      .sort((a, b) => (a.position ?? 999) - (b.position ?? 999))[0];
    if (best) out.set(path, { keyword: best.keyword, position: best.position });
  }
  return out;
}

/**
 * Recover a page our own fetch could not read, through DataForSEO's browser.
 *
 * Returns facts and no scores, on purpose. `instant_pages` gives counts,
 * headings and 52 checks but not markup, and the SEO and GEO scorers read
 * markup: they need to see whether a table exists, whether a heading is a
 * question, whether a figure sits in a paragraph that links its source.
 * Deriving a score from what is available here would produce a number built
 * on less evidence than every other number in the table, indistinguishable
 * from them. `rendered_by` marks the row so nothing downstream mistakes one
 * for the other.
 */
async function renderPage(
  url: string,
  path: string,
  ctx: PageContext,
): Promise<SitePage | null> {
  let facts: OnPageFacts | null = null;
  try {
    facts = await fetchInstantPage(url, { javascript: true });
  } catch (err) {
    console.warn(`[site-crawl] render failed for ${url}:`, err instanceof Error ? err.message : err);
    return null;
  }
  if (!facts || facts.statusCode >= 400) return null;

  const h1 = facts.h1[0] ?? null;
  return {
    url,
    path,
    page_type: classifyPageType(path),
    content_hash: null,
    title: facts.title,
    meta_description: facts.description,
    h1,
    word_count: facts.wordCount,
    // A keyword still costs nothing to infer, and makes the page a link
    // target. What it does not get is a score against that keyword.
    keyword: keywordForPage(path, h1, ctx.domain),
    keyword_source: "heading",
    position: ctx.rankedByPath?.get(path)?.position ?? null,
    seo_score: null,
    seo_checks: null,
    aeo_score: null,
    aeo_checks: null,
    audit: null,
    internal_links: facts.internalLinks,
    external_links: facts.externalLinks,
    published_at: null,
    modified_at: null,
    schema_types: null,
    status: facts.statusCode,
    error: null,
    // No `extract`: the render service returns counts and headings, not the
    // markup an extract is read from, so the stored one stands.
    rendered_by: "dataforseo",
    onpage_score: facts.onPageScore,
  };
}

// ── Pages reached by following links ────────────────────────────────────────

/** One URL in the form two spellings of the same page share. */
function samePageKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return url.replace(/\/+$/, "").toLowerCase();
  }
}

export interface LinkedPagesOutcome {
  inserted: number;
  /** Existing rows that had no extract and got one. */
  updated: number;
  /** Set when the write failed; the crawl itself is unaffected. */
  error: string | null;
}

/**
 * Keep the business pages the homepage-first crawl reached.
 *
 * `analyseDomain` walks the site's own links from the homepage, and on a
 * hand-built site with no sitemap that walk is the only thing that ever reads
 * the services, portfolio, about and contact pages - which is exactly the
 * site a real signup had on 2026-09-22. Its results were used for the audit
 * and dropped, so `site_pages` stayed empty and the writer knew nothing the
 * crawl had seen.
 *
 * Only pages that answered 2xx and carry an extract (a page with a role, or
 * the home) are kept. A row the sitemap crawl already wrote is never
 * overwritten - it holds scores and findings this walk did not compute - and
 * only has its extract filled when it has none. New rows carry no keyword and
 * no scores, so the link pool, the refresh queue and the technical report,
 * which all filter on those, do not see them.
 *
 * Never throws: this is bookkeeping on the side of a crawl whose own result
 * stands either way.
 */
export async function recordLinkedPages(
  supabase: SupabaseClient,
  workspaceId: string,
  pages: Pick<CrawlResult, "url" | "finalUrl" | "status" | "title" | "metaDescription" | "h1" | "extract">[],
): Promise<LinkedPagesOutcome> {
  // Keyed on where the redirects ended: the extract describes that page
  // (lib/audit/site-extract.ts extractFetchedPage), and a nav link to
  // `/iletisim` that redirects to `/tr/iletisim` is the page at the latter.
  const keep = pages
    .filter((p) => p.status >= 200 && p.status < 300 && p.extract)
    .map((p) => ({ ...p, url: p.finalUrl || p.url }));
  if (!keep.length) return { inserted: 0, updated: 0, error: null };
  try {
    const { data: existing, error: readError } = await supabase
      .from("site_pages")
      .select("url, extract")
      .eq("workspace_id", workspaceId)
      .limit(5000);
    if (readError) return { inserted: 0, updated: 0, error: readError.message };
    const byKey = new Map(
      ((existing ?? []) as { url: string; extract: unknown }[]).map((r) => [samePageKey(r.url), r]),
    );

    const now = new Date().toISOString();
    const inserts: Record<string, unknown>[] = [];
    const fills: { url: string; extract: SitePageExtract }[] = [];
    const seen = new Set<string>();
    for (const p of keep) {
      const key = samePageKey(p.url);
      if (seen.has(key)) continue;
      seen.add(key);
      const row = byKey.get(key);
      if (row) {
        if (!row.extract) fills.push({ url: row.url, extract: p.extract! });
        continue;
      }
      const path = (() => {
        try {
          return new URL(p.url).pathname.replace(/\/$/, "") || "/";
        } catch {
          return p.url;
        }
      })();
      inserts.push({
        workspace_id: workspaceId,
        url: p.url,
        path,
        page_type: classifyPageType(path),
        title: decodeEntities(p.title || "").trim() || null,
        meta_description: decodeEntities(p.metaDescription || "").trim() || null,
        // The extract's name is entity-decoded and reads nested markup; the
        // link crawl's own h1 list does neither.
        h1: p.extract!.name ?? (p.h1[0]?.trim() || null),
        status: p.status,
        extract: p.extract,
        last_crawled_at: now,
      });
    }

    if (inserts.length) {
      // `ignoreDuplicates`: a sitemap crawl racing this one wins the row.
      const { error } = await supabase
        .from("site_pages")
        .upsert(inserts, { onConflict: "workspace_id,url", ignoreDuplicates: true });
      if (error) return { inserted: 0, updated: 0, error: error.message };
    }
    let updated = 0;
    for (const f of fills) {
      const { error } = await supabase
        .from("site_pages")
        .update({ extract: f.extract })
        .eq("workspace_id", workspaceId)
        .eq("url", f.url)
        .is("extract", null);
      if (!error) updated++;
    }
    return { inserted: inserts.length, updated, error: null };
  } catch (err) {
    return { inserted: 0, updated: 0, error: err instanceof Error ? err.message : "could not record linked pages" };
  }
}
