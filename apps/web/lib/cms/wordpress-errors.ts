// ---------------------------------------------------------------------------
// What a WordPress site's refusal means, and what to do about it
// ---------------------------------------------------------------------------
//
// The person reading these is connecting or publishing to their own site, and
// "HTTP 401" leaves them with nothing to do. Each case WordPress, a security
// plugin, a host or a firewall is known to answer with gets one sentence on
// what happened and one on the next step. The site's own body is never repeated
// whole: only a WordPress error's `message`, cut short.
//
// Pure, so every sentence is tested without a network.

/** One answer from the site, as far as an explanation needs it. */
export interface WordPressAnswer {
  status: number;
  /** The `code` of a WordPress REST error; empty when the body is not one. */
  code: string;
  /** Its `message`, one line, cut short. */
  message: string;
  location?: string | null;
  server?: string | null;
  /** Whether a CDN or the server's own password prompt says so in a header. */
  challenged?: boolean;
  passwordPrompt?: boolean;
}

/** A refusal, with the raw answer kept for callers that branch on it. */
export class WordPressError extends Error {
  constructor(message: string, public readonly answer: WordPressAnswer | null = null) {
    super(message);
    this.name = "WordPressError";
  }
}

const MESSAGE_MAX = 160;

/** Read an answer that was not a success. Never throws. */
export async function readAnswer(res: Response): Promise<WordPressAnswer> {
  const text = (await res.text().catch(() => "")).slice(0, 16_384);
  let code = "";
  let message = "";
  try {
    const json = JSON.parse(text) as { code?: unknown; message?: unknown };
    if (typeof json?.code === "string") {
      code = json.code;
      const line = typeof json.message === "string" ? json.message.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim() : "";
      message = line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX - 1)}…` : line;
    }
  } catch {
    // Not a WordPress REST error; the status and headers are what there is.
  }
  return {
    status: res.status,
    code,
    message,
    location: res.headers.get("location"),
    server: res.headers.get("server"),
    challenged: res.headers.has("cf-mitigated"),
    passwordPrompt: /^basic/i.test(res.headers.get("www-authenticate") ?? ""),
  };
}

const LOGIN_REJECTED = new Set([
  "incorrect_password",
  "invalid_username",
  "invalid_email",
  "empty_username",
  "empty_password",
  "invalid_application_credentials",
]);

const ROLE_REFUSED = /^rest_(cannot_(create|edit|publish|delete|assign_term)|forbidden(_context|_status)?|cannot_edit_others)$/;

const ROLE_HELP = "Connect with an account whose role is Author, Editor or Administrator (WordPress admin, Users).";

/** The address a redirect points at, when it is the same site under its right name. */
export function redirectedSiteUrl(siteUrl: string, location: string | null | undefined): string | null {
  if (!location) return null;
  try {
    const from = new URL(siteUrl);
    const to = new URL(location, siteUrl);
    if (!/^https?:$/.test(to.protocol)) return null;
    const bare = (h: string) => h.replace(/^www\./, "");
    if (bare(from.hostname) !== bare(to.hostname)) return null;
    // Only where the REST path survived: a redirect to a login or home page is
    // a rule refusing the API, not the site's right address.
    const at = to.pathname.indexOf("/wp-json");
    const path = at >= 0 ? to.pathname.slice(0, at) : to.searchParams.has("rest_route") ? to.pathname.replace(/\/+$/, "") : null;
    if (path === null) return null;
    const fixed = `${to.origin}${path}`;
    return fixed === siteUrl ? null : fixed;
  } catch {
    return null;
  }
}

/** What went wrong and what to do next, for an answer that refused. */
export function explainAnswer(a: WordPressAnswer, siteUrl: string): string {
  const said = a.message ? ` WordPress said: "${a.message}"` : "";

  if (a.status >= 300 && a.status < 400) {
    const fixed = redirectedSiteUrl(siteUrl, a.location);
    return fixed
      ? `This site's address is ${fixed}. Use that as the site URL and connect again.`
      : "The site redirects API requests to another page. Check the site URL; if it is right, allow /wp-json/ in the plugin or hosting rule that redirects visitors.";
  }

  if (LOGIN_REJECTED.has(a.code)) {
    return "WordPress did not accept the username or application password. Create a new application password in WordPress under Users, Profile, and paste it here with that account's username. The password you log in with does not work.";
  }
  if (a.code.startsWith("application_passwords_disabled")) {
    return APP_PASSWORDS_OFF;
  }
  // The first is the answer to reading somebody else's post for editing, which
  // is how every update starts.
  if ((a.code === "rest_forbidden_context" || a.code === "rest_cannot_edit") && a.status !== 401) {
    return "This WordPress account may not edit this post, because another account wrote it. Connect with an account whose role is Editor or Administrator (WordPress admin, Users).";
  }
  if (ROLE_REFUSED.test(a.code) && a.status !== 401) {
    return `This WordPress account is not allowed to do that. ${ROLE_HELP}`;
  }
  if (a.code === "rest_no_route") {
    return "This site has the WordPress posts API turned off. Turn it back on in the plugin that disables the REST API, then try again.";
  }
  if (a.code && (a.status === 401 || a.status === 403)) {
    return `The site refused the request.${said} A security plugin usually does this: allow the REST API for logged-in users in its settings, then try again.`;
  }
  if (a.status === 401 && a.passwordPrompt) {
    return "The whole site is behind a password, as staging sites often are. Remove that password, or connect the public site.";
  }
  if (!a.code && (a.challenged || [401, 403, 406, 429, 503].includes(a.status))) {
    const who = /cloudflare/i.test(a.server ?? "") ? "Cloudflare" : "a firewall or the hosting company";
    return `The request was blocked before it reached WordPress, by ${who}. Allow requests to /wp-json/ from the user agent "AltoRank" there, or ask your host to, then try again.`;
  }
  // 405 is how a static host answers a write.
  if (a.status === 404 || (a.status === 405 && !a.code)) {
    return "No WordPress was found at this address. Check the site URL, and include the folder if WordPress is in one (example.com/blog).";
  }
  if (a.status === 413) {
    return "The article is larger than the server accepts. Ask your host to raise the upload limit (post_max_size), then try again.";
  }
  if (a.status >= 500) {
    return `The site had an error of its own (${a.status}).${said} Check that the site opens normally, then try again; if it keeps happening, ask your host for the PHP error log.`;
  }
  return `The site refused the request (${a.status}).${said || " Check that the site is up to date, then try again."}`;
}

