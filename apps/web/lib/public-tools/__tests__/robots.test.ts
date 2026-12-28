import { describe, it, expect } from "vitest";
import {
  describeRule,
  describeUnreachable,
  evaluateRobots,
  GOOGLE_MAX_LINE_BYTES,
  GOOGLE_TOKENS,
  loadRobotsTxt,
  parseRobotsTxt,
  productToken,
  robotsTarget,
  robotsVerdictFor,
  type RobotsLoad,
} from "../robots";
import { fakeFetch } from "./fake-fetch";
import { decodeBody, FetchFailedError } from "../safe-fetch";

const v = (file: string, token: string, path: string) => evaluateRobots(parseRobotsTxt(file), token, path);

/** A fetched file, for robotsVerdictFor. */
const fetched = (file: string): RobotsLoad => ({
  url: "https://x.com/robots.txt",
  state: "fetched",
  status: 200,
  body: file,
  parsed: parseRobotsTxt(file),
  truncated: false,
  finalUrl: "https://x.com/robots.txt",
});

describe("RFC 9309 matching", () => {
  it("longest match wins, whatever the order", () => {
    const f = "User-agent: *\nAllow: /p\nDisallow: /\n";
    expect(v(f, "x", "/page").allowed).toBe(true);
    expect(v(f, "x", "/other").allowed).toBe(false);
    expect(v("User-agent: *\nDisallow: /folder/page\nAllow: /folder\n", "x", "/folder/page").allowed).toBe(false);
  });

  it("Allow wins an exact tie", () => {
    const r = v("User-agent: *\nDisallow: /page\nAllow: /page\n", "x", "/page");
    expect(r.allowed).toBe(true);
    expect(r.rule?.line).toBe(3);
  });

  it("supports * and the $ anchor", () => {
    const f = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /private*/secret\n";
    expect(v(f, "x", "/a/b.pdf").allowed).toBe(false);
    expect(v(f, "x", "/a/b.pdf?x=1").allowed).toBe(true);
    expect(v(f, "x", "/private-area/secret").allowed).toBe(false);
  });

  it("matches the query string too", () => {
    expect(v("User-agent: *\nDisallow: /*?sort=\n", "x", "/list?sort=asc").allowed).toBe(false);
  });

  it("an empty Disallow allows everything", () => {
    expect(v("User-agent: *\nDisallow:\n", "x", "/anything").allowed).toBe(true);
  });

  it("a named group replaces * entirely", () => {
    const f = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\n";
    expect(v(f, "GPTBot", "/x")).toMatchObject({ allowed: true, group: "GPTBot" });
    expect(v(f, "ClaudeBot", "/x")).toMatchObject({ allowed: false, group: "*" });
  });

  it("matches the agent case-insensitively and exactly, not by substring", () => {
    const f = "User-agent: googlebot-image\nDisallow: /\n";
    expect(v(f, "Googlebot", "/").allowed).toBe(true);
    expect(v("User-agent: GOOGLEBOT\nDisallow: /\n", "Googlebot", "/").allowed).toBe(false);
  });

  it("groups consecutive user-agent lines, and merges repeated groups", () => {
    const f = "User-agent: a\nUser-agent: b\nDisallow: /x\n\nUser-agent: b\nDisallow: /y\n";
    expect(v(f, "a", "/x").allowed).toBe(false);
    expect(v(f, "b", "/x").allowed).toBe(false);
    expect(v(f, "b", "/y").allowed).toBe(false);
    expect(v(f, "a", "/y").allowed).toBe(true);
  });

  it("strips versions from agent names", () => {
    expect(v("User-agent: GPTBot/1.0\nDisallow: /\n", "GPTBot", "/").allowed).toBe(false);
  });

  it("always allows /robots.txt, and says that is why", () => {
    expect(v("User-agent: *\nDisallow: /\n", "x", "/robots.txt")).toMatchObject({ allowed: true, rule: null, reason: "/robots.txt itself is always allowed" });
    expect(robotsVerdictFor(fetched("User-agent: *\nDisallow: /\n"), "Googlebot", "https://x.com/robots.txt").summary).toBe(
      "allowed: /robots.txt itself is always allowed, group *",
    );
    // Only the file itself: a query makes it another URL.
    expect(v("User-agent: *\nDisallow: /\n", "x", "/robots.txt?x=1").allowed).toBe(false);
  });

  it("no group and no * group allows everything", () => {
    expect(v("User-agent: other\nDisallow: /\n", "x", "/")).toMatchObject({ allowed: true, group: null });
  });

  it("normalises percent-encoding case and non-ASCII paths", () => {
    expect(v("User-agent: *\nDisallow: /caf%c3%a9\n", "x", "/caf%C3%A9").allowed).toBe(false);
    expect(v("User-agent: *\nDisallow: /café\n", "x", "/caf%C3%A9").allowed).toBe(false);
  });

  it("collects sitemaps, ignores comments and CRLF, and notes the lines crawlers skip", () => {
    const p = parseRobotsTxt("﻿User-agent: * # all\r\nDisallow: /a\r\nSitemap: https://x.com/s.xml\r\nthis is junk\r\nCrawl-delay: 5\r\n");
    expect(p.sitemaps).toEqual(["https://x.com/s.xml"]);
    expect(p.groups[0].rules).toHaveLength(1);
    expect(p.notes).toEqual([
      { line: 4, text: "this is junk", note: "not a field: value line, so crawlers skip it" },
      { line: 5, text: "Crawl-delay: 5", note: "Google ignores Crawl-delay" },
    ]);
  });

  it("does not end a group at a Sitemap or Crawl-delay line (§2.2.4)", () => {
    // Google's own example: both a and b are disallowed.
    const f = "user-agent: a\nsitemap: https://example.com/sitemap.xml\n\nuser-agent: b\ndisallow: /\n";
    expect(v(f, "a", "/x").allowed).toBe(false);
    expect(v(f, "b", "/x").allowed).toBe(false);
    expect(v("User-agent: Googlebot\nCrawl-delay: 5\nUser-agent: b\nDisallow: /\n", "Googlebot", "/x").allowed).toBe(false);
    // A rule still ends the run of User-agent lines.
    expect(v("User-agent: a\nDisallow: /a\nUser-agent: b\nDisallow: /b\n", "a", "/b").allowed).toBe(true);
  });
});

