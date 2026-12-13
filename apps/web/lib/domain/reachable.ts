// ---------------------------------------------------------------------------
// Is there a site at this domain at all?
// ---------------------------------------------------------------------------
//
// Until this, the only thing standing between a typo and a 30-day content plan
// was a regex (app/actions/workspaces.ts). It checks the *shape* of a hostname,
// so `stripdemo.altorank.test` passes it perfectly - and `.test` is reserved by
// RFC 2606 and can never resolve, anywhere, for anyone.
//
// What happened next is the part worth fixing: onboarding's phases gate on
// `!domain`, never on whether the previous phase learned anything, so a site
// that could not be read still produced keywords, a page check, a planned month
// and a first draft, every one of them rendered as a green tick. The product
// told somebody it had read 42 pages of a site that does not exist.
//
// Two verdicts, because the failures are not equally certain:
//
//   `no-dns`  - the name resolves to nothing. This is not a judgement call:
//               there is no host. Block it, and say so at the field.
//   `no-http` - it resolves, but nothing answered. Warn, do not block:
//               Cloudflare and most WAFs refuse unknown bots, and a customer
//               whose site is real but shy must still be able to sign up.
//               Blocking here would reject paying customers to catch typos.
//
// Cheap enough to run on blur: one DNS lookup, then at most one HEAD and one
// GET, all with a short timeout.

// A site served on `www.` alone (2026-12-11): the form strips `www.`, the bare
// name had no address, and the person was told their domain "does not
// resolve" however they typed it. So when the bare name has no address, or
// has one and nothing behind it, `www.` is asked the same questions, and when
// it is the one that answers the verdict carries it as `host`: the name to
// store, since every later read builds its address from the stored domain.

import { promises as dns } from "node:dns";
import { DOMAIN_PATTERN, normalizeDomain } from "./shape";
import { isPrivateHost } from "@/lib/audit/lenient-fetch";

export type DomainReachability =
  /**
   * `landed`: where the site's redirects ended, when that is another host (lib/domain/own-site.ts reads it).
   * `host`: the name the site is served from when that is not the bare domain (`www.acme.com`). Store this one.
   */
  | { ok: true; verdict: "live"; url: string; landed?: string; host?: string }
  | { ok: true; verdict: "no-http"; reason: string; host?: string }
  | { ok: false; verdict: "no-dns"; reason: string }
  | { ok: false; verdict: "invalid"; reason: string };

/** Long enough for a slow origin, short enough to sit in a form's blur handler. */
const DNS_TIMEOUT_MS = 3_000;
const HTTP_TIMEOUT_MS = 5_000;

/**
 * Hostname shape only. The same rule as `createWorkspaceSchema` and the
 * signup form (lib/domain/shape.ts), so a domain can never pass one check
 * and fail the other.
 */
const HOSTNAME = DOMAIN_PATTERN;

/** `https://www.Acme.com/pricing?x=1` -> `acme.com`. Same normalisation the schema applies. */
export const normaliseDomain = normalizeDomain;

/**
 * TLDs that are reserved and can never resolve (RFC 2606, RFC 6761). Checked
 * before DNS because the answer is knowable without a lookup, and because a
 * resolver on a developer's machine may happily answer `.test` from
 * /etc/hosts while nobody else on the internet can.
 */
const RESERVED_TLDS = new Set(["test", "example", "invalid", "localhost", "local"]);

/** The host a followed fetch ended on, when it is not the domain asked for (or its www). */
function landedHost(finalUrl: string | undefined, domain: string): string | null {
  try {
    const host = new URL(finalUrl ?? "").hostname.toLowerCase().replace(/^www\./, "");
    return host && host !== domain ? host : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
  ]);
}

/**
 * Does a site exist here?
 *
 * Never throws: every failure is a verdict, because the caller is a form field
 * and an exception there reads as "our fault" when it is usually "your typo".
 */
