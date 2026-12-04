// ---------------------------------------------------------------------------
// robots.txt for the public tools: RFC 9309, and Google's reading of it
// ---------------------------------------------------------------------------
//
// lib/robots/rfc9309.ts began as a copy of this parser (PR #243) and serves
// /check and the site crawl. This one is the tester's: it reports the line
// that decided, and where Google reads a file differently from the RFC.
//
//   - Two readings of one file. Google's parser (github.com/google/robotstxt,
//     robots.cc) accepts what RFC 9309 does not: a field name by its prefix
//     ("Disallowed:"), five misspellings of Disallow, "useragent" and "user
//     agent", "site-map", and a space for a missing colon when the line is
//     exactly two words. Google's crawlers are judged on that reading. Every
//     other crawler is judged on the RFC's field names: we cannot see their
//     parsers, and telling a reader a misspelled rule protects a page when
//     it may not is the costlier mistake. Each line the readings disagree on
//     is listed with what Google makes of it.
//   - Groups: consecutive `User-agent` lines share the rules that follow,
//     and only a rule ends the run: a Sitemap or Crawl-delay line between
//     two User-agent lines does not split them (§2.2.4, and Google's docs).
//     A User-agent value names its leading run of letters, "_" and "-", so
//     "googlebot/1.2" and "googlebot*" both name googlebot; `*` alone is the
//     wildcard. A group applies when one of its agents equals the crawler's
//     product token, case-insensitively. Every matching group is merged
//     (§2.2.1); with none, the `*` groups apply; with no `*` either,
//     everything is allowed.
//   - Rules: the longest matching pattern wins; on a tie `Allow` wins.
//     `*` matches any run of characters, a trailing `$` anchors the end.
//     An empty `Disallow:` allows everything. /robots.txt itself is always
//     allowed (§2.2.2).
//   - Fetching (§2.3.1): up to five redirects; 4xx other than 429 means no
//     file, so everything is allowed; 5xx, 429 or no answer means the file
//     is unreachable, which crawlers first treat as a full disallow
//     (`describeUnreachable` says for how long). Parsing stops at 500 KiB,
//     the minimum the RFC requires crawlers to read.

import type { SafeFetch } from "./safe-fetch";
import { FetchFailedError, UnsafeUrlError } from "./safe-fetch";

export const ROBOTS_MAX_BYTES = 500 * 1024;

export interface RobotsRule {
  allow: boolean;
  pattern: string;
  /** 1-based line in the file, for "decided by line N". */
  line: number;
  /** Only Google reads this line as a rule: a misspelling, a prefix or a missing colon. */
  googleOnly?: boolean;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  line: number;
}

/** A line crawlers read differently or skip, with what they make of it. */
export interface RobotsLineNote {
  line: number;
  text: string;
  note: string;
}

export interface ParsedRobots {
  /** Groups by RFC 9309's field names: how every crawler but Google's is judged. */
  groups: RobotsGroup[];
  /** Groups as Google's parser builds them. The same as `groups` unless a line is spelled in a way only Google reads. */
  googleGroups: RobotsGroup[];
  /** Sitemap URLs as Google reads them, "site-map" included. */
  sitemaps: string[];
  notes: RobotsLineNote[];
}

type Field = "user-agent" | "allow" | "disallow" | "sitemap";

const FIELD_NAMES: Record<Field, string> = { "user-agent": "User-agent", allow: "Allow", disallow: "Disallow", sitemap: "Sitemap" };

// Google matches a field name by prefix, case-insensitively, and accepts
// these misspellings (robots.cc, kAllowFrequentTypos). Allow has none.
const GOOGLE_FIELD_PREFIXES: ReadonlyArray<readonly [Field, readonly string[]]> = [
  ["user-agent", ["user-agent", "useragent", "user agent"]],
  ["allow", ["allow"]],
  ["disallow", ["disallow", "dissallow", "dissalow", "disalow", "diasllow", "disallaw"]],
  ["sitemap", ["sitemap", "site-map"]],
];

// Fields people expect Google to obey and it does not.
const GOOGLE_IGNORES = new Map([
  ["crawl-delay", "Google ignores Crawl-delay"],
  ["noindex", "Google ignores noindex in robots.txt; it reads noindex only in a robots meta tag or an X-Robots-Tag header"],
]);

