// ---------------------------------------------------------------------------
// Google's redirect links, turned back into the pages they point at
// ---------------------------------------------------------------------------
//
// A results page used to carry each result's own address. Since November
// 2026 Google's markup links a result through its own redirect,
// "https://google.com/goto?url=<opaque token>&gsessionid=<session>", and
// DataForSEO passes that through as the result's `url`, with `domain` set to
// "google.com". Everything that reads a results page reads hosts and paths:
//
//   the page-type rule   every result sat on google.com, a directory host, so
//                        every results page read as "N of N listings" and no
//                        search could be planned as an article
//   rank tracking        `positionFor` matches a site by `domain`, and no
//                        result's domain was the site's
//   evidence and rivals  a redirect is not a page anybody can cite or compare
//
// The token is opaque, but the redirect answers: one hop to www.google.com,
// one more to the page. So the redirects of a response are followed here,
// once, where the response is parsed (lib/seo/client.ts), and every reader
// downstream sees the page's own address again.
//
// What is fetched is only ever Google's redirect: each hop is checked to be
// one before it is asked, the page it lands on is never requested, and a hop
// that leads anywhere else on Google (a consent page, a "sorry" page) ends
// the attempt.
//
// Google does not always answer. Measured on 2026-12-11, over several
// hundred responses: it answers the first one or two redirects of a results
// page and serves a "Verifying your request" page (a 200, no Location) for
// the rest of that page's, whether they are asked together or seconds apart.
// The next results page gets its one or two again. So a response's redirects
// are asked a few at a time, the results first and in rank order (the pages
// that rank highest are the ones the readers most want), one alone, then
// two, then four, and the first refusal ends the asking: what answered is
// kept, and a refusal costs a request or two, not a batch. When even the
// first is refused, Google is answering this address nothing, and nothing
// is asked for a while (`REDIRECT_COOLDOWN_MS`).
//
// When a redirect does not answer (the session has lapsed, Google refuses
// the address we ask from), the result keeps its redirect `url` and gets its
// `domain` from the breadcrumb Google printed for it ("https://www.site.com ›
// blog › ..."), which is enough for rank tracking and for host rules. Its
// path stays unknown, and the readers treat it so
// (lib/keyword-research/results-page.ts): nothing is guessed from a path
// that was not read.
//
// No imports: the pure half is used by client-safe code. The caller that
// knows about a run's deadline hands its signal in (`bound`).

const GOOGLE_HOST = /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/;
const INTERSTITIAL_HOST = /^(consent|accounts)\.google\./;

