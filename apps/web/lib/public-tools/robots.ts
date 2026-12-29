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
//     exactly two words. It also reads less of some lines: nothing after a
//     NUL, and nothing past 16,663 bytes. Google's crawlers are judged on
//     that reading. Every other crawler is judged on the RFC's field names
//     and the whole line: we cannot see their parsers, and telling a reader
//     a misspelled rule protects a page when it may not is the costlier
//     mistake. Each line the readings disagree on is listed with what Google
//     makes of it.
//   - Lines end at CR, LF or CRLF; a comment starts at the first "#". Only
//     ASCII whitespace is trimmed, as robots.cc trims it, so a BOM or a
//     no-break space before "Disallow" leaves a line no crawler reads. A
//     leading BOM is skipped; a partial one (EF or EF BB) only by Google,
//     which skips any prefix of it (`googleSkips`).
//   - Groups: consecutive `User-agent` lines share the rules that follow,
//     and only a rule ends the run: a Sitemap or Crawl-delay line between
//     two User-agent lines does not split them (§2.2.4, and Google's docs).
//     A misspelled rule ends it in both readings.
//     A User-agent value names its leading run of letters, "_" and "-", so
//     "googlebot/1.2" and "googlebot*" both name googlebot; `*` alone is the
//     wildcard. A group applies when one of its agents equals the crawler's
//     product token, case-insensitively. Every matching group is merged
//     (§2.2.1); with none, the `*` groups apply; with no `*` either,
//     everything is allowed. Google adds rules per crawler on top (see
//     "Google's crawlers" below): a second token to fall back on, a `*`
//     group some crawlers skip, and fetchers that ignore robots.txt.
//   - Rules: the longest matching pattern wins; on a tie `Allow` wins.
//     `*` matches any run of characters, a trailing `$` anchors the end.
//     An empty `Disallow:` allows everything. /robots.txt itself is always
//     allowed (§2.2.2). For Google, `Allow: /dir/index.html` (or .htm) also
//     allows /dir/ itself (robots.cc, HandleAllow).
//   - Fetching (§2.3.1): up to five redirects; 4xx other than 429 means no
//     file, so everything is allowed; 5xx, 429 or no answer means the file
//     is unreachable, which crawlers first treat as a full disallow
//     (`describeUnreachable` says for how long). Parsing stops at 500 KiB,
//     the minimum the RFC requires crawlers to read.
//
// Two differences from Google are left on purpose. Google parses rule lines
// out of an HTML page served as robots.txt, where this treats the page as no
// file: such a page is almost always an error page, which holds no rule lines.
// And Google's library upper-cases the percent-escapes of a rule but not of
// the URL, so `Disallow: /%7euser` misses /%7euser; this compares escapes
// case-insensitively on both sides, as RFC 3986 (§6.2.2.1) has it.

import type { SafeFetch, SafeFetchResult } from "./safe-fetch";
import { decodeBody, FetchFailedError, UnsafeUrlError } from "./safe-fetch";
import { clip } from "./html";
import { isHtmlPage } from "@/lib/audit/html-utils";
import { DISALLOW_SPELLINGS } from "@/lib/robots/rfc9309";

export const ROBOTS_MAX_BYTES = 500 * 1024;

/** Google keeps the first kMaxLineLen - 1 bytes of a line and drops the rest (robots.cc, Parse: kMaxLineLen = 2083 * 8). */
export const GOOGLE_MAX_LINE_BYTES = 2083 * 8 - 1;

export interface RobotsRule {
  allow: boolean;
  pattern: string;
  /** 1-based line in the file, for "decided by line N". */
  line: number;
  /** Only Google reads this line as this rule: a misspelling, a prefix, a missing colon, or a line it cuts short. */
  googleOnly?: boolean;
  /** Set on the rule Google adds for `Allow: /dir/index.html`: the value as written. `pattern` is then `/dir/$`. */
  asWritten?: string;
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
  ["disallow", DISALLOW_SPELLINGS],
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

// absl::ascii_isspace, the whitespace robots.cc trims. String#trim and \s
// also take U+FEFF, U+00A0, U+2000-U+200A, U+3000 and the line separators,
// which made the tester read lines Google skips.
const ASCII_SPACE = " \t\n\v\f\r";

function trimAscii(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && ASCII_SPACE.includes(s[start])) start++;
  while (end > start && ASCII_SPACE.includes(s[end - 1])) end--;
  return s.slice(start, end);
}

