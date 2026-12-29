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
// This is the stop. The first refusal from a host is recorded; until the
// caller clears it, every fetcher in the run answers a request to that host
// with the refusal it already has, without touching the network. The one
// place that waits the window out (`crawlWithRetry`) clears it afterwards.
//
// Process-local and self-expiring: a serverless invocation is one run, and a
// stale entry in a warm process costs at most one skipped minute.
//
// What a refusal is lives here too, once for every reader of a site: the
// crawl (./crawler.ts), the site check (./agent-readiness.ts), the sitemap
// walk (lib/seo/site-urls.ts) and the page step (lib/seo/site-crawl.ts).
// `askSite` asks a second time as AltoRankBot before it calls an answer a
// refusal, and `hostRefuses` tells a host that turns us away from one that
// only will not serve this file.

const REFUSING_FOR_MS = 60_000;
const until = new Map<string, number>();
const kinds = new Map<string, RefusalKind>();
/** Hosts that turned another agent of ours away and answered AltoRankBot: asked as AltoRankBot first. */
const botFirst = new Set<string>();

/**
 * What the refusal looked like, for the sentence the run screen shows.
 *
 *   challenge  a bot check (Cloudflare's `cf-mitigated: challenge`, the "Just
 *              a moment..." page): the site's own wall, which no wait clears
 *   rate       429: a rate limit, which clears on its own
 *   refused    403 or 406 with nothing else to go on: a ban that clears in a
 *              minute (packhub.io) or a firewall rule that never does
 *   dropped    the connection closed with no answer (`isDroppedConnection`)
 */
export type RefusalKind = "challenge" | "rate" | "refused" | "dropped";

/** Weakest first: what says most about the host is what the owner is told. */
const STRENGTH: RefusalKind[] = ["dropped", "refused", "rate", "challenge"];

/** One answer that turned us away. */
export type Refusal = { status: number; headers: { get(name: string): string | null } };

/**
 * The pages step's sentence for a host that refused us. It said "rate-limiting
 * us right now" for every refusal, and a site behind a Cloudflare challenge
 * that no night will lift was told to wait for the nightly pass.
 *
 * `readSome`: it follows "Read 9 pages", so it may not say that none was.
 */
export function refusalLine(kind: RefusalKind | null, readSome = false): string {
  if (kind === "challenge") {
    return `Your site sits behind a bot check that turns automated readers away, so we could not read ${readSome ? "the rest of its pages" : "its pages"}. Allow AltoRankBot through it in your firewall or Cloudflare settings and the next look reads them.`;
  }
  if (kind === "rate") return "The site is rate-limiting us right now; the nightly pass reads your existing pages.";
  if (kind === "dropped") {
    return "Your host closed the connection without answering, which is how some hosts turn automated readers away. The nightly pass tries your pages again; if it keeps happening, allow AltoRankBot in your host's bot settings.";
  }
  return "The site turned our reader away (HTTP 403). If it was a rate limit, the nightly pass reads your pages; if it keeps happening, allow AltoRankBot in your firewall or host settings.";
}

/** Classify the answers to one request: a bot check outranks a rate limit, which outranks a plain 403. No answer at all is a dropped connection. */
export function refusalOf(...answers: Refusal[]): RefusalKind {
  if (!answers.length) return "dropped";
  if (answers.some((res) => res.headers.get("cf-mitigated") === "challenge")) return "challenge";
  return answers.some((res) => res.status === 429) ? "rate" : "refused";
}

/** The host a refusal is remembered under. A sitemap lists www where the workspace says the bare domain: one server, one refusal. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The host answered 403/406/429: stop asking it anything for a while. */
export function noteRefusal(url: string, now: number = Date.now(), kind: RefusalKind = "refused"): void {
  const h = hostOf(url);
  if (!h) return;
  until.set(h, now + REFUSING_FOR_MS);
  // A challenge seen once in the run is the answer: a later plain 403 from
  // the same wall must not demote it.
  const known = kinds.get(h);
  if (!known || STRENGTH.indexOf(kind) > STRENGTH.indexOf(known)) kinds.set(h, kind);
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
  }
}

/** Tests only: forget every host. */
export function resetHostCircuit(): void {
  until.clear();
  kinds.clear();
  botFirst.clear();
}