function parse(url: string | null | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

/** "google.com", "www.google.co.uk": the search engine's own host, not a product on a subdomain. */
export function isGoogleHost(host: string | null | undefined): boolean {
  return GOOGLE_HOST.test((host ?? "").toLowerCase());
}

/** A result address that is Google's redirect to the page, not the page. */
export function isGoogleRedirect(url: string | null | undefined): boolean {
  const u = parse(url);
  return Boolean(u && isGoogleHost(u.hostname) && u.pathname === "/goto" && u.searchParams.has("url"));
}

/**
 * The host Google printed in a result's breadcrumb, or null when the
 * breadcrumb is not an address ("4 years ago", a site's name).
 */
export function breadcrumbHost(breadcrumb: string | null | undefined): string | null {
  const first = (breadcrumb ?? "").trim().split(/\s*›\s*|\s+/)[0] ?? "";
  const u = /^https?:\/\//i.test(first) ? parse(first) : null;
  if (!u || !u.hostname.includes(".") || isGoogleHost(u.hostname)) return null;
  return u.hostname.toLowerCase();
}

/**
 * The host a result is on, as written ("www.site.com"), or "" when it is not
 * known: a result still behind its redirect has only the host its breadcrumb
 * named (`domain`), and never Google's.
 */
export function resultHostname(r: { url: string; domain?: string | null }): string {
  if (isGoogleRedirect(r.url)) {
    const named = (r.domain ?? "").trim().toLowerCase();
    return named && !isGoogleHost(named) ? named : "";
  }
  return parse(r.url)?.hostname.toLowerCase() ?? "";
}

/** One request's bound. The redirect answers in well under a second. */
export const REDIRECT_TIMEOUT_MS = 4_000;
/** www.google.com → the page is one hop; two to spare for a host that redirects to itself first. */
const MAX_HOPS = 3;
/** Google answering with something other than the redirect: a check page (200), or a plain refusal. */
const REFUSAL_STATUS = new Set([200, 403, 429, 503]);
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

export type RedirectFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * What one redirect said: the page it leads to, that Google would not say
 * (`refused`: it will not say for the next one either), or nothing (null: a
 * lapsed link, a failed request).
 */
export type RedirectAnswer = { page: string } | { refused: true } | null;

/** "google.com" answers only with a hop to "www.google.com": ask there first. */
function onWww(url: string): string {
  const u = parse(url);
  if (!u || u.hostname.toLowerCase().startsWith("www.")) return url;
  u.hostname = `www.${u.hostname}`;
  return u.toString();
}

/**
 * Ask one redirect where it leads. Follows Google's own hops by hand and
 * stops at the first address that is not Google's: the page itself is never
 * requested.
 */
export async function askGoogleRedirect(
  url: string,
  options: { fetchImpl?: RedirectFetch; signal?: () => AbortSignal } = {},
): Promise<RedirectAnswer> {
  const signal = options.signal ?? (() => AbortSignal.timeout(REDIRECT_TIMEOUT_MS));
  const ask = options.fetchImpl ?? ((u, init) => fetch(u, init));
  if (!isGoogleRedirect(url)) return null;
  let next = onWww(url);
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (!isGoogleRedirect(next)) return null;
    let res: Response;
    try {
      res = await ask(next, {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        headers: { "User-Agent": USER_AGENT },
        signal: signal(),
      });
    } catch {
      return null;
    }
    void res.body?.cancel().catch(() => {});
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return REFUSAL_STATUS.has(res.status) ? { refused: true } : null;
    let target: URL | null;
    try {
      target = parse(new URL(location, next).toString());
    } catch {
      target = null;
    }
    if (!target) return null;
    // A consent, sign-in or "sorry" page is Google answering something else,
    // and it answers the same to whatever is asked next.
    if (INTERSTITIAL_HOST.test(target.hostname)) return { refused: true };
    if (!isGoogleHost(target.hostname)) return { page: target.toString() };
    if (target.pathname.startsWith("/sorry")) return { refused: true };
    next = target.toString();
  }
  return null;
}

/** The page a redirect leads to, or null when it did not say. */
export async function resolveGoogleRedirect(
  url: string,
  options: { fetchImpl?: RedirectFetch; signal?: () => AbortSignal } = {},
): Promise<string | null> {
  const answer = await askGoogleRedirect(url, options);
  return answer && "page" in answer ? answer.page : null;
}

/** A result, or anything else in a response, that carries an address. */
type Holder = { url: string; domain?: unknown; breadcrumb?: unknown };

/** Every object under `node` whose `url` is a Google redirect, in document order (rank order, for results). */
function redirectHolders(node: unknown, out: Holder[] = [], depth = 0): Holder[] {
  if (!node || typeof node !== "object" || depth > 8) return out;
  if (Array.isArray(node)) {
    for (const item of node) redirectHolders(item, out, depth + 1);
    return out;
  }
  const o = node as Record<string, unknown>;
  if (typeof o.url === "string" && isGoogleRedirect(o.url)) out.push(o as Holder);
  for (const value of Object.values(o)) if (value && typeof value === "object") redirectHolders(value, out, depth + 1);
  return out;
}

/** The most redirects one response has followed; the rest fall back to the breadcrumb. */
export const MAX_REDIRECTS_PER_RESPONSE = 30;
/** The most asked at once. The first is asked alone, and each round after may ask twice as many as the last. */
const CONCURRENCY = 16;
/** How many, from the first, must all go unanswered before Google is taken to be answering nothing. */
const SILENT_AFTER = 7;