// Other crawlers' extensions, not worth a note.
const KNOWN_OTHER_FIELDS = new Set(["host", "clean-param", "request-rate", "visit-time", "content-signal"]);

interface Directive {
  key: string;
  value: string;
  colon: boolean;
}

/** A line's field and value, split the way Google's parser splits them. */
function splitLine(content: string): Directive | null {
  const at = content.indexOf(":");
  if (at >= 0) {
    const key = content.slice(0, at).trim();
    return key ? { key, value: content.slice(at + 1).trim(), colon: true } : null;
  }
  // Google takes a space or tab for a forgotten colon, but only between
  // exactly two words: "Disallow /private/".
  const m = content.match(/^([^ \t]+)[ \t]+([^ \t]+)$/);
  return m ? { key: m[1], value: m[2], colon: false } : null;
}

function googleField(key: string): Field | null {
  const k = key.toLowerCase();
  return GOOGLE_FIELD_PREFIXES.find(([, prefixes]) => prefixes.some((p) => k.startsWith(p)))?.[0] ?? null;
}

/** RFC 9309: the field name exactly, then a colon. */
function standardField(d: Directive): Field | null {
  const k = d.key.toLowerCase();
  return d.colon && Object.hasOwn(FIELD_NAMES, k) ? (k as Field) : null;
}

/** The crawler a User-agent value names: `*`, or its leading run of letters, "_" and "-". */
function agentName(value: string): string {
  if (/^\*(\s|$)/.test(value)) return "*";
  return (value.match(/^[A-Za-z_-]+/)?.[0] ?? "").toLowerCase();
}

interface ReadLine {
  line: number;
  text: string;
  directive: Directive | null;
  google: Field | null;
  standard: Field | null;
}

/** Groups for one reading, and the rules that come before any User-agent line in it. */
function buildGroups(lines: ReadLine[], reading: "google" | "standard"): { groups: RobotsGroup[]; orphans: Set<number> } {
  const groups: RobotsGroup[] = [];
  const orphans = new Set<number>();
  let current: RobotsGroup | null = null;
  let inAgents = false;
  for (const l of lines) {
    const field = l[reading];
    const value = l.directive?.value ?? "";
    if (field === "user-agent") {
      if (!inAgents || !current) {
        current = { agents: [], rules: [], line: l.line };
        groups.push(current);
      }
      const agent = agentName(value);
      if (agent) current.agents.push(agent);
      inAgents = true;
    } else if (field === "allow" || field === "disallow") {
      if (!current) {
        orphans.add(l.line);
        continue;
      }
      inAgents = false;
      if (!value) continue;
      const rule: RobotsRule = { allow: field === "allow", pattern: value, line: l.line };
      if (l.standard !== field) rule.googleOnly = true;
      current.rules.push(rule);
    }
  }
  return { groups, orphans };
}

/** What crawlers make of a line, or null when it is an ordinary one. */
function noteFor(l: ReadLine, google: Set<number>, standard: Set<number>): string | null {
  if (!l.directive) return "not a field: value line, so crawlers skip it";
  if (!l.google) {
    const key = l.directive.key.toLowerCase();
    return GOOGLE_IGNORES.get(key) ?? (KNOWN_OTHER_FIELDS.has(key) ? null : "not a field crawlers read, so they skip it");
  }
  if (google.has(l.line)) return "a rule before any User-agent line, so crawlers skip it";
  if (l.standard !== l.google) {
    const reads = `Google reads this as ${FIELD_NAMES[l.google]}: ${l.directive.value}; other crawlers may skip it`;
    return l.google === "sitemap" ? reads : `${reads}, so the tester applies it to Google's crawlers only`;
  }
  if (standard.has(l.line)) return "only Google's crawlers get this rule: the User-agent line above it is written in a way only Google reads";
  return null;
}

