// ---------------------------------------------------------------------------
// One refusal per host, then silence
// ---------------------------------------------------------------------------
//
// packhub.io, measured 2026-09-10 from a residential address: about twenty
// requests in forty seconds trips a ban that answers 403 for fifteen to forty
// seconds. A sliding window, so every request made while refused - a retry
// with another agent, the readiness check's next resource, the pages phase's
// eight fetches - keeps the site over the line. The onboarding run that
// waited 45s and tried again was still refused, because nothing around the
// wait had stopped knocking.
//
// This is the stop. A host that turns us away is recorded; until the caller
// clears it, every fetcher in the run answers a request to that host with the
// refusal it already has, without touching the network. The one place that
// waits the window out (`crawlWithRetry`) clears it afterwards.
//
// Process-local and self-expiring: a serverless invocation is one run, and a
// stale entry in a warm process costs at most one skipped minute.
//
// What a refusal is lives here too, once for the crawl (./crawler.ts), the
// sitemap walk (lib/seo/site-urls.ts) and the page step
// (lib/seo/site-crawl.ts): `askSite` asks a second time as AltoRankBot before
// it calls an answer one. Whether it is the host's or only that page's is not
// decided here but by what the next pages say (./turned-away.ts).

const REFUSING_FOR_MS = 60_000;
const until = new Map<string, number>();
const kinds = new Map<string, RefusalKind>();
/** Hosts that turned another agent of ours away and answered AltoRankBot: asked as AltoRankBot first. */
const botFirst = new Set<string>();
/** Per host, how many addresses in the last minute our second name did not help with. */
const noHelp = new Map<string, { addresses: number; until: number }>();
/** Per host, how far a reader's doubt had come (./turned-away.ts), for the next reader of the same minute. */
const doubts = new Map<string, { count: number; until: number }>();
/** What each address said last, for a minute, the oldest first: evidence for whoever reads the host next (./turned-away.ts). */
const lastWords = new Map<string, { url: string; refusal: Refusal | null; until: number }>();

/**
 * What the refusal looked like, for the sentence the run screen shows.
 *
 *   challenge  a bot check (`isBotCheck`, the "Just a moment..." page): the
 *              site's own wall, which no wait clears
 *   rate       429: a rate limit, which clears on its own
 *   refused    403 or 406 with nothing else to go on, or a 503 that says when
 *              to come back: a ban that clears in a minute (packhub.io), a
 *              firewall rule that never does, or a shop in maintenance
 *   dropped    the connection closed with no answer (`isDroppedConnection`)
 */
export type RefusalKind = "challenge" | "rate" | "refused" | "dropped";

/** Weakest first: what says most about the host is what the owner is told. */
const STRENGTH: RefusalKind[] = ["dropped", "refused", "rate", "challenge"];

export function strongest(kinds: readonly RefusalKind[]): RefusalKind {
  return STRENGTH.findLast((kind) => kinds.includes(kind)) ?? "refused";
}

/** We were turned away: the address that did it, which a redirect may have led to, and how. */
export interface Refusal {
  at: string;
  kind: RefusalKind;
}

/**
 * The pages step's sentence for a site that let us read nothing. It said
 * "rate-limiting us right now" for every refusal, and a site behind a
 * Cloudflare challenge that no night will lift was told to wait for the
 * nightly pass, which an account without a plan does not have at all.
 */
export function refusalLine(kind: RefusalKind | null): string {
  if (kind === "challenge") {
    return "Your site sits behind a bot check that turns automated readers away, so we could not read its pages. Allow AltoRankBot through it in your firewall or Cloudflare settings and the next look tries again.";
  }
  if (kind === "rate") return "The site is rate-limiting us right now, so we could not read its pages. The next look tries again.";
  if (kind === "dropped") {
    return "Your host closed the connection without answering, which is how some hosts turn automated readers away. The next look tries your pages again; if it keeps happening, allow AltoRankBot in your host's bot settings.";
  }
  return "The site turned our reader away. If it was a rate limit, the next look tries again; if it keeps happening, allow AltoRankBot in your firewall or host settings.";
}

/** Classify the answers to one request: a bot check outranks a rate limit, which outranks a plain 403. */
export function refusalOf(...answers: Answer[]): RefusalKind {
  if (answers.some(isBotCheck)) return "challenge";
  return answers.some((res) => res.status === 429) ? "rate" : "refused";
}

/** The host a refusal is remembered under. A sitemap lists www where the workspace says the bare domain: one server, one refusal. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** One page under all its spellings: with or without www, a closing slash or a fragment. */
export function addressOf(url: string): string {
  if (!URL.canParse(url)) return url;
  const { pathname, search } = new URL(url);
  return hostOf(url) + pathname.replace(/\/+$/, "") + search;
}