export async function checkDomainReachable(input: string): Promise<DomainReachability> {
  const domain = normaliseDomain(input);

  // `E2E_STUBS` stands in for the outside world, DNS included: every e2e domain
  // is `*.altorank.test` precisely because it resolves to nothing. Read from
  // the environment directly rather than importing lib/e2e/stubs, which pulls
  // the fact-checker, the tiptap converter and the crawler in behind it - a
  // heavy graph to drag into a server action for one boolean, and enough on a
  // cold import to blow a unit test's timeout.
  if (process.env.E2E_STUBS === "1") {
    return { ok: true, verdict: "live", url: `https://${domain}` };
  }

  if (!HOSTNAME.test(domain)) {
    return { ok: false, verdict: "invalid", reason: "Enter a domain like acme.com" };
  }

  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (RESERVED_TLDS.has(tld)) {
    return {
      ok: false,
      verdict: "no-dns",
      reason: `.${tld} is a reserved name that cannot exist on the public internet. Use the domain your site is actually served from.`,
    };
  }

  const www = `www.${domain}`;
  let host = domain;
  // A public name that resolves to a private address is not a website
  // anyone else can read, and reading it from here would be reading our own
  // network (2026-12-11: a name that resolved to 127.0.0.1 passed signup and
  // was fetched). Asked of each name before anything is sent to it.
  const inside: DomainReachability = {
    ok: false,
    verdict: "no-dns",
    reason: "That domain points at a private or local address, and only websites on the public internet can be set up.",
  };
  const bare = await resolution(domain);
  if (bare === "inside") return inside;
  if (bare === "none") {
    // The bare name has no address. A site served on www alone is still a site.
    const viaWww = await resolution(www);
    if (viaWww === "inside") return inside;
    if (viaWww === "none") {
      return {
        ok: false,
        verdict: "no-dns",
        reason: "That domain does not resolve. Check the spelling, or use the domain your site is served from.",
      };
    }
    host = www;
  }
  const served = (h: string) => (h === domain ? {} : { host: h });

  // It exists. Whether it answers us is a softer question - see the note above.
  let answer = await answers(host, domain, ["HEAD", "GET"]);
  // The bare name has an address and nothing came back from it at all (no
  // server, or a certificate made for www): asked once on www. A refusal is
  // an answer, and a firewall that turns us away does so on both names, so
  // that case costs no second wait.
  if (answer === "silent" && host === domain && (await resolution(www)) === "public") {
    const viaWww = await answers(www, domain, ["GET"]);
    if (typeof viaWww === "object") {
      answer = viaWww;
      host = www;
    }
  }
  if (typeof answer === "object") {
    return { ok: true, verdict: "live", url: `https://${host}`, ...(answer.landed ? { landed: answer.landed } : {}), ...served(host) };
  }

  return {
    ok: true,
    verdict: "no-http",
    reason:
      "The domain exists but did not answer us. If it is behind Cloudflare or a firewall that is expected, and setup will continue - but we may not be able to read the site.",
    ...served(host),
  };
}

/**
 * What `host` resolves to: nothing, an address on the public internet, or
 * one inside a network (private, loopback, link-local). One of several
 * answers being inside is enough. ALTORANK_ALLOW_PRIVATE_FETCH=1, a
 * self-hosted install reading its own LAN, takes every address as public.
 */
async function resolution(host: string): Promise<"none" | "public" | "inside"> {
  let found: string[];
  try {
    const records = await withTimeout(dns.lookup(host, { all: true }), DNS_TIMEOUT_MS, "DNS");
    found = records.map((r) => r.address);
  } catch {
    return "none";
  }
  if (!found.length) return "none";
  if (process.env.ALTORANK_ALLOW_PRIVATE_FETCH !== "1" && found.some((address) => typeof address === "string" && isPrivateHost(address))) return "inside";
  return "public";
}

/**
 * What `host` said to a request: where it landed when it answered with a
 * page, "refused" when it answered with anything else, "silent" when nothing
 * came back.
 */
async function answers(host: string, domain: string, methods: readonly ("HEAD" | "GET")[]): Promise<{ landed: string | null } | "refused" | "silent"> {
  let heard = false;
  for (const method of methods) {
    try {
      const res = await withTimeout(
        fetch(`https://${host}`, {
          method,
          redirect: "follow",
          headers: { "user-agent": "AltoRankBot/1.0 (+https://altorank.co)" },
        }),
        HTTP_TIMEOUT_MS,
        method,
      );
      if (res.ok) return { landed: landedHost(res.url, domain) };
      heard = true;
    } catch {
      // Try the next method, then fall through to the soft verdict.
    }
  }
  return heard ? "refused" : "silent";
}
