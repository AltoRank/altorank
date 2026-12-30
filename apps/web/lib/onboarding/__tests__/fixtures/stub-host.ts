// One small site, served from memory under different ways of turning a reader
// away. Every request is kept with the agent that made it, so a test can say
// how often a real server would have been asked, and as whom.

export const ORIGIN = "https://acme.example";
export const DOMAIN = "acme.example";

/** The agent every "Mozilla/5.0 (compatible; ...)" rule matches, and the one it does not. */
export const isAltoRankBot = (agent: string) => agent.startsWith("AltoRankBot/");

export interface Asked {
  path: string;
  agent: "auditor" | "readiness" | "AltoRankBot" | "other";
  /** 0: the connection was closed without an answer. */
  status: number;
  /** Milliseconds since the host was started. */
  at: number;
}

const agentName = (ua: string): Asked["agent"] =>
  isAltoRankBot(ua) ? "AltoRankBot" : ua.includes("AltoRank-Auditor") ? "auditor" : ua.includes("AgentReadiness") ? "readiness" : "other";

const PAGES = ["/", "/services", "/about", "/contact", "/pricing"];
const POSTS = Array.from({ length: 45 }, (_, i) => `/blog/pump-care-guide-part-${i + 1}`);
/** Still in the sitemap and on the homepage, no longer on the site. */
export const GONE = ["/blog/removed-pump-care-guide", "/old-offer"];

const words = (seed: string) => `${seed} pumps need a clean filter and a dry seal before winter starts. `.repeat(28);

/** A page with nothing wrong with it: whatever a run reports about one is about the host, not the page. */
function html(path: string, menu?: string[]): string {
  const name = path === "/" ? "Acme Pumps" : path.split("/").filter(Boolean).pop()!.replace(/-/g, " ");
  const title = `${name} for homes and small farms`;
  const links =
    path === "/"
      ? (menu ?? [...PAGES.slice(1), "/blog/", GONE[1]])
      : path === "/blog/"
        ? POSTS.slice(0, 12)
        : ["/", "/blog/"];
  return (
    `<!doctype html><html lang="en"><head><title>${title}</title>` +
    `<meta name="description" content="${name}: how to choose, fit and look after a pump at home or on a small farm, step by step.">` +
    `<link rel="canonical" href="${ORIGIN}${path}"><meta property="og:title" content="${title}">` +
    `<script type="application/ld+json">{"@context":"https://schema.org","@type":"${path.startsWith("/blog/p") ? "Article" : "Organization"}","name":"Acme Pumps"}</script>` +
    `</head><body><main><h1>${name}</h1><p>${words(name)}</p>` +
    links.map((l) => `<a href="${ORIGIN}${l}">${l}</a>`).join(" ") +
    `</main></body></html>`
  );
}

const sitemap = () =>
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  [...PAGES.map((p) => ({ p, day: 1 })), { p: GONE[0], day: 60 }, ...POSTS.map((p, i) => ({ p, day: 59 - i }))]
    .map(({ p, day }) => `<url><loc>${ORIGIN}${p}</loc><lastmod>${new Date(Date.UTC(2026, 8, 1) + day * 86_400_000).toISOString()}</lastmod></url>`)
    .join("") +
  `</urlset>`;

const ROBOTS = `User-agent: *\nDisallow: /cart\nSitemap: ${ORIGIN}/sitemap.xml\n`;
const FILES: Record<string, { body: string; type: string }> = {
  "/robots.txt": { body: ROBOTS, type: "text/plain" },
  "/sitemap.xml": { body: sitemap(), type: "application/xml" },
  ...Object.fromEntries([...PAGES, "/blog/", ...POSTS].map((p) => [p, { body: html(p), type: "text/html; charset=utf-8" }])),
};

export interface HostRules {
  /** What a path that does not exist answers. Storage such as S3 says 403. */
  missing?: 404 | 403;
  /** The two pages of `GONE` are still there. */
  nothingGone?: boolean;
  /** What the homepage links to, in place of its usual menu. */
  menu?: string[];
  /** Neither a robots.txt nor a sitemap: the blog index is all there is to go by. */
  noSitemap?: boolean;
  /** Rules added to robots.txt. */
  robots?: string;
  /** The pages a cache answers for, whoever asks, unless the address carries a query. */
  cached?: (path: string) => boolean;
  /** Refuse this request? With a status, with a bot check, or by closing the connection. Asked before anything is served. */
  refuse?: (request: { path: string; agent: string; count: number; at: number }) => number | "challenge" | "drop" | false;
  /** The answer's delay, on whatever clock the test runs. */
  latencyMs?: number;
}