/** The host turned us away (`turnsAway`): stop asking it anything for a while. */
export function noteRefusal(url: string, now: number = Date.now(), kind: RefusalKind = "refused"): void {
  const h = hostOf(url);
  if (!h) return;
  until.set(h, now + REFUSING_FOR_MS);
  // A challenge seen once in the run is the answer: a later plain 403 from
  // the same wall must not demote it.
  const known = kinds.get(h);
  kinds.set(h, strongest(known ? [known, kind] : [kind]));
}

/** How the host refused us this run, while it is refusing; null otherwise. */
export function refusalKind(url: string, now: number = Date.now()): RefusalKind | null {
  if (!refusing(url, now)) return null;
  const h = hostOf(url);
  return (h && kinds.get(h)) || "refused";
}

/** Is this host currently refusing us? A request now would only extend it. */
export function refusing(url: string, now: number = Date.now()): boolean {
  const h = hostOf(url);
  if (!h) return false;
  const t = until.get(h);
  if (t === undefined) return false;
  if (t <= now) {
    until.delete(h);
    kinds.delete(h);
    return false;
  }
  return true;
}

/** The window has been waited out; the next request is a fresh one. */
export function clearRefusal(url: string): void {
  const h = hostOf(url);
  if (h) {
    until.delete(h);
    kinds.delete(h);
    noHelp.delete(h);
    doubts.delete(h);
    for (const [address, { url: said }] of lastWords) if (hostOf(said) === h) lastWords.delete(address);
  }
}

/** Tests only: forget every host. */
export function resetHostCircuit(): void {
  until.clear();
  kinds.clear();
  botFirst.clear();
  noHelp.clear();
  doubts.clear();
  lastWords.clear();
}

/** What the last reader left behind: the page step meets the ban that began in the crawl. */
export function doubtAbout(host: string, now: number = Date.now()): number {
  const left = doubts.get(host);
  return left && left.until > now ? left.count : 0;
}

export function rememberDoubt(host: string, count: number, now: number = Date.now()): void {
  doubts.set(host, { count, until: now + REFUSING_FOR_MS });
}

/** An address answered, or turned us away. */
export function rememberWord(url: string, refusal: Refusal | null, now: number = Date.now()): void {
  for (const [address, { until: end }] of lastWords) {
    if (end > now) break;
    lastWords.delete(address);
  }
  const address = addressOf(url);
  lastWords.delete(address); // to the end of the line
  lastWords.set(address, { url, refusal, until: now + REFUSING_FOR_MS });
}

/** How an address turned us away in the last minute, or null when it answered; undefined when it has not been asked. */
export function lastWordOf(url: string, now: number = Date.now()): Refusal | null | undefined {
  const last = lastWords.get(addressOf(url));
  return last && last.until > now ? last.refusal : undefined;
}

/** The pages that answered in the last minute, the oldest first. */
export function answeredLately(now: number = Date.now()): string[] {
  return [...lastWords.values()].filter((last) => !last.refusal && last.until > now).map((last) => last.url);
}

/**
 * Statuses a bot rule returns; anything else is the site's real answer. 202 is
 * "accepted", with no page yet: the waiting page of Amazon's firewall and of
 * SiteGround, which a browser gets past and a reader does not. Taken for pages,
 * forty of them were "280 technical issues" on a healthy site.
 */
export const REFUSED_STATUSES = new Set([202, 403, 406, 429]);

/** What tells a refusal from an answer: fetch's Response has it, and so does a recorded one. */
type Answer = { status: number; headers: { get(name: string): string | null } };

/** Where a bot check says that it answered in place of the site: Cloudflare, Amazon, SiteGround. */
const BOT_CHECK_HEADERS = ["cf-mitigated", "x-amzn-waf-action", "sg-captcha"];

function isBotCheck({ status, headers }: Answer): boolean {
  return status === 202 || BOT_CHECK_HEADERS.some((name) => /challenge|captcha/.test(headers.get(name) ?? ""));
}

/**
 * "Come back later": Wordfence says it to whoever it blocks or slows down, with
 * the seconds that are left, from 60 down to 1 where it only slows down. Varnish
 * says five for a page that failed behind it, and that is the page's own fault.
 */
function comeBackLater({ status, headers }: Answer): boolean {
  return status === 503 && Number(headers.get("retry-after")) > 5;
}

/** Did this answer turn us away? By its status, or by its header: Amazon asks for a captcha with a 405. */
export function turnsAway(answer: Answer): boolean {
  return REFUSED_STATUSES.has(answer.status) || isBotCheck(answer) || comeBackLater(answer);
}

/** A page, a redirect, or "there is no such file": the site speaking for itself. */
export function isSiteAnswer(status: number): boolean {
  return (status >= 200 && status < 400 && !REFUSED_STATUSES.has(status)) || status === 404 || status === 410;
}