describe("User-agent values", () => {
  it("name their leading run of letters, _ and -", () => {
    for (const value of ["Googlebot*", "googlebot/1.2", "Googlebot, Bingbot", "Googlebot (main)"]) {
      expect(v(`User-agent: ${value}\nDisallow: /\n`, "Googlebot", "/x")).toMatchObject({ allowed: false, group: "Googlebot" });
    }
    expect(v("User-agent: GPTBot*\nDisallow: /\n", "GPTBot", "/x")).toMatchObject({ allowed: false, group: "GPTBot" });
  });

  it("read * alone or before a space as the wildcard, and *Googlebot as nobody", () => {
    expect(v("User-agent: * everyone else\nDisallow: /\n", "GPTBot", "/x")).toMatchObject({ allowed: false, group: "*" });
    expect(v("User-agent: *Googlebot\nDisallow: /\n", "Googlebot", "/x")).toMatchObject({ allowed: true, group: null });
  });
});

describe("Google's reading (robots.cc, kAllowFrequentTypos)", () => {
  it("reads the misspellings of Disallow, and its prefix, for Google's crawlers only", () => {
    for (const key of ["Dissallow", "dissalow", "DISALOW", "Diasllow", "disallaw", "Disallowed"]) {
      const f = `User-agent: *\n${key}: /private/\n`;
      expect(v(f, "Googlebot", "/private/x")).toMatchObject({ allowed: false, group: "*", rule: { line: 2, googleOnly: true } });
      expect(v(f, "Google-Extended", "/private/x").allowed).toBe(false);
      expect(v(f, "GPTBot", "/private/x")).toMatchObject({ allowed: true, rule: null, group: "*" });
    }
  });

  it("says what Google makes of the line, and which line decided", () => {
    const p = parseRobotsTxt("User-agent: *\nDissallow: /private/\n");
    expect(p.notes).toEqual([
      {
        line: 2,
        text: "Dissallow: /private/",
        note: "Google reads this as Disallow: /private/; other crawlers may skip it, so the tester applies it to Google's crawlers only",
      },
    ]);
    expect(describeRule(evaluateRobots(p, "Googlebot", "/private/x").rule)).toBe("Disallow: /private/ (line 2, as Google reads it)");
  });

  it("reads a missing colon when the line is exactly two words", () => {
    const f = "User-agent: *\nDisallow /private/\n";
    expect(v(f, "Googlebot", "/private/x").allowed).toBe(false);
    expect(v(f, "GPTBot", "/private/x").allowed).toBe(true);
    expect(parseRobotsTxt(f).notes[0]).toMatchObject({ line: 2, note: expect.stringMatching(/^Google reads this as Disallow: \/private\/;/) });
    expect(v("User-agent Googlebot\nDisallow: /\n", "Googlebot", "/x").allowed).toBe(false);

    const three = parseRobotsTxt("User-agent: *\nDisallow /a /b\n");
    expect(evaluateRobots(three, "Googlebot", "/a").allowed).toBe(true);
    expect(three.notes[0].note).toBe("not a field: value line, so crawlers skip it");
  });

  it("reads useragent and user agent as User-agent for Google's crawlers only", () => {
    for (const key of ["Useragent", "User agent"]) {
      const f = `${key}: *\nDisallow: /admin/\n`;
      expect(v(f, "Googlebot", "/admin/")).toMatchObject({ allowed: false, group: "*" });
      expect(v(f, "GPTBot", "/admin/")).toMatchObject({ allowed: true, group: null });
      expect(parseRobotsTxt(f).notes.map((n) => n.note)).toEqual([
        "Google reads this as User-agent: *; other crawlers may skip it, so the tester applies it to Google's crawlers only",
        "only Google's crawlers get this rule: the User-agent line above it is written in a way only Google reads",
      ]);
    }
  });

  it("reads site-map as a sitemap", () => {
    const p = parseRobotsTxt("Site-map: https://x.com/s.xml\n");
    expect(p.sitemaps).toEqual(["https://x.com/s.xml"]);
    expect(p.notes[0].note).toBe("Google reads this as Sitemap: https://x.com/s.xml; other crawlers may skip it");
  });

  it("reads User_agent as nothing, like Google and the RFC", () => {
    const f = "User_agent: *\nDisallow: /\n";
    expect(v(f, "Googlebot", "/x").allowed).toBe(true);
    expect(v(f, "GPTBot", "/x").allowed).toBe(true);
    expect(parseRobotsTxt(f).notes.map((n) => n.note)).toEqual([
      "not a field crawlers read, so they skip it",
      "a rule before any User-agent line, so crawlers skip it",
    ]);
  });

  it("notes Crawl-delay and noindex, which Google ignores, and leaves other extensions alone", () => {
    const p = parseRobotsTxt("User-agent: *\nCrawl-delay: 5\nNoindex: /x\nHost: x.com\nContent-Signal: ai-train=no\nconstructor: x\n");
    expect(p.notes.map((n) => [n.line, n.note])).toEqual([
      [2, "Google ignores Crawl-delay"],
      [3, expect.stringMatching(/^Google ignores noindex in robots\.txt/)],
      [6, "not a field crawlers read, so they skip it"],
    ]);
  });
});

