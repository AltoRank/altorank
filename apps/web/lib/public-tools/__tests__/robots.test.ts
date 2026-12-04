import { describe, it, expect } from "vitest";
import { describeRule, describeUnreachable, evaluateRobots, loadRobotsTxt, parseRobotsTxt, productToken, robotsVerdictFor } from "../robots";
import { fakeFetch } from "./fake-fetch";
import { FetchFailedError } from "../safe-fetch";

const v = (file: string, token: string, path: string) => evaluateRobots(parseRobotsTxt(file), token, path);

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

  it("always allows /robots.txt", () => {
    expect(v("User-agent: *\nDisallow: /\n", "x", "/robots.txt").allowed).toBe(true);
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
