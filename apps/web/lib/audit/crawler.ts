// Browser-shaped and honestly identified. A bare tool UA gets a WAF
// challenge or a stripped page from a share of real sites (the readiness
// checker learned this across 272 account sites); the identifier stays so a
// site owner can see who visited.
import { fetchLenient, isTlsChainError } from "./lenient-fetch";

export const CRAWLER_UA =
  "Mozilla/5.0 (compatible; AltoRank-Auditor/1.0; +https://altorank.co; site audit)";

import { askSite, FALLBACK_UA, hostOf, isDroppedConnection, noteRefusal, refusalKind, refusing, type AskAs, type Refusal } from "./host-circuit";
import { extractFetchedPage, type SitePageExtract } from "./site-extract";
import { TurnedAway } from "./turned-away";

export { FALLBACK_UA, isDroppedConnection } from "./host-circuit";

const FALLBACK_HEADERS = { "User-Agent": FALLBACK_UA, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" };

async function fetchPage(url: string, signal: AbortSignal): Promise<{ res: Response; refused: Refusal | null }> {
  // A host that has refused this run is not asked again until the one place
  // that waits the window out says so (lib/audit/host-circuit.ts). Knocking
  // keeps a sliding-window ban alive.
  if (refusing(url)) {
    return { res: new Response("", { status: 403, headers: { "content-type": "text/html" } }), refused: { at: url, kind: refusalKind(url) ?? "refused" } };
  }
  const ask: AskAs = (address, agent) =>
    fetch(address, { signal, headers: agent === FALLBACK_UA ? FALLBACK_HEADERS : { "User-Agent": agent }, redirect: "follow" });
  return askSite(url, CRAWLER_UA, ask);
}

export function describeFetchError(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string } };
  const code = e?.cause?.code;
  if (e?.name === "AbortError") return "timed out after 10s";
  if (code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "CERT_HAS_EXPIRED" || code === "ERR_TLS_CERT_ALTNAME_INVALID" || code === "SELF_SIGNED_CERT_IN_CHAIN") {
    return `TLS certificate could not be verified (${code}); browsers may cope, crawlers will not`;
  }
  if (code === "ENOTFOUND") return "host not found";
  if (code === "ECONNREFUSED") return "connection refused";
  return code ?? e?.message ?? "fetch failed";
}

/** Pages that actually answered. Everything that scores or profiles a site
 *  must start from this, never from the raw crawl, or a failed fetch becomes
 *  a page with no title, no headings, a clean audit and an empty profile. */
export function usablePages<T extends { status: number }>(pages: T[]): T[] {
  return pages.filter((p) => p.status >= 200 && p.status < 400);
}

export interface CrawlResult {
  /** Set when status is 0: why no response came back. */
  error?: string;
  /** The page was read over a TLS chain Node could not verify. */
  tlsUnverified?: boolean;
  url: string;
  status: number;
  title: string;
  metaDescription: string;
  h1: string[];
  h2: string[];
  images: Array<{ src: string; alt: string }>;
  links: Array<{ href: string; text: string; isInternal: boolean }>;
  loadTimeMs: number;
  /**
   * What the page says about the business when it is the home, services,
   * portfolio, about, contact or pricing page; null for any other page.
   * Absent when the response was not HTML. Read off the body already in hand
   * (lib/audit/site-extract.ts) so the first look can keep it in `site_pages`
   * instead of discarding what it read.
   */
  extract?: SitePageExtract | null;
  /**
   * The URL the redirects ended on, when it is known. `extract` describes
   * this page, not `url`, and a row kept for the writer is keyed on it.
   */
  finalUrl?: string;
}

/**
 * BFS site crawler - rate-limited, max 100 pages, depth 3.
 */
export interface CrawlOptions {
  /**
   * The homepage, already fetched by the caller. packhub.io rate-bans an
   * address after ten requests in about forty seconds (measured 2026-09-10:
   * ten 200s, then 403 until the window passes), and the onboarding minute
   * fetched "/" three times - the wizard's reader, the readiness check and
   * this crawl. Handing the crawl the body the readiness check already holds
   * is one request fewer against that budget.
   */
  seedHtml?: string | null;
}