describe("describeUnreachable", () => {
  it("says crawlers start with a full disallow, and what Google does after, by cause", () => {
    const http = describeUnreachable({ status: 503 });
    expect(http).toBe(
      "could not be read (HTTP 503). Crawlers treat that as a full disallow at first. " +
        "Google stops crawling for 12 hours, then follows its last good copy of the file for up to 30 days (or stays out if it has none). " +
        "After about 30 days it crawls as if there were no robots.txt, if the rest of the site answers.",
    );
    const network = describeUnreachable({ status: null, error: "timed out" });
    expect(network).toBe(
      "could not be read (timed out). Crawlers treat that as a full disallow at first. Google generally stops crawling the site until it can fetch the file.",
    );
  });
});

describe("productToken", () => {
  it("reads a token from a full user-agent string", () => {
    expect(productToken("GPTBot")).toBe("GPTBot");
    expect(productToken("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)", ["GPTBot", "Googlebot"])).toBe("GPTBot");
    expect(productToken("MyCrawler/2.0 (+https://x)")).toBe("MyCrawler");
  });

  it("does not read every unknown agent as * when the known list holds it", () => {
    // `*` went into the RegExp unescaped, and (^|[^a-z-])*([^a-z-]|$) matches any string.
    const known = ["Googlebot", "GPTBot", "*"];
    expect(productToken("Googlebot-Image/1.0", known)).toBe("Googlebot-Image");
    expect(productToken("facebookexternalhit/1.1", known)).toBe("facebookexternalhit");
    expect(productToken("AdsBot-Google (+http://www.google.com/adsbot.html)", known)).toBe("AdsBot-Google");
    expect(productToken("*", known)).toBe("*");
  });

  it("takes the token after compatible; in a browser-shaped string", () => {
    expect(productToken("Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)", ["Googlebot", "*"])).toBe("YandexBot");
  });

  it("finds Google's tokens in their documented user-agent strings", () => {
    const cases: Array<[string, string]> = [
      ["Mozilla/5.0 (compatible; Google-InspectionTool/1.0)", "Google-InspectionTool"],
      ["Mozilla/5.0 (X11; Linux x86_64; Storebot-Google/1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z Safari/537.36", "Storebot-Google"],
      [
        "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)",
        "AdsBot-Google-Mobile",
      ],
      ["FeedFetcher-Google; (+http://www.google.com/feedfetcher.html)", "FeedFetcher-Google"],
      ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; Google Web Preview) Chrome/W.X.Y.Z Safari/537.36", "Google Web Preview"],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z Safari/537.36 Chrome-Lighthouse", "Chrome-Lighthouse"],
    ];
    for (const [ua, token] of cases) expect(productToken(ua, GOOGLE_TOKENS)).toBe(token);
  });
});