// Wordfence turns them off by default and says so on the profile page, with
// this button (read from its 2026 source: views/user/disabled-application-passwords.php).
export const APP_PASSWORDS_OFF =
  "Application passwords are turned off on this site, usually by a security plugin. With Wordfence, open Users, Profile in WordPress, press Edit Wordfence Options and untick \"Disable WordPress application passwords\". Then create one on that same page.";

export const NEEDS_HTTPS =
  "WordPress offers application passwords only over HTTPS. Use the https:// address, or add a certificate to the site first.";

/**
 * Two causes look the same from outside: some sites ignore a wrong application
 * password instead of refusing it, and some servers drop the login on the way
 * in. The likelier one first.
 */
export const LOGIN_NOT_SEEN =
  "WordPress did not recognise the login. Create a new application password under Users, Profile and paste it with that account's username. If a new one fails too, the server removes logins from requests: ask your host to pass the \"Authorization\" header to PHP.";

/** A request that got no answer at all. */
export function explainNetworkError(err: unknown, siteUrl: string): string {
  let host = siteUrl;
  try {
    host = new URL(siteUrl).host;
  } catch {
    // Keep the text as typed.
  }
  const e = err as { name?: string; code?: string; message?: string; cause?: { code?: string } };
  const code = e?.code ?? e?.cause?.code ?? "";
  if (e?.name === "UnsafeUrlError") return e.message ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `${host} could not be found. Check the spelling of the site URL.`;
  if (/CERT|SSL|TLS|SIGNATURE|ISSUER/.test(code)) {
    return `The security certificate of ${host} is not valid, so the login was not sent. Ask your host to renew it, then try again.`;
  }
  if (e?.name === "TimeoutError" || code === "ETIMEDOUT" || /timed out/i.test(e?.message ?? "")) {
    return `${host} took too long to answer. Check that the site opens normally, then try again.`;
  }
  return `${host} could not be reached. Check that the site is online and the address is right, then try again.`;
}