/** Serve the site under `rules`. `fetch` goes where `globalThis.fetch` was. */
export function stubHost(rules: HostRules = {}) {
  const asked: Asked[] = [];
  const started = Date.now();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const agent = new Headers(init?.headers).get("user-agent") ?? "";
    const at = Date.now() - started;
    const fromCache = !url.search && rules.cached?.(url.pathname);
    const verdict = (!fromCache && rules.refuse?.({ path: url.pathname, agent, count: asked.length + 1, at })) || 0;
    if (verdict === "drop") {
      asked.push({ path: url.pathname, agent: agentName(agent), status: 0, at });
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
    }
    const refused = verdict === "challenge" ? 403 : verdict;
    const file = (rules.noSitemap && /\.(txt|xml)$/.test(url.pathname) ? undefined : FILES[url.pathname]) ?? (rules.nothingGone && GONE.includes(url.pathname) ? { body: html(url.pathname), type: "text/html" } : undefined);
    const status = refused || (file ? 200 : (rules.missing ?? 404));
    asked.push({ path: url.pathname, agent: agentName(agent), status, at });
    if (rules.latencyMs) await new Promise((done) => setTimeout(done, rules.latencyMs));
    const changed = rules.robots && url.pathname === "/robots.txt" ? `${rules.robots}\n\n${ROBOTS}` : rules.menu && url.pathname === "/" ? html("/", rules.menu) : undefined;
    const { body, type } = status === 200 && file ? { ...file, body: changed ?? file.body } : { body: `<html><body>${status}</body></html>`, type: "text/html" };
    return new Response(body, { status, headers: { "content-type": type, ...(verdict === "challenge" ? { "cf-mitigated": "challenge" } : {}) } });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

/**
 * A ban on a sliding window: past `limit` requests in `windowMs` everything is
 * refused, and a request made while refused counts like any other, so asking
 * on keeps the ban alive. `already`: requests the host has counted before the
 * run began (the wizard read the site too).
 */
export function banAfter(limit: number, { windowMs = 40_000, already = 0, by = 403 as number | "challenge" | "drop" } = {}): NonNullable<HostRules["refuse"]> {
  let recent = Array.from({ length: already }, () => 0);
  return ({ at }) => {
    recent = [...recent.filter((t) => at - t < windowMs), at];
    return recent.length > limit ? by : false;
  };
}

/**
 * Enough Supabase for a run's reads, and a `site_pages` that keeps what is
 * written to it, column by column. `fails`: the error a statement comes back with.
 */
export function pagesDb({ fails }: { fails?: (rows: Record<string, unknown>[]) => string | false } = {}) {
  const pages = new Map<string, Record<string, unknown>>();
  /** The rows of every statement, in their order. */
  const written: Record<string, unknown>[] = [];
  const from = (table: string): unknown => {
    let columns: string[] | null = null; // all of them
    const picked = (row: Record<string, unknown>) => (columns ? Object.fromEntries(columns.map((name) => [name, row[name] ?? null])) : row);
    const self: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: table === "site_pages" ? [...pages.values()].map(picked) : [], error: null, count: 0 }).then(ok, no);
        if (prop === "select" && table === "site_pages") return (names = "*") => ((columns = names === "*" ? null : names.split(",").map((name: string) => name.trim())), self);
        if (prop === "single" || prop === "maybeSingle") return async () => ({ data: table === "workspaces" ? { domain: DOMAIN } : null, error: null });
        if (prop === "upsert" && table === "site_pages") {
          return async (rows: Record<string, unknown>[], opts: { ignoreDuplicates?: boolean }) => {
            // As PostgREST does: one statement, one set of columns.
            if (new Set(rows.map((r) => Object.keys(r).sort().join())).size > 1) return { error: { message: "All object keys must match" } };
            const message = fails?.(rows);
            if (message) return { error: { message } };
            written.push(...rows);
            for (const r of rows) if (!opts.ignoreDuplicates || !pages.has(String(r.url))) pages.set(String(r.url), { ...pages.get(String(r.url)), ...r });
            return { error: null };
          };
        }
        return () => self;
      },
    });
    return self;
  };
  return { client: { from } as never, pages, written };
}