describe("Google's crawlers beyond the parser (developers.google.com/crawling/docs/crawlers-fetchers)", () => {
  it("AdsBot-Google, AdsBot-Google-Mobile and Mediapartners-Google ignore the * group", () => {
    for (const token of ["AdsBot-Google", "AdsBot-Google-Mobile", "Mediapartners-Google"]) {
      expect(v("User-agent: *\nDisallow: /\n", token, "/x")).toMatchObject({ allowed: true, rule: null, group: null, groupNote: `${token} ignores the * group` });
      const own = `User-agent: ${token}\nDisallow: /ads/\n\nUser-agent: *\nDisallow: /\n`;
      expect(v(own, token, "/ads/x")).toMatchObject({ allowed: false, group: token });
      expect(v(own, token, "/x").allowed).toBe(true);
    }
    expect(v("User-agent: *\nDisallow: /\n", "Googlebot", "/x").allowed).toBe(false);
    // With no * group there is nothing to skip, and nothing to say.
    expect(v("User-agent: other\nDisallow: /\n", "AdsBot-Google", "/x")).toEqual({ allowed: true, rule: null, group: null });
  });

  it("a crawler with a second token follows that token's group when it has none of its own", () => {
    const file = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nAllow: /\n";
    for (const token of ["Googlebot-Image", "Googlebot-Video", "Googlebot-News", "Google-InspectionTool", "Google-CloudVertexBot"]) {
      expect(v(file, token, "/x")).toMatchObject({ allowed: false, group: "Googlebot", groupNote: `${token} has no group, so Google applies Googlebot's` });
    }
    expect(v("User-agent: GoogleOther\nDisallow: /\n", "GoogleOther-Image", "/x")).toMatchObject({ allowed: false, group: "GoogleOther" });
    expect(v("User-agent: GoogleOther\nDisallow: /\n", "GoogleOther-Video", "/x")).toMatchObject({ allowed: false, group: "GoogleOther" });
  });

  it("only the most specific group applies: a crawler's own group is not merged with its second token's", () => {
    const file = "User-agent: Googlebot-Image\nDisallow: /photos/\n\nUser-agent: Googlebot\nDisallow: /\n";
    expect(v(file, "Googlebot-Image", "/x")).toMatchObject({ allowed: true, group: "Googlebot-Image" });
    expect(v(file, "Googlebot-Image", "/photos/a.jpg").allowed).toBe(false);
    // No group for either: *.
    expect(v("User-agent: *\nDisallow: /\n", "Googlebot-Image", "/x")).toMatchObject({ allowed: false, group: "*" });
  });

  it("GoogleOther has no second token: Google's own example sends it to *, not to Googlebot", () => {
    const file = "User-agent: googlebot-news\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\n\nUser-agent: googlebot\nDisallow: /c\n";
    expect(v(file, "GoogleOther", "/b")).toMatchObject({ allowed: false, group: "*" });
    expect(v(file, "GoogleOther", "/c").allowed).toBe(true);
    expect(v(file, "Googlebot-News", "/a")).toMatchObject({ allowed: false, group: "Googlebot-News" });
    expect(v(file, "Googlebot-News", "/c").allowed).toBe(true);
  });

  it("says a user-triggered fetcher or Google-Safety ignores robots.txt instead of judging it", () => {
    const file = "User-agent: *\nDisallow: /\n";
    for (const token of ["FeedFetcher-Google", "Google-Read-Aloud", "Google-Site-Verification", "Google-Agent", "Chrome-Lighthouse"]) {
      expect(v(file, token, "/x")).toEqual({
        allowed: true,
        rule: null,
        group: null,
        reason: "a user-triggered fetcher; Google says these generally ignore robots.txt",
        ignoresRobots: true,
      });
    }
    expect(v(file, "Google-Safety", "/x")).toMatchObject({ ignoresRobots: true, reason: "a special-case crawler; Google says it ignores robots.txt" });
    expect(v(file, "google-safety", "/x").ignoresRobots).toBe(true);
    // Whatever state the file is in.
    const down: RobotsLoad = { ...fetched(""), state: "unreachable", status: 503, parsed: parseRobotsTxt("") };
    expect(robotsVerdictFor(down, "FeedFetcher-Google", "https://x.com/x")).toMatchObject({
      allowed: true,
      summary: "ignores robots.txt: a user-triggered fetcher; Google says these generally ignore robots.txt",
    });
  });

  it("leaves Googlebot, Storebot-Google and Google-Extended to the file", () => {
    for (const token of ["Googlebot", "Storebot-Google", "Google-Extended"]) {
      expect(v("User-agent: *\nDisallow: /\n", token, "/x")).toEqual({ allowed: false, rule: { allow: false, pattern: "/", line: 2 }, group: "*" });
    }
  });
});