export async function crawlSite(
  baseUrl: string,
  maxPages = 100,
  maxDepth = 3,
  delayMs = 500,
  opts: CrawlOptions = {},
): Promise<CrawlResult[]> {
  const base = new URL(baseUrl);
  const visited = new Set<string>();
  const results: CrawlResult[] = [];

  type QueueItem = { url: string; depth: number };
  const queue: QueueItem[] = [{ url: base.href, depth: 0 }];
  // Who turns us away: a page, a folder or the site (./turned-away.ts). It
  // says what to ask for next, which is the front of the queue until a page
  // is refused.
  const away = new TurnedAway();

  while (queue.length > 0 && results.length < maxPages) {
    const at = away.next(queue, maxPages - results.length);
    if (at < 0) break;
    const [item] = queue.splice(at, 1);
    const normalizedUrl = normalizeUrl(item.url);

    if (visited.has(normalizedUrl)) continue;
    if (item.depth > maxDepth) continue;
    visited.add(normalizedUrl);

    try {
      const start = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const seeded = item.depth === 0 && opts.seedHtml && normalizeUrl(item.url) === normalizeUrl(base.href);
      const { res, refused } = seeded
        ? { res: new Response(opts.seedHtml as string, { status: 200, headers: { "content-type": "text/html" } }), refused: null }
        : await fetchPage(item.url, controller.signal);

      clearTimeout(timeout);
      const loadTimeMs = Date.now() - start;

      // A refusal after the site had been answering is recorded, without the
      // words of its error page: they are not the site's. Once the site counts
      // as closed (./turned-away.ts) the crawl ends, since every further
      // request would be refused too and only make a ban last longer. What was
      // read is real, and the layer says why it is short. Whoever reads the
      // site next finds it in doubt and not closed: its list may have pages
      // that this one had not.
      away.told(item.url, res.status, refused);
      if (refused && results.length) {
        const closed = away.closed(base.href) === "host";
        results.push({
          url: item.url, status: res.status, title: "", metaDescription: "",
          h1: [], h2: [], images: [], links: [], loadTimeMs,
          ...(closed ? { error: `HTTP ${res.status} after ${results.length} pages: the site rate-limits crawlers` } : {}),
        });
        if (delayMs > 0 && !closed) await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      // The homepage speaks for the site at once.
      if (refused && hostOf(refused.at) === hostOf(base.href)) noteRefusal(base.href, Date.now(), refused.kind);

      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("text/html")) {
        results.push({
          url: item.url, status: res.status, title: "", metaDescription: "",
          h1: [], h2: [], images: [], links: [], loadTimeMs,
        });
        continue;
      }

      const html = await res.text();
      // `res.url` is where redirects ended; a body handed in has none.
      const finalUrl = res.url || item.url;
      const parsed = parseHtml(html, item.url, base.origin, finalUrl);

      results.push({ url: item.url, status: res.status, loadTimeMs, finalUrl, ...parsed });

      // Enqueue internal links
      if (item.depth < maxDepth) {
        for (const link of parsed.links) {
          if (link.isInternal && !visited.has(normalizeUrl(link.href))) {
            queue.push({ url: link.href, depth: item.depth + 1 });
          }
        }
      }

      // Rate limit
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    } catch (err) {
      // A chain Node cannot verify (www.lully.ai serves no intermediate,
      // 2026-09-02) is a finding about the site, not a reason to see nothing.
      // Read it without verification, mark the page, and let the audit report
      // the chain as an issue.
      if (isTlsChainError(err)) {
        try {
          const start = Date.now();
          const r = await fetchLenient(item.url, { userAgent: CRAWLER_UA, timeoutMs: 10_000 });
          const loadTimeMs = Date.now() - start;
          away.told(item.url, r.status, null);
          if ((r.headers["content-type"] ?? "").includes("text/html")) {
            const parsed = parseHtml(r.body, item.url, base.origin, r.url);
            results.push({ url: item.url, status: r.status, loadTimeMs, tlsUnverified: true, finalUrl: r.url, ...parsed });
            if (item.depth < maxDepth) {
              for (const link of parsed.links) {
                if (link.isInternal && !visited.has(normalizeUrl(link.href))) {
                  queue.push({ url: link.href, depth: item.depth + 1 });
                }
              }
            }
          } else {
            results.push({ url: item.url, status: r.status, title: "", metaDescription: "", h1: [], h2: [], images: [], links: [], loadTimeMs, tlsUnverified: true });
          }
          continue;
        } catch (err2) {
          err = err2;
        }
      }
      // A closed connection is a refusal without a status.
      away.told(item.url, 0, isDroppedConnection(err) ? { at: item.url, kind: "dropped" } : null);
      // Status 0 is "we never got a response". Keep the reason: the
      // difference between a TLS error and a timeout is what the owner needs.
      results.push({
        url: item.url, status: 0, title: "", metaDescription: "",
        h1: [], h2: [], images: [], links: [], loadTimeMs: 0,
        error: describeFetchError(err),
      });
    }
  }

  return results;
}

function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    return u.href.replace(/\/+$/, "");
  } catch {
    return url;
  }
}

function parseHtml(
  html: string,
  pageUrl: string,
  origin: string,
  /** Where the redirects ended; the extract is read off this page. */
  finalUrl: string,
): Omit<CrawlResult, "url" | "status" | "loadTimeMs"> {
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = titleMatch?.[1]?.trim() ?? "";

  const metaMatch = html.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i)
    ?? html.match(/<meta\s+content=["']([^"']*)["']\s+name=["']description["']/i);
  const metaDescription = metaMatch?.[1]?.trim() ?? "";

  const h1: string[] = [];
  const h1Pattern = /<h1[^>]*>([^<]*)<\/h1>/gi;
  let m: RegExpExecArray | null;
  while ((m = h1Pattern.exec(html)) !== null) h1.push(m[1].trim());

  const h2: string[] = [];
  const h2Pattern = /<h2[^>]*>([^<]*)<\/h2>/gi;
  while ((m = h2Pattern.exec(html)) !== null) h2.push(m[1].trim());

  const images: Array<{ src: string; alt: string }> = [];
  const imgPattern = /<img\s+[^>]*src=["']([^"']*)["'][^>]*(?:alt=["']([^"']*)["'])?[^>]*>/gi;
  while ((m = imgPattern.exec(html)) !== null) {
    images.push({ src: m[1], alt: m[2] ?? "" });
  }

  const links: Array<{ href: string; text: string; isInternal: boolean }> = [];
  const linkPattern = /<a\s+[^>]*href=["']([^"']*)["'][^>]*>([^<]*)<\/a>/gi;
  while ((m = linkPattern.exec(html)) !== null) {
    const href = m[1];
    const text = m[2].trim();
    try {
      const resolved = new URL(href, pageUrl);
      const isInternal = resolved.origin === origin;
      links.push({ href: resolved.href, text, isInternal });
    } catch {
      // Skip invalid URLs
    }
  }

  return { title, metaDescription, h1, h2, images, links, extract: extractFetchedPage(html, pageUrl, finalUrl) };
}