/** Statuses a bot rule returns; anything else is the site's real answer. */
export const REFUSED_STATUSES = new Set([403, 406, 429]);

/** One refused page is about that page. This many may be about the site. */
export const REFUSED_PAGES = 3;

/** A page, a redirect, or "there is no such file": the site speaking for itself. */
export function isSiteAnswer(status: number): boolean {
  return (status >= 200 && status < 400) || status === 404 || status === 410;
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

/**
 * Ask for one address as `agent` and, turned away, once more as AltoRankBot.
 *
 * The second answer stands when it is the site's own (`isSiteAnswer`): a 404
 * after a 403 is a missing file, not a second refusal. The agent that got it
 * asks first on this host from then on. Turned away twice, `refused` holds
 * what each was told and `res` is the first of them; whether that is the host
 * or only this address is `hostRefuses`'s question.
 *
 * Throws what `ask` threw when nothing answered.
 *
 *   asBot      false leaves AltoRankBot out, for an address robots.txt keeps
 *              it from
 *   afterDrop  whether a closed connection (`isDroppedConnection`) gets the
 *              second try too
 */
export async function askSite(
  url: string,
  agent: string,
  ask: AskAs,
  { asBot = true, afterDrop = asBot }: { asBot?: boolean; afterDrop?: boolean } = {},
): Promise<{ res: Response; refused: Refusal[] | null }> {
  const host = hostOf(url) ?? url;
  const [first, second] = asBot && botFirst.has(host) ? [FALLBACK_UA, agent] : [agent, FALLBACK_UA];

  let told: Response | null = null;
  try {
    const res = await ask(url, first);
    if (!REFUSED_STATUSES.has(res.status)) return { res, refused: null };
    // Read before anything else is asked: a request that then takes the rest
    // of the time must not turn this refusal into "did not answer".
    told = new Response(await res.text(), { status: res.status, headers: res.headers });
  } catch (err) {
    if (!afterDrop || refusing(url) || !isDroppedConnection(err)) throw err;
  }
  // No second try: not allowed one, or another reader of this run has settled
  // meanwhile that the host refuses us.
  if (told && (!asBot || refusing(url))) return { res: told, refused: [told] };

  const again = await ask(url, second).catch((err: unknown) => {
    if (told) return null;
    throw err;
  });
  if (again && isSiteAnswer(again.status)) {
    if (second === FALLBACK_UA) botFirst.add(host);
    else botFirst.delete(host);
    return { res: again, refused: null };
  }
  // An error page for the only agent that got an answer is the answer.
  if (!told && again && !REFUSED_STATUSES.has(again.status)) return { res: again, refused: null };
  const refused = [told, again].filter((res) => res !== null);
  return { res: refused[0], refused };
}

/** Is this refusal the host's rule on the face of it: a bot check, a rate limit, or the homepage's own? */
export function isHostRule(url: string, refused: Refusal[]): boolean {
  const kind = refusalOf(...refused);
  return kind === "challenge" || kind === "rate" || new URL(url).href === new URL("/", url).href;
}

/**
 * Turned away from one address: does the host refuse us, or only this file?
 *
 * A plain 403 is only about that file as long as the homepage answers:
 * storage such as S3 gives it for files that do not exist, and closing the
 * host on it left the crawl of such a site with one page. So the homepage is
 * asked, once, as the agent this host is known to answer. Refused there too,
 * or by a rule that is the host's on the face of it, the run goes quiet on it
 * (`noteRefusal`).
 *
 * It is asked with a query: caches keep the homepage before anything else, and
 * a stored copy must not answer for a server that refuses us.
 */
export async function hostRefuses(url: string, refused: Refusal[], agent: string, ask: AskAs): Promise<boolean> {
  const told = [...refused];
  if (!isHostRule(url, refused) && !refusing(url)) {
    const home = await ask(new URL("/?altorank-check", url).href, botFirst.has(hostOf(url) ?? url) ? FALLBACK_UA : agent).catch(() => null);
    if (home && !REFUSED_STATUSES.has(home.status)) return false;
    if (home) told.push(home);
  }
  noteRefusal(url, Date.now(), refusalOf(...told));
  return true;
}