/** A line without its comment, which runs from the first "#", and without the ASCII whitespace around what is left. */
function contentOf(line: string): string {
  const hash = line.indexOf("#");
  return trimAscii(hash < 0 ? line : line.slice(0, hash));
}

/** A line's field and value, split the way Google's parser splits them. */
function splitLine(content: string): Directive | null {
  const at = content.indexOf(":");
  if (at >= 0) {
    const key = trimAscii(content.slice(0, at));
    return key ? { key, value: trimAscii(content.slice(at + 1)), colon: true } : null;
  }
  // Google takes a space or tab for a forgotten colon, but only between
  // exactly two words: "Disallow /private/".
  const m = content.match(/^([^ \t]+)[ \t]+([^ \t]+)$/);
  return m ? { key: trimAscii(m[1]), value: trimAscii(m[2]), colon: false } : null;
}

function sameDirective(a: Directive | null, b: Directive | null): boolean {
  return a === b || (!!a && !!b && a.key === b.key && a.value === b.value && a.colon === b.colon);
}

type Cut = "nul" | "length";

/**
 * The part of a line Google's parser reads (robots.cc, Parse and
 * GetKeyAndValueFrom): its first 16,663 bytes, then up to the first NUL,
 * since it handles the line as a C string. Bytes are counted on the decoded
 * text. A character cut in two keeps its first bytes, percent-encoded, which
 * is how Google escapes them in a pattern.
 */