describe("Whitespace and line ends, as robots.cc reads them", () => {
  it("trims ASCII whitespace only, so an invisible character before a value or field is part of it", () => {
    // NBSP, BOM and U+3000 are not whitespace to Google's parser: the rule matches no real URL, or the line is no field.
    expect(v("User-agent: *\nDisallow:\u00a0/a\n", "Googlebot", "/a").allowed).toBe(true);
    expect(v("User-agent: *\nDisallow:\u00a0/a\n", "GPTBot", "/a").allowed).toBe(true);
    expect(v("User-agent: *\nDisallow: /a\u3000\n", "Googlebot", "/a").allowed).toBe(true);
    expect(v("User-agent: *\n\uFEFFDisallow: /\n", "Googlebot", "/").allowed).toBe(true);
    expect(parseRobotsTxt("User-agent: *\n\uFEFFDisallow: /\n").notes).toEqual([
      { line: 2, text: "\uFEFFDisallow: /", note: "starts with U+FEFF, an invisible character, so crawlers do not read it as a field" },
    ]);
    expect(v("User-agent:\u00a0Googlebot\nDisallow: /\n", "Googlebot", "/x").allowed).toBe(true);
  });

  it("names an invisible character at the edge of a value, since the line looks right", () => {
    const note = (file: string) => parseRobotsTxt(file).notes.map((n) => [n.line, n.note]);
    expect(note("User-agent: *\nDisallow:\u00a0/a\n")).toEqual([[2, "its value starts with U+00A0, an invisible character crawlers keep as part of the value"]]);
    expect(note("User-agent: *\nDisallow: /a\u3000\n")).toEqual([[2, "its value ends with U+3000, an invisible character crawlers keep as part of the value"]]);
    expect(note("User-agent:\u200bGooglebot\nDisallow: /\n")).toEqual([[1, "its value starts with U+200B, an invisible character crawlers keep as part of the value"]]);
    expect(note("User-agent: *\nDisallow: /a\u00a0b\n")).toEqual([]);
  });

  it("still trims tabs, vertical tabs and form feeds", () => {
    expect(v("User-agent: *\n\tDisallow: /a \t\v\f\n", "Googlebot", "/a")).toMatchObject({ allowed: false, rule: { pattern: "/a" } });
    expect(v("User-agent: *\nDisallow /a\v\n", "Googlebot", "/a")).toMatchObject({ allowed: false, rule: { pattern: "/a" } });
  });

  it("reads * as the wildcard before ASCII whitespace only", () => {
    expect(v("User-agent: *\vrest\nDisallow: /\n", "GPTBot", "/x")).toMatchObject({ allowed: false, group: "*" });
    expect(v("User-agent: *\u00a0\nDisallow: /\n", "GPTBot", "/x")).toMatchObject({ allowed: true, group: null });
  });

  it("skips one leading BOM, not two", () => {
    expect(v("\uFEFFUser-agent: *\nDisallow: /\n", "Googlebot", "/").allowed).toBe(false);
    expect(v("\uFEFF\uFEFFUser-agent: *\nDisallow: /\n", "Googlebot", "/").allowed).toBe(true);
  });

  it("ends a comment at the line end even past U+2028 or U+2029", () => {
    for (const sep of ["\u2028", "\u2029"]) {
      const file = `User-agent: *\nDisallow: /a # x${sep}y\n`;
      expect(v(file, "Googlebot", "/a")).toMatchObject({ allowed: false, rule: { pattern: "/a" } });
      expect(v(file, "GPTBot", "/a").allowed).toBe(false);
    }
  });

  it("stops Google's reading of a line at a NUL, and says so", () => {
    const file = "User-agent: *\nDisallow: /a\0b\n";
    const p = parseRobotsTxt(file);
    expect(evaluateRobots(p, "Googlebot", "/a/x")).toMatchObject({ allowed: false, rule: { pattern: "/a", line: 2, googleOnly: true } });
    expect(describeRule(evaluateRobots(p, "Googlebot", "/a").rule)).toBe("Disallow: /a (line 2, as Google reads it)");
    expect(evaluateRobots(p, "GPTBot", "/a").allowed).toBe(true);
    expect(p.notes).toEqual([{ line: 2, text: "Disallow: /a\0b", note: "Google stops reading this line at its NUL character; other crawlers may read past it" }]);
    // A NUL that changes nothing, in a comment, gets no note.
    expect(parseRobotsTxt("User-agent: *\nDisallow: /a # \0\n").notes).toEqual([]);
  });
});