export function parseRobotsTxt(body: string): ParsedRobots {
  const lines: ReadLine[] = [];
  body
    .replace(/^﻿/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, i) => {
      const content = raw.replace(/#.*$/, "").trim();
      if (!content) return;
      const directive = splitLine(content);
      lines.push({
        line: i + 1,
        text: raw.trim().slice(0, 200),
        directive,
        google: directive && googleField(directive.key),
        standard: directive && standardField(directive),
      });
    });

  const google = buildGroups(lines, "google");
  const standard = buildGroups(lines, "standard");
  const sitemaps = lines.filter((l) => l.google === "sitemap" && l.directive?.value).map((l) => l.directive!.value);
  const notes = lines.flatMap((l) => {
    const note = noteFor(l, google.orphans, standard.orphans);
    return note ? [{ line: l.line, text: l.text, note }] : [];
  });
  return { groups: standard.groups, googleGroups: google.groups, sitemaps, notes };
}

/**
 * The product token of a user agent: "GPTBot" from "GPTBot", from
 * "GPTBot/1.1" and from a full browser-shaped string when `known` lists it.
 */
export function productToken(userAgent: string, known: readonly string[] = []): string {
  const ua = userAgent.trim();
  if (/^[A-Za-z_-]+$/.test(ua)) return ua;
  const lower = ua.toLowerCase();
  const hit = [...known].sort((a, b) => b.length - a.length).find((k) => new RegExp(`(^|[^a-z-])${k.toLowerCase()}([^a-z-]|$)`).test(lower));
  if (hit) return hit;
  return ua.split(/[\s/;()]/).find(Boolean) ?? ua;
}

/** Normalise percent-escapes to upper case and encode non-ASCII, for both sides of a match. */
function normalisePath(s: string): string {
  return s
    .replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase())
    .replace(/[\u0080-\u{10FFFF}]/gu, (c) => {
      try {
        return encodeURIComponent(c);
      } catch {
        return c; // a lone surrogate: leave it, it can only match itself
      }
    });
}