/** The results themselves before anything else that carries an address (a cited source, a related question), each in the order it came. */
function askingOrder(holders: Holder[]): string[] {
  const organic = holders.filter((h) => (h as { type?: unknown }).type === "organic");
  const others = holders.filter((h) => (h as { type?: unknown }).type !== "organic");
  return [...new Set([...organic, ...others].map((h) => h.url))];
}
/** How long one response may spend on its redirects, all told. */
export const REDIRECT_BUDGET_MS = 8_000;
/** After Google refused the first redirect of a response, or its first several all went unanswered, how long the next ones are not asked. */
export const REDIRECT_COOLDOWN_MS = 10 * 60_000;

let refusedUntil = 0;
/** For tests: forget that Google refused. */
export function resetRedirectCooldown(): void {
  refusedUntil = 0;
}

export interface RedirectOutcome {
  /** Results whose address was a redirect. */
  found: number;
  /** Given back their page's address. */
  resolved: number;
  /** Not resolved; `domain` read from the breadcrumb. */
  byBreadcrumb: number;
  /** Neither: left as they came. */
  unread: number;
  /** Google refused during this response, and the asking stopped there. */
  refused: boolean;
}

/**
 * Give every result in a DataForSEO SERP response its page's address back,
 * in place. Never throws: a response whose redirects could not be followed
 * is returned as it came, with what the breadcrumbs could tell.
 */
export async function unwrapSerpRedirects(
  response: unknown,
  options: {
    fetchImpl?: RedirectFetch;
    now?: () => number;
    /** A signal that aborts after `ms`, or sooner when the work the call is part of runs out of time (`callSignal`). */
    bound?: (ms: number) => AbortSignal;
  } = {},
): Promise<RedirectOutcome> {
  const outcome: RedirectOutcome = { found: 0, resolved: 0, byBreadcrumb: 0, unread: 0, refused: false };
  let holders: Holder[];
  try {
    holders = redirectHolders((response as { tasks?: unknown } | null)?.tasks);
  } catch {
    return outcome;
  }
  outcome.found = holders.length;
  if (!holders.length) return outcome;

  const now = options.now ?? Date.now;
  const resolved = new Map<string, string | null>();
  if (now() >= refusedUntil) {
    const urls = askingOrder(holders).slice(0, MAX_REDIRECTS_PER_RESPONSE);
    const budget = AbortSignal.timeout(REDIRECT_BUDGET_MS);
    const bound = options.bound ?? ((ms: number) => AbortSignal.timeout(ms));
    const signal = () => AbortSignal.any([budget, bound(REDIRECT_TIMEOUT_MS)]);
    let asked = 0;
    let answered = false;
    // One, two, four...: see the note on refusals above.
    for (let size = 1; asked < urls.length && !budget.aborted; size = Math.min(size * 2, CONCURRENCY)) {
      const batch = urls.slice(asked, asked + size);
      asked += batch.length;
      const answers = await Promise.all(batch.map((url) => askGoogleRedirect(url, { fetchImpl: options.fetchImpl, signal }).catch(() => null)));
      answers.forEach((answer, j) => {
        const page = answer && "page" in answer ? answer.page : null;
        resolved.set(batch[j], page);
        if (page) answered = true;
      });
      outcome.refused = answers.some((answer) => answer && "refused" in answer);
      // Nothing from the first several is Google not answering us either, not
      // that many lapsed sessions.
      const silent = !answered && asked >= Math.min(urls.length, SILENT_AFTER);
      if ((outcome.refused && !answered) || silent) refusedUntil = now() + REDIRECT_COOLDOWN_MS;
      if (outcome.refused || silent) break;
    }
  }

  for (const holder of holders) {
    const page = resolved.get(holder.url);
    const host = page ? parse(page)?.hostname.toLowerCase() : breadcrumbHost(typeof holder.breadcrumb === "string" ? holder.breadcrumb : null);
    if (page) holder.url = page;
    if (host && (typeof holder.domain !== "string" || isGoogleHost(holder.domain))) holder.domain = host;
    if (page) outcome.resolved++;
    else if (host) outcome.byBreadcrumb++;
    else outcome.unread++;
  }
  return outcome;
}