describe("Google's line limit (robots.cc, kMaxLineLen)", () => {
  const rule = "Disallow: /";
  const fill = (n: number) => "b".repeat(n - rule.length);

  it("reads only the first 16,663 bytes of a line for Google's crawlers, and says so", () => {
    expect(GOOGLE_MAX_LINE_BYTES).toBe(16_663);
    const file = `User-agent: *\n${rule}${fill(GOOGLE_MAX_LINE_BYTES)}c\n`;
    const p = parseRobotsTxt(file);
    const path = `/${fill(GOOGLE_MAX_LINE_BYTES)}d`;
    expect(evaluateRobots(p, "Googlebot", path)).toMatchObject({ allowed: false, rule: { line: 2, googleOnly: true } });
    expect(evaluateRobots(p, "Googlebot", path).rule?.pattern).toHaveLength(GOOGLE_MAX_LINE_BYTES - "Disallow: ".length);
    expect(evaluateRobots(p, "GPTBot", path).allowed).toBe(true);
    expect(p.notes).toEqual([
      { line: 2, text: file.split("\n")[1].slice(0, 200), note: "Google reads only the first 16,663 bytes of this line; other crawlers may read all of it" },
    ]);
  });

  it("leaves a line of exactly 16,663 bytes alone", () => {
    const p = parseRobotsTxt(`User-agent: *\n${rule}${fill(GOOGLE_MAX_LINE_BYTES)}\n`);
    expect(p.notes).toEqual([]);
    expect(p.googleGroups).toEqual(p.groups);
  });

  it("keeps the first bytes of a character the limit cuts, percent-encoded as Google escapes them", () => {
    // "ツ" is E3 83 84: the limit falls after its first byte.
    const file = `User-agent: *\n${rule}${fill(GOOGLE_MAX_LINE_BYTES - 1)}ツ\n`;
    const p = parseRobotsTxt(file);
    expect(evaluateRobots(p, "Googlebot", `/${fill(GOOGLE_MAX_LINE_BYTES - 1)}%E3%83%84`).allowed).toBe(false);
    expect(evaluateRobots(p, "Googlebot", `/${fill(GOOGLE_MAX_LINE_BYTES - 1)}x`).allowed).toBe(true);
    expect(evaluateRobots(p, "Googlebot", `/${fill(GOOGLE_MAX_LINE_BYTES - 1)}%E3%83%84`).rule?.pattern.endsWith("%E3")).toBe(true);
  });

  it("notes nothing when the cut falls in a comment", () => {
    expect(parseRobotsTxt(`User-agent: *\nDisallow: /a # ${"x".repeat(20_000)}\n`).notes).toEqual([]);
  });

  it("shortens a long pattern in the deciding rule", () => {
    const p = parseRobotsTxt(`User-agent: *\nDisallow: /${"b".repeat(1000)}\n`);
    expect(describeRule(evaluateRobots(p, "GPTBot", `/${"b".repeat(1000)}`).rule)).toBe(`Disallow: /${"b".repeat(198)}… (line 2)`);
  });
});