/**
 * The request shape the wizard's site reader uses, which some hosts admit
 * when they refuse the crawler's.
 *
 * A signup, 2026-09-09: from Vercel, the crawler and the readiness check got
 * HTTP 403 on every page, in the same invocation in which the wizard's reader
 * - "AltoRankBot/1.0 (content analysis)", no "Mozilla/5.0 (compatible; ...)"
 * prefix - had just read the homepage. From a residential address every agent
 * got 200. That is the common bot-management rule: datacenter address plus a
 * "compatible;" agent string is treated as a scraper, a plain product token is
 * not. Two onboarding runs declared the site unreadable on the strength of it.
 * A 403 for any other agent of ours is therefore tried once more the way the
 * reader asks, before it is believed.
 */
export const FALLBACK_UA = "AltoRankBot/1.0 (content analysis)";

/**
 * The connection was closed under the request instead of answered: the other
 * way a bot rule turns an agent away.
 *
 * A SiteGround-hosted signup, 2026-11-04: every "Mozilla/5.0 (compatible; ...)"
 * agent, and a spoofed Chrome one, had the socket closed before any status
 * (undici's UND_ERR_SOCKET, "other side closed"); the reader's agent got 200
 * in the same minute. The 403 retry never ran, because nothing came back to
 * have a status, and two onboarding runs read no page at all.
 */
export function isDroppedConnection(err: unknown): boolean {
  const code = (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "UND_ERR_SOCKET" || code === "UND_ERR_CLOSED" || code === "ECONNRESET" || code === "EPIPE";
}

/** One GET of `url` as `agent`. Whether redirects are followed is the caller's business. */
export type AskAs = (url: string, agent: string) => Promise<Response>;

/** Addresses in a minute that turned both our names away before the second is left out: it is not the name then. */
const NAMES_TRIED = 3;

/** The homepage is always worth both: a site is judged by it. */
function secondNameMayHelp(url: string): boolean {
  if (URL.canParse(url) && new URL(url).pathname === "/") return true;
  const seen = noHelp.get(hostOf(url) ?? url);
  return !seen || seen.until <= Date.now() || seen.addresses < NAMES_TRIED;
}

/** A refusal without its body: an error page's words are not the site's, and nobody has to wait for them. */
function emptied(res: Response): Response {
  void res.body?.cancel().catch(() => undefined);
  return new Response(null, { status: res.status, headers: res.headers });
}

/**
 * Ask for one address as `agent` and, turned away (a refusal or a closed
 * connection), once more as AltoRankBot.
 *
 * The second answer stands when it is the site's own (`isSiteAnswer`): a 404
 * after a 403 is a missing file, not a second refusal. The name that got it
 * asks first on this host from then on. Where neither name helped at three
 * addresses, the next ones are asked once: in a ban every request counts.
 *
 * Turned away for good, `refused` says where and how, and `res` is empty.
 * Throws what `ask` threw when nothing answered at all.
 *
 * `asBot: false` leaves AltoRankBot out, for an address robots.txt keeps it
 * from.
 */
export async function askSite(
  url: string,
  agent: string,
  ask: AskAs,
  { asBot = true }: { asBot?: boolean } = {},
): Promise<{ res: Response; refused: Refusal | null }> {
  const host = hostOf(url) ?? url;
  const [first, second] = asBot && botFirst.has(host) ? [FALLBACK_UA, agent] : [agent, FALLBACK_UA];
  const attempt = (name: string) => ask(url, name).then((res) => ({ res, err: null }), (err: unknown) => ({ res: null, err }));

  const told = await attempt(first);
  if (told.res && !turnsAway(told.res)) return { res: told.res, refused: null };
  if (!told.res && !isDroppedConnection(told.err)) throw told.err;

  // Not when another reader of this run has found out meanwhile that the host refuses us.
  const again = asBot && !refusing(url) && secondNameMayHelp(url) ? await attempt(second) : null;
  if (again?.res && isSiteAnswer(again.res.status)) {
    void told.res?.body?.cancel().catch(() => undefined);
    if (second === FALLBACK_UA) botFirst.add(host);
    else botFirst.delete(host);
    noHelp.delete(host);
    return { res: again.res, refused: null };
  }
  if (again) {
    const seen = noHelp.get(host);
    noHelp.set(host, { addresses: (seen && seen.until > Date.now() ? seen.addresses : 0) + 1, until: Date.now() + REFUSING_FOR_MS });
  }

  const stands = told.res ?? again?.res;
  if (!stands) throw told.err;
  // Closed on one name, an error page for the other: the only answer there is.
  if (!turnsAway(stands)) return { res: stands, refused: null };
  const kind = refusalOf(...[told.res, again?.res].filter((res) => res && turnsAway(res)) as Response[]);
  if (again?.res && again.res !== stands) emptied(again.res);
  return { res: emptied(stands), refused: { at: stands.url || url, kind } };
}
