import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blockedCrawlers, CHECK_IMPACT } from "../agent-readiness";
import { AI_CRAWLERS, AI_SEARCH_CRAWLERS, OTHER_AI_CRAWLERS, crawlerVerdict } from "../ai-crawlers";

describe("crawlerVerdict", () => {
  it("passes a site that blocks only training crawlers, and still says so", () => {
    expect(crawlerVerdict(["GPTBot", "CCBot"])).toEqual({
      passed: true,
      detail: "AI search crawlers allowed. Blocked, but not used for AI search: GPTBot, CCBot",
    });
  });

  it("fails a site that blocks a search crawler, and names the assistant it costs", () => {
    expect(crawlerVerdict(["OAI-SearchBot"])).toEqual({ passed: false, detail: "blocked: OAI-SearchBot (ChatGPT search)" });
    expect(crawlerVerdict(["PerplexityBot", "GPTBot"])).toEqual({
      passed: false,
      detail: "blocked: PerplexityBot (Perplexity). Also blocked, but not used for AI search: GPTBot",
    });
  });

  it("says Google-Extended is training and the Gemini app in one switch", () => {
    expect(crawlerVerdict(["Google-Extended"]).detail).toBe("blocked: Google-Extended (the Gemini app, and Google's AI training)");
  });

  it("does not fail a site for ChatGPT-User, which robots.txt may not even apply to", () => {
    expect(crawlerVerdict(["ChatGPT-User"]).passed).toBe(true);
  });

  it("keeps the plain sentence when nothing is blocked", () => {
    expect(crawlerVerdict([])).toEqual({ passed: true, detail: "all major AI crawlers allowed" });
  });
});

/** The two checkers publish one score. Until this test nothing compared them. */
describe("the Python checker", () => {
  const folder = join(__dirname, "../../../../../tools/agent-readiness");
  const python = readFileSync(join(folder, "agent_readiness.py"), "utf8");
  const block = (name: string, close: string) => {
    const start = python.indexOf(`\n${name} = `);
    expect(start, name).toBeGreaterThan(-1);
    return python.slice(start, python.indexOf(close, start));
  };

  it("names the same crawlers, in the same two groups", () => {
    const search = [...block("AI_SEARCH_CRAWLERS", "\n}").matchAll(/^ +"([^"]+)": "([^"]+)",/gm)].map((m) => [m[1], m[2]]);
    expect(search).toEqual(Object.entries(AI_SEARCH_CRAWLERS));
    const other = [...block("OTHER_AI_CRAWLERS", "]").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(other).toEqual([...OTHER_AI_CRAWLERS]);
    expect(AI_CRAWLERS).toEqual([...search.map(([bot]) => bot), ...other]);
  });

  // Needs python3 and fails without it: a skip would hide the day the two drift.
  it("reads the same files the same way, in the same words", () => {
    const files = [
      "",
      "User-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n",
      "User-agent: OAI-SearchBot\nDisallow: /\n",
      "User-agent: Claude-User\nUser-agent: GPTBot\nDisallow: /\n",
      "User-agent: Google-Extended\nUser-agent: ChatGPT-User\nDisallow: /\n",
      "User-agent: OAI-SearchBot\nCrawl-delay: 5\nUser-agent: GPTBot\nDisallow: /\n",
      "User-agent: *\nDisallow: /\n",
    ];
    const run =
      "import json,sys; sys.path.insert(0, sys.argv[1]); import agent_readiness as a; " +
      "print(json.dumps([a.crawler_verdict(a.blocked_crawlers(f, a.AI_CRAWLERS)) for f in json.loads(sys.argv[2])]))";
    const out = execFileSync("python3", ["-B", "-c", run, folder, JSON.stringify(files)], { encoding: "utf8" });
    const ours = files.map((f) => crawlerVerdict(blockedCrawlers(f)));
    expect(JSON.parse(out)).toEqual(ours.map((v) => [v.passed, v.detail]));
    expect(ours.map((v) => v.passed)).toEqual([true, true, false, false, false, false, false]);
  });

  it("weighs every check the same", () => {
    const weights = [...block("CHECK_IMPACT", "\n}").matchAll(/^ +"([^"]+)": (\d),/gm)].map((m) => [m[1], Number(m[2])]);
    expect(Object.fromEntries(weights)).toEqual(CHECK_IMPACT);
  });
});