describe("Google's Allow: …/index.html (robots.cc, HandleAllow)", () => {
  it("also allows the directory itself, for Google's crawlers", () => {
    const file = "User-agent: *\nDisallow: /\nAllow: /index.html\n";
    expect(describeRule(v(file, "Googlebot", "/").rule)).toBe("Allow: /index.html (line 3, which Google also applies to /)");
    expect(v(file, "Googlebot", "/").allowed).toBe(true);
    expect(v(file, "GPTBot", "/").allowed).toBe(false);
    expect(v(file, "Googlebot", "/index.html")).toMatchObject({ allowed: true, rule: { pattern: "/index.html", line: 3 } });
    // The directory only: not below it, not with a query.
    expect(v(file, "Googlebot", "/x").allowed).toBe(false);
    expect(v(file, "Googlebot", "/?q=1").allowed).toBe(false);
  });

  it("works for .htm and a subdirectory, and not for other pages", () => {
    const file = "User-agent: *\nDisallow: /\nAllow: /blog/index.htm\nAllow: /shop/index.php\n";
    expect(v(file, "Googlebot", "/blog/").allowed).toBe(true);
    expect(v(file, "Googlebot", "/blog/post").allowed).toBe(false);
    expect(v(file, "Googlebot", "/shop/").allowed).toBe(false);
  });
});

describe("robotsTarget", () => {
  it("keeps a bare ? that WHATWG's search drops", () => {
    expect(robotsTarget("https://x.com/a?")).toBe("/a?");
    expect(robotsTarget("https://x.com/a?#f")).toBe("/a?");
    expect(robotsTarget("https://x.com/a")).toBe("/a");
    expect(robotsTarget("https://x.com/a?b=1#f")).toBe("/a?b=1");
    expect(robotsTarget("https://x.com/a#f?")).toBe("/a");
  });

  it("so a rule can tell /a? from /a", () => {
    expect(robotsVerdictFor(fetched("User-agent: *\nDisallow: /*?\n"), "Googlebot", "https://x.com/a?").allowed).toBe(false);
    expect(robotsVerdictFor(fetched("User-agent: *\nDisallow: /*?\n"), "GPTBot", "https://x.com/a").allowed).toBe(true);
    expect(robotsVerdictFor(fetched("User-agent: *\nDisallow: /a$\n"), "Googlebot", "https://x.com/a?").allowed).toBe(true);
  });
});

describe("Pattern matching", () => {
  it("handles a pattern full of * without backtracking", () => {
    // A regex built from the 8-star pattern took 2.6 s on this 41-character path, and 27 s with two more `*a`.
    const timed = (stars: number, length: number) => {
      const file = parseRobotsTxt(`User-agent: *\nDisallow: /${"*a".repeat(stars)}*b\n`);
      const start = performance.now();
      const verdict = evaluateRobots(file, "x", `/${"a".repeat(length)}`);
      return { allowed: verdict.allowed, ms: performance.now() - start };
    };
    expect(timed(8, 40).ms).toBeLessThan(500);
    const big = timed(500, 2000);
    expect(big.allowed).toBe(true);
    expect(big.ms).toBeLessThan(500);
  });

  it("decides exactly what a regex built from the pattern decides", () => {
    // mulberry32: the same random cases every run.
    let seed = 393;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(random() * chars.length)]).join("");
    const byRegex = (pattern: string, path: string) => {
      const anchored = pattern.endsWith("$");
      const body = (anchored ? pattern.slice(0, -1) : pattern).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
      return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
    };
    for (let i = 0; i < 5000; i++) {
      const pattern = `/${pick("ab*$?", Math.floor(random() * 7))}`;
      const path = `/${pick("ab$?", Math.floor(random() * 8))}`;
      expect(v(`User-agent: *\nDisallow: ${pattern}\n`, "x", path).allowed, `${pattern} on ${path}`).toBe(!byRegex(pattern, path));
    }
  });
});