function googleText(line: string): { text: string; cut?: Cut } {
  let text = line;
  let cut: Cut | undefined;
  if (line.length * 3 > GOOGLE_MAX_LINE_BYTES) {
    const bytes = Buffer.from(line, "utf8");
    if (bytes.length > GOOGLE_MAX_LINE_BYTES) {
      let whole = GOOGLE_MAX_LINE_BYTES;
      while (whole > 0 && (bytes[whole] & 0xc0) === 0x80) whole--;
      const partial = Array.from(bytes.subarray(whole, GOOGLE_MAX_LINE_BYTES), (b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`);
      text = bytes.subarray(0, whole).toString("utf8") + partial.join("");
      cut = "length";
    }
  }
  const nul = text.indexOf("\0");
  return nul < 0 ? { text, cut } : { text: text.slice(0, nul), cut: "nul" };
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

/** The crawler a User-agent value names: `*` alone or before ASCII whitespace, else its leading run of letters, "_" and "-". */
function agentName(value: string): string {
  if (/^\*([ \t\n\v\f\r]|$)/.test(value)) return "*";
  return (value.match(/^[A-Za-z_-]+/)?.[0] ?? "").toLowerCase();
}

interface ReadLine {
  line: number;
  text: string;
  /** The line as RFC 9309 reads it. */
  directive: Directive | null;
  /** The line as Google reads it: `directive`, unless Google cuts the line short or skips a partial BOM, and that changes it. */
  googleDirective: Directive | null;
  google: Field | null;
  standard: Field | null;
  /** Set when Google's cut changes the line: at a NUL, or at 16,663 bytes. */
  cut?: Cut;
}

/** Groups for one reading, and the rules that come before any User-agent line in it. */
function buildGroups(lines: ReadLine[], reading: "google" | "standard"): { groups: RobotsGroup[]; orphans: Set<number> } {
  const groups: RobotsGroup[] = [];
  const orphans = new Set<number>();
  let current: RobotsGroup | null = null;
  let inAgents = false;
  for (const l of lines) {
    const field = l[reading];
    const value = (reading === "google" ? l.googleDirective : l.directive)?.value ?? "";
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
      if (reading === "google" && (l.standard !== field || l.cut)) rule.googleOnly = true;
      current.rules.push(rule);
      // robots.cc, HandleAllow: an Allow whose last path segment starts with
      // "index.htm" also allows the directory itself, and nothing below it.
      const slash = value.lastIndexOf("/");
      if (reading === "google" && rule.allow && slash >= 0 && value.startsWith("/index.htm", slash)) {
        current.rules.push({ allow: true, pattern: `${value.slice(0, slash + 1)}$`, line: l.line, googleOnly: true, asWritten: value });
      }
    } else if (l.directive?.colon && (l.google === "allow" || l.google === "disallow")) {
      inAgents = false; // misspelled: no rule here, but the agents above it do not get the next group's
    }
  }
  return { groups, orphans };
}

const CUT_NOTES: Record<Cut, string> = {
  nul: "Google stops reading this line at its NUL character; other crawlers may read past it",
  length: `Google reads only the first ${GOOGLE_MAX_LINE_BYTES.toLocaleString("en")} bytes of this line; other crawlers may read all of it`,
};

// Characters an editor shows as a space or as nothing, which robots.cc does
// not trim: no-break and typographic spaces, zero-width characters, the line
// separators and the BOM. At the edge of a field or value the line looks
// right and is not, so the note names the character.
const INVISIBLE = new Set([
  0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x200b, 0x200c, 0x200d, 0x2028,
  0x2029, 0x202f, 0x205f, 0x2060, 0x3000, 0xfeff,
]);

/** "U+00A0" when `s` starts (or, with `end`, ends) with an invisible character. */
function invisibleAt(s: string, end = false): string | null {
  const c = s.codePointAt(end ? s.length - 1 : 0);
  return c !== undefined && INVISIBLE.has(c) ? `U+${c.toString(16).toUpperCase().padStart(4, "0")}` : null;
}

/** What crawlers make of a line, or null when it is an ordinary one. */
function noteFor(l: ReadLine, google: Set<number>, standard: Set<number>): string | null {
  if (l.cut) return CUT_NOTES[l.cut];
  if (!l.directive) return "not a field: value line, so crawlers skip it";
  if (!l.google) {
    const hidden = invisibleAt(l.directive.key);
    if (hidden) return `starts with ${hidden}, an invisible character, so crawlers do not read it as a field`;
    const key = l.directive.key.toLowerCase();
    return GOOGLE_IGNORES.get(key) ?? (KNOWN_OTHER_FIELDS.has(key) ? null : "not a field crawlers read, so they skip it");
  }
  if (google.has(l.line)) return "a rule before any User-agent line, so crawlers skip it";
  if (l.standard !== l.google) {
    const reads = `Google reads this as ${FIELD_NAMES[l.google]}: ${l.googleDirective?.value ?? ""}; other crawlers may skip it`;
    return l.google === "sitemap" ? reads : `${reads}, so the tester applies it to Google's crawlers only`;
  }
  if (standard.has(l.line)) return "only Google's crawlers get this rule: the User-agent line above it is written in a way only Google reads";
  const value = l.directive.value;
  const first = invisibleAt(value);
  const last = invisibleAt(value, true);
  if (first || last) return `its value ${first ? "starts" : "ends"} with ${first ?? last}, an invisible character crawlers keep as part of the value`;
  return null;
}

/**
 * Both readings of a file. `googleSkips` is how many characters at the start
 * of `body` only Google skips: a partial byte order mark (loadRobotsTxt).
 */
export function parseRobotsTxt(body: string, googleSkips = 0): ParsedRobots {
  const lines: ReadLine[] = [];
  body
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, i) => {
      const content = contentOf(raw);
      if (!content) return;
      const directive = splitLine(content);
      let googleDirective = directive;
      const g = googleText(i === 0 && googleSkips ? raw.slice(googleSkips) : raw);
      if (g.text !== raw) {
        const googleContent = contentOf(g.text);
        const read = googleContent ? splitLine(googleContent) : null;
        if (!sameDirective(read, directive)) googleDirective = read;
      }
      const cut = g.cut && googleDirective !== directive ? g.cut : undefined;
      lines.push({
        line: i + 1,
        text: trimAscii(raw).slice(0, 200),
        directive,
        googleDirective,
        google: googleDirective && googleField(googleDirective.key),
        standard: directive && standardField(directive),
        ...(cut ? { cut } : {}),
      });
    });

  const google = buildGroups(lines, "google");
  const standard = buildGroups(lines, "standard");
  const sitemaps = lines.filter((l) => l.google === "sitemap" && l.googleDirective?.value).map((l) => l.googleDirective!.value);
  const notes = lines.flatMap((l) => {
    const note = noteFor(l, google.orphans, standard.orphans);
    return note ? [{ line: l.line, text: l.text, note }] : [];
  });
  return { groups: standard.groups, googleGroups: google.groups, sitemaps, notes };
}

// ── Google's crawlers ─────────────────────────────────────────────────────────
//
// Beyond the parser, Google documents per crawler what robots.txt means to it
// (developers.google.com/crawling/docs/crawlers-fetchers, read 2026-12-06:
// common and special-case crawlers updated 2026-12-04, user-triggered
// fetchers 2026-11-27). This matters for a token typed into the tester; the
// default list's two Google tokens, Googlebot and Google-Extended, have none
// of these rules.

/**
 * Crawlers listed with a second token. Google applies "the group with the
 * most specific user agent that matches the crawler's user agent": the
 * crawler's own group, else the second token's, else `*`.
 */
const GOOGLE_SECOND_TOKEN: ReadonlyMap<string, string> = new Map([
  ["googlebot-image", "Googlebot"],
  ["googlebot-video", "Googlebot"],
  ["googlebot-news", "Googlebot"],
  ["google-inspectiontool", "Googlebot"],
  ["google-cloudvertexbot", "Googlebot"],
  ["googleother-image", "GoogleOther"],
  ["googleother-video", "GoogleOther"],
]);

/** Special-case crawlers for which "The global user agent (*) is ignored." */
const GOOGLE_SKIPS_STAR = new Set(["adsbot-google", "adsbot-google-mobile", "mediapartners-google"]);

/** User-triggered fetchers, which "generally ignore robots.txt rules", by the token in their user agent (former ones too). */
const GOOGLE_USER_TRIGGERED = [
  "APIs-Google",
  "Google-CWS",
  "FeedFetcher-Google",
  "Google-GeminiNotebook",
  "Google-NotebookLM",
  "Google-Agent",
  "AppEngine-Google",
  "Google-Apps-Script",
  "Google-Cloud-Tasks",
  "GoogleImageProxy",
  "Google-Lens",
  "GoogleMessages",
  "Google-Pinpoint",
  "GoogleProducer",
  "Google-Read-Aloud",
  "google-speakr",
  "Google-Site-Verification",
  "Google Web Preview",
  "Chrome-Lighthouse",
];

/** Special-case crawlers whose robots.txt entry reads "ignores robots.txt rules". */
const GOOGLE_SPECIAL_IGNORING = [
  "Google-analytics-postbacks",
  "Google-Calendar-Importer",
  "GoogleDocs",
  "Google-Edu",
  "Google-Safety",
  "pageburst",
  "PlayStore-Google",
];

const IGNORES_ROBOTS: ReadonlyMap<string, string> = new Map([
  ...GOOGLE_USER_TRIGGERED.map((t) => [t.toLowerCase(), "a user-triggered fetcher; Google says these generally ignore robots.txt"] as const),
  ...GOOGLE_SPECIAL_IGNORING.map((t) => [t.toLowerCase(), "a special-case crawler; Google says it ignores robots.txt"] as const),
]);

/** Every Google token those pages name, for finding one in a full user-agent string. */
export const GOOGLE_TOKENS: readonly string[] = [
  "Googlebot",
  "Googlebot-Image",
  "Googlebot-Video",
  "Googlebot-News",
  "Google-InspectionTool",
  "GoogleOther",
  "GoogleOther-Image",
  "GoogleOther-Video",
  "Google-CloudVertexBot",
  "Google-Extended",
  "AdsBot-Google",
  "AdsBot-Google-Mobile",
  "Mediapartners-Google",
  "Storebot-Google",
  ...GOOGLE_SPECIAL_IGNORING,
  ...GOOGLE_USER_TRIGGERED,
];

/**
 * The product token of a user agent: "GPTBot" from "GPTBot", from
 * "GPTBot/1.1" and from a full browser-shaped string when `known` lists it
 * or it follows "compatible;". Otherwise the string's first token.
 */
export function productToken(userAgent: string, known: readonly string[] = []): string {
  const ua = userAgent.trim();
  if (/^[A-Za-z_-]+$/.test(ua)) return ua;
  const lower = ua.toLowerCase();
  // `*` is no product token, and unescaped it made a pattern that matched every string.
  const hit = known
    .filter((k) => k !== "*")
    .sort((a, b) => b.length - a.length)
    .find((k) => new RegExp(`(^|[^a-z-])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z-]|$)`).test(lower));
  if (hit) return hit;
  const compatible = ua.match(/compatible;\s*([A-Za-z_-]+)/i)?.[1];
  if (compatible) return compatible;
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

/**
 * Whether a rule's pattern matches a path from its start: `*` matches any run
 * of characters, a final `$` the end of the path (robots.cc, Matches). Each
 * piece between `*`s is found leftmost, in order, and a match exists exactly
 * when that finds one, so a rule costs about one pass over the path. A regex
 * built from the pattern backtracked instead, exponentially in the number of
 * `*`s: `Disallow: /*a*a*a*a*a*a*a*a*a*a*b` held the thread for 27 seconds on
 * a 40-character path.
 */
function patternMatches(pattern: string, path: string): boolean {
  const p = normalisePath(pattern);
  const target = normalisePath(path);
  const anchored = p.endsWith("$");
  const pieces = (anchored ? p.slice(0, -1) : p).split("*");
  const first = pieces[0];
  if (!target.startsWith(first)) return false;
  if (pieces.length === 1) return !anchored || target.length === first.length;
  let at = first.length;
  for (let i = 1; i < pieces.length - 1; i++) {
    const found = target.indexOf(pieces[i], at);
    if (found < 0) return false;
    at = found + pieces[i].length;
  }
  const last = pieces[pieces.length - 1];
  return anchored ? target.length - last.length >= at && target.endsWith(last) : target.indexOf(last, at) >= 0;
}

export interface RobotsVerdict {
  /** Whether the crawler may fetch the URL. True for a fetcher that ignores robots.txt. */
  allowed: boolean;
  /** The rule that decided, or null when no rule matched (or no group applied). */
  rule: RobotsRule | null;
  /** Which group applied: the crawler's token, the token Google falls back to, "*", or null when none. */
  group: string | null;
  /** Why no rule decides, when there is more to say than "no rule matches". */
  reason?: string;
  /** How Google's crawler rules chose the group: a second token's group, or the `*` group skipped. */
  groupNote?: string;
  /** Google says this crawler fetches whatever robots.txt says, so the file decides nothing. */
  ignoresRobots?: boolean;
}

/** Path plus query, which is what a rule is matched against. */
export function robotsTarget(url: string): string {
  try {
    const u = new URL(url);
    // WHATWG gives "/a?" the same empty `search` as "/a", but a rule tells
    // them apart (Disallow: /*? matches only the first), so a bare "?" comes
    // from the URL as written, up to the fragment.
    const query = u.search || (u.href.split("#", 1)[0].endsWith("?") ? "?" : "");
    return (u.pathname || "/") + query;
  } catch {
    return url;
  }
}

/** Google's crawlers all carry "Google" in their token: Googlebot, Google-Extended, AdsBot-Google, Storebot-Google. */
export function isGoogleCrawler(token: string): boolean {
  return /google/i.test(token);
}

/** The verdict for a fetcher Google says ignores robots.txt, or null. */
function ignoringVerdict(token: string): RobotsVerdict | null {
  const reason = IGNORES_ROBOTS.get(token.toLowerCase());
  return reason ? { allowed: true, rule: null, group: null, reason, ignoresRobots: true } : null;
}

/** The groups that apply to a crawler, with Google's per-crawler rules (see GOOGLE_SECOND_TOKEN, GOOGLE_SKIPS_STAR). */
function selectGroups(groups: RobotsGroup[], token: string): { applicable: RobotsGroup[]; group: string | null; groupNote?: string } {
  const naming = (agent: string) => groups.filter((g) => g.agents.includes(agent));
  const t = token.toLowerCase();
  const own = naming(t);
  if (own.length) return { applicable: own, group: token };
  const second = GOOGLE_SECOND_TOKEN.get(t);
  const theirs = second ? naming(second.toLowerCase()) : [];
  if (second && theirs.length) return { applicable: theirs, group: second, groupNote: `${token} has no group, so Google applies ${second}'s` };
  const star = naming("*");
  if (star.length && GOOGLE_SKIPS_STAR.has(t)) return { applicable: [], group: null, groupNote: `${token} ignores the * group` };
  return { applicable: star, group: star.length ? "*" : null };
}

export function evaluateRobots(parsed: ParsedRobots, token: string, pathAndQuery: string): RobotsVerdict {
  const ignores = ignoringVerdict(token);
  if (ignores) return ignores;
  const { applicable, group, groupNote } = selectGroups(isGoogleCrawler(token) ? parsed.googleGroups : parsed.groups, token);
  const chosen = groupNote ? { group, groupNote } : { group };
  if (pathAndQuery === "/robots.txt") return { allowed: true, rule: null, ...chosen, reason: "/robots.txt itself is always allowed" };

  let best: RobotsRule | null = null;
  for (const g of applicable) {
    for (const rule of g.rules) {
      if (!patternMatches(rule.pattern, pathAndQuery)) continue;
      const len = normalisePath(rule.pattern).length;
      const bestLen = best ? normalisePath(best.pattern).length : -1;
      if (len > bestLen || (len === bestLen && rule.allow && !best?.allow)) best = rule;
    }
  }
  return { allowed: best ? best.allow : true, rule: best, ...chosen };
}

export function describeRule(rule: RobotsRule | null): string {
  if (!rule) return "no rule matches";
  const field = rule.allow ? "Allow" : "Disallow";
  if (rule.asWritten) return `${field}: ${clip(rule.asWritten, 200)} (line ${rule.line}, which Google also applies to ${clip(rule.pattern.slice(0, -1), 200)})`;
  return `${field}: ${clip(rule.pattern, 200)} (line ${rule.line}${rule.googleOnly ? ", as Google reads it" : ""})`;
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

/**
 * How many characters at the start of the decoded body only Google skips.
 * robots.cc skips any leading prefix of the UTF-8 BOM, a byte at a time (EF,
 * EF BB or EF BB BF), before line 1. Decoded, a partial one is U+FFFD (and a
 * whole one under another charset is "ï»¿"), which other crawlers read as
 * part of line 1. So the prefix is measured on the bytes: a U+FFFD that came
 * from any other bytes stays in Google's reading too. A whole BOM decoded as
 * UTF-8 is U+FEFF, which parseRobotsTxt skips for every crawler.
 */
function googleSkips(res: SafeFetchResult): number {
  const b = res.bodyBuffer;
  const bom = b[0] !== 0xef ? 0 : b[1] !== 0xbb ? 1 : b[2] !== 0xbf ? 2 : 3;
  if (!bom) return 0;
  const rest = decodeBody(b.subarray(bom), res.headers["content-type"]);
  const skipped = res.body.length - rest.length - (res.body.startsWith("\uFEFF") ? 1 : 0);
  return skipped > 0 && res.body.endsWith(rest) ? skipped : 0;
}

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
    if (isHtmlPage(res.body)) {
      return { url, state: "missing", status: res.status, body: res.body, parsed: EMPTY, truncated: res.truncated, finalUrl: res.url, error: "served an HTML page, not a robots.txt file" };
    }
    return { url, state: "fetched", status: res.status, body: res.body, parsed: parseRobotsTxt(res.body, googleSkips(res)), truncated: res.truncated, finalUrl: res.url };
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
  const ignores = ignoringVerdict(token);
  if (ignores) return { ...ignores, summary: `ignores robots.txt: ${ignores.reason}` };
  if (load.state === "unreachable") {
    return { allowed: false, rule: null, group: null, summary: "blocked: robots.txt could not be read, which crawlers treat as a full disallow at first" };
  }
  if (load.state === "missing") {
    return { allowed: true, rule: null, group: null, summary: "allowed: no robots.txt" };
  }
  const v = evaluateRobots(load.parsed, token, robotsTarget(pageUrl));
  const via = v.group === null ? "no group applies" : v.group === "*" ? "group *" : `group ${v.group}`;
  return { ...v, summary: `${v.allowed ? "allowed" : "blocked"}: ${v.reason ?? describeRule(v.rule)}, ${via}${v.groupNote ? ` (${v.groupNote})` : ""}` };
}