function patternMatches(pattern: string, path: string): boolean {
  const p = normalisePath(pattern);
  const anchored = p.endsWith("$");
  const body = anchored ? p.slice(0, -1) : p;
  const escaped = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}${anchored ? "$" : ""}`).test(normalisePath(path));
}

export interface RobotsVerdict {
  allowed: boolean;
  /** The rule that decided, or null when no rule matched (or no group applied). */
  rule: RobotsRule | null;
  /** Which group applied: the agent name as written in the file, "*", or null when none. */
  group: string | null;
}

/** Path plus query, which is what a rule is matched against. */
export function robotsTarget(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname || "/") + u.search;
  } catch {
    return url;
  }
}

/** Google's crawlers all carry "Google" in their token: Googlebot, Google-Extended, AdsBot-Google, Storebot-Google. */
export function isGoogleCrawler(token: string): boolean {
  return /google/i.test(token);
}

export function evaluateRobots(parsed: ParsedRobots, token: string, pathAndQuery: string): RobotsVerdict {
  const t = token.toLowerCase();
  const groups = isGoogleCrawler(token) ? parsed.googleGroups : parsed.groups;
  let applicable = groups.filter((g) => g.agents.includes(t));
  let group: string | null = applicable.length ? token : null;
  if (!applicable.length) {
    applicable = groups.filter((g) => g.agents.includes("*"));
    group = applicable.length ? "*" : null;
  }
  if (pathAndQuery === "/robots.txt") return { allowed: true, rule: null, group };

  let best: RobotsRule | null = null;
  for (const g of applicable) {
    for (const rule of g.rules) {
      if (!patternMatches(rule.pattern, pathAndQuery)) continue;
      const len = normalisePath(rule.pattern).length;
      const bestLen = best ? normalisePath(best.pattern).length : -1;
      if (len > bestLen || (len === bestLen && rule.allow && !best?.allow)) best = rule;
    }
  }
  return { allowed: best ? best.allow : true, rule: best, group };
}

export function describeRule(rule: RobotsRule | null): string {
  if (!rule) return "no rule matches";
  return `${rule.allow ? "Allow" : "Disallow"}: ${rule.pattern} (line ${rule.line}${rule.googleOnly ? ", as Google reads it" : ""})`;
}

// ── fetching ──────────────────────────────────────────────────────────────────

export type RobotsState =
  /** A file was read. Its rules apply. */
  | "fetched"
  /** 4xx (not 429): no file, everything is allowed. */
  | "missing"
  /** 5xx, 429 or no answer: crawlers start by fetching nothing (`describeUnreachable`). */
  | "unreachable";

export interface RobotsLoad {
  url: string;
  state: RobotsState;
  status: number | null;
  body: string;
  parsed: ParsedRobots;
  truncated: boolean;
  /** Where the file actually came from, after redirects. */
  finalUrl: string;
  error?: string;
}

const EMPTY: ParsedRobots = { groups: [], googleGroups: [], sitemaps: [], notes: [] };

export async function loadRobotsTxt(
  pageUrl: string,
  fetch: SafeFetch,
  opts: { signal?: AbortSignal; userAgent?: string } = {},
): Promise<RobotsLoad> {
  const url = `${new URL(pageUrl).origin}/robots.txt`;
  try {
    const res = await fetch(url, {
      signal: opts.signal,
      userAgent: opts.userAgent,
      maxBytes: ROBOTS_MAX_BYTES,
      maxRedirects: 5,
      headers: { Accept: "text/plain,*/*;q=0.5" },
    });
    if (res.status >= 500 || res.status === 429) {
      return { url, state: "unreachable", status: res.status, body: "", parsed: EMPTY, truncated: false, finalUrl: res.url };
    }
    if (res.status >= 400 || res.status < 200 || res.status >= 300) {
      return { url, state: "missing", status: res.status, body: "", parsed: EMPTY, truncated: false, finalUrl: res.url };
    }
    // A 200 that is an HTML page is a soft 404: the site's error page. Rules
    // parsed out of markup are nonsense, so it counts as no file.
    if (/^\s*<(!doctype|html|head|body)/i.test(res.body)) {
      return { url, state: "missing", status: res.status, body: res.body, parsed: EMPTY, truncated: res.truncated, finalUrl: res.url, error: "served an HTML page, not a robots.txt file" };
    }
    return { url, state: "fetched", status: res.status, body: res.body, parsed: parseRobotsTxt(res.body), truncated: res.truncated, finalUrl: res.url };
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw err;
    const reason = err instanceof FetchFailedError ? err.message : "the request failed";
    // §2.3.1.2: a file not reached within five redirects MAY be treated as
    // unavailable, which allows everything, rather than as unreachable.
    if (/redirected more than|redirects in a loop/.test(reason)) {
      return { url, state: "missing", status: null, body: "", parsed: EMPTY, truncated: false, finalUrl: url, error: reason };
    }
    return { url, state: "unreachable", status: null, body: "", parsed: EMPTY, truncated: false, finalUrl: url, error: reason };
  }
}

/**
 * What an unreachable robots.txt means, for as long as it lasts. RFC 9309
 * §2.3.1.4: assume a complete disallow, and after a long outage (its example
 * is 30 days) either treat the file as missing or keep a cached copy. Google
 * documents which it does, and it depends on the error: an HTTP status gets
 * the cached copy, a DNS or network failure does not
 * (developers.google.com/search/docs/crawling-indexing/robots/robots_txt).
 */
export function describeUnreachable(load: Pick<RobotsLoad, "status" | "error">): string {
  const why = load.status ? `HTTP ${load.status}` : (load.error ?? "no answer");
  const google = load.status
    ? "Google stops crawling for 12 hours, then follows its last good copy of the file for up to 30 days (or stays out if it has none). " +
      "After about 30 days it crawls as if there were no robots.txt, if the rest of the site answers."
    : "Google generally stops crawling the site until it can fetch the file.";
  return `could not be read (${why}). Crawlers treat that as a full disallow at first. ${google}`;
}

/** The verdict for one crawler, with the unreachable/missing states folded in. */
export function robotsVerdictFor(load: RobotsLoad, token: string, pageUrl: string): RobotsVerdict & { summary: string } {
  if (load.state === "unreachable") {
    return { allowed: false, rule: null, group: null, summary: "blocked: robots.txt could not be read, which crawlers treat as a full disallow at first" };
  }
  if (load.state === "missing") {
    return { allowed: true, rule: null, group: null, summary: "allowed: no robots.txt" };
  }
  const v = evaluateRobots(load.parsed, token, robotsTarget(pageUrl));
  const via = v.group === null ? "no group applies" : v.group === "*" ? "group *" : `group ${v.group}`;
  return { ...v, summary: `${v.allowed ? "allowed" : "blocked"}: ${describeRule(v.rule)}, ${via}` };
}