describe("loadRobotsTxt: availability per RFC 9309 §2.3.1", () => {
  const page = "https://x.com/some/page";
  it("404 means no file: everything allowed", async () => {
    const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { status: 404 } }));
    expect(load.state).toBe("missing");
    expect(robotsVerdictFor(load, "GPTBot", page).allowed).toBe(true);
  });

  it("5xx and 429 mean unreachable: nothing allowed", async () => {
    for (const status of [503, 429]) {
      const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { status } }));
      expect(load.state).toBe("unreachable");
      expect(robotsVerdictFor(load, "GPTBot", page)).toMatchObject({
        allowed: false,
        summary: "blocked: robots.txt could not be read, which crawlers treat as a full disallow at first",
      });
    }
  });

  it("a network failure is unreachable", async () => {
    const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": new FetchFailedError("timed out", "u") }));
    expect(load.state).toBe("unreachable");
  });

  it("too many redirects is unavailable, not unreachable", async () => {
    const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": new FetchFailedError("it redirected more than 5 times", "u") }));
    expect(load.state).toBe("missing");
  });

  it("an HTML 200 is a soft 404", async () => {
    const xhtml = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { body: `<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "x">\n<html><pre>\nUser-agent: *\nDisallow: /` } }));
    expect(xhtml.state).toBe("missing");
    const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { body: "<!doctype html><p>Not found</p>" } }));
    expect(load.state).toBe("missing");
  });

  it("a real file is parsed and applied to the page path", async () => {
    const load = await loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { body: "User-agent: GPTBot\nDisallow: /some/\n" } }));
    const verdict = robotsVerdictFor(load, "GPTBot", page);
    expect(verdict.allowed).toBe(false);
    expect(verdict.summary).toMatch(/Disallow: \/some\/ \(line 2\), group GPTBot/);
  });
});

describe("loadRobotsTxt: a byte order mark, whole or cut short", () => {
  const page = "https://x.com/";
  const file = "User-agent: *\nDisallow: /\n";
  const served = (prefix: number[], contentType?: string) => {
    const buf = Buffer.concat([Buffer.from(prefix), Buffer.from(file)]);
    const headers: Record<string, string> = contentType ? { "content-type": contentType } : {};
    return loadRobotsTxt(page, fakeFetch({ "https://x.com/robots.txt": { body: decodeBody(buf, contentType), bodyBuffer: buf, headers } }));
  };

  it("Google skips a partial BOM (EF or EF BB) and reads line 1; other crawlers read it as junk", async () => {
    for (const prefix of [[0xef], [0xef, 0xbb]]) {
      const load = await served(prefix);
      expect(load.body.startsWith("\uFFFD")).toBe(true);
      expect(robotsVerdictFor(load, "Googlebot", page)).toMatchObject({ allowed: false, summary: "blocked: Disallow: / (line 2), group *" });
      expect(robotsVerdictFor(load, "GPTBot", page)).toMatchObject({ allowed: true, group: null });
      expect(load.parsed.notes).toEqual([
        {
          line: 1,
          text: "\uFFFDUser-agent: *",
          note: "Google reads this as User-agent: *; other crawlers may skip it, so the tester applies it to Google's crawlers only",
        },
        { line: 2, text: "Disallow: /", note: "only Google's crawlers get this rule: the User-agent line above it is written in a way only Google reads" },
      ]);
    }
  });

  it("every crawler skips a whole BOM", async () => {
    const load = await served([0xef, 0xbb, 0xbf]);
    expect(robotsVerdictFor(load, "Googlebot", page).allowed).toBe(false);
    expect(robotsVerdictFor(load, "GPTBot", page).allowed).toBe(false);
    expect(load.parsed.notes).toEqual([]);
  });

  it("Google skips a whole BOM under another charset, where other crawlers decode it as text", async () => {
    const load = await served([0xef, 0xbb, 0xbf], "text/plain; charset=windows-1252");
    expect(robotsVerdictFor(load, "Googlebot", page).allowed).toBe(false);
    expect(robotsVerdictFor(load, "GPTBot", page).allowed).toBe(true);
  });

  it("skips only a prefix of the BOM: EF 11 BF still breaks line 1, and so does any other U+FFFD", async () => {
    for (const prefix of [[0xef, 0x11, 0xbf], [0xff]]) {
      const load = await served(prefix);
      expect(robotsVerdictFor(load, "Googlebot", page).allowed).toBe(true);
      expect(load.parsed.notes.map((n) => n.note)).toEqual(["not a field crawlers read, so they skip it", "a rule before any User-agent line, so crawlers skip it"]);
    }
  });
});
