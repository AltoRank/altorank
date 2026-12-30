import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAgentReadiness, type FetchedResource, type ReadinessCheckId, type ReadinessResult } from "../agent-readiness";
import { ENTITY_TYPES, SOMEONE_ELSE } from "../entity-types";

// The check exists twice: here, and in tools/agent-readiness for lists of
// sites. Every invented site below runs through both, and both must say the
// same thing in the same words. Needs python3 and fails without it: a skip
// would hide the day the two drift.

const TOOL = join(__dirname, "../../../../../tools/agent-readiness");

/** What an address answers: a body is a 200, a number is a status without one, 0 is no answer. */
type Answer = string | number | (Partial<FetchedResource> & { body: string });

interface Site {
  name: string;
  home?: Answer;
  robots?: Answer;
  sitemap?: Answer;
  llms?: Answer;
  /** The checks that must fail, and the ones nobody can decide. All others must pass. */
  failed?: ReadinessCheckId[];
  unread?: ReadinessCheckId[];
  /** Null is no score: not enough could be read. */
  score?: number | null;
}

const DESCRIPTION = `<meta name="description" content="Pumps and valves">`;
const jsonLd = (type: unknown, more: object = {}) => `<script type="application/ld+json">${JSON.stringify({ "@graph": [{ "@type": type, ...more }] })}</script>`;
const ORGANIZATION = jsonLd("Organization");
const page = (head = DESCRIPTION + ORGANIZATION, body = "<h1>Acme</h1>") =>
  `<!doctype html>\n<html><head><title>Acme</title>${head}</head><body>${body}</body></html>`;
const xhtml = `<?xml version="1.0"?>\n<!-- Acme -->\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "x.dtd">
<html><head><title>Acme</title>${DESCRIPTION}${ORGANIZATION}</head><body><h1>Acme</h1><pre>
User-agent: *
Disallow: /
Sitemap: https://acme.example/sitemap.xml
Content-Signal: search=yes
</pre></body></html>`;

const BOMS = "\ufeff\ufeff";
const OPEN = "User-agent: *\nAllow: /\nContent-Signal: search=yes\n";
const SITEMAP = `<?xml version="1.0"?>\n<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"></urlset>`;
const LLMS = "# Acme\n\n> Pumps and valves, page by page.";
const FROM_ROBOTS: ReadinessCheckId[] = ["robots_reachable", "ai_crawlers_allowed", "content_signals"];

const SITES: Site[] = [
  { name: "a site with everything", score: 100 },

  // A file that errors or answers too late is unknown. Only a 404 or a 410 says there is none.
  { name: "a server that refuses every file", robots: 403, sitemap: 403, llms: 403, unread: [...FROM_ROBOTS, "sitemap", "machine_readable"], score: null },
  { name: "a refused robots.txt, after which nothing more is asked", robots: 406, unread: [...FROM_ROBOTS, "sitemap", "machine_readable"], score: null },
  { name: "a rate limit at the sitemap, after which llms.txt is not asked for", sitemap: 429, unread: ["sitemap", "machine_readable"], score: 100 },
  { name: "a refused llms.txt", llms: 403, unread: ["machine_readable"], score: 100 },
  { name: "a bot check's waiting page for robots.txt", robots: { status: 202, body: page() }, unread: [...FROM_ROBOTS, "sitemap", "machine_readable"], score: null },
  { name: "a bot check that Amazon answers with a 405, for the sitemap", sitemap: { status: 405, body: "", headers: { "x-amzn-waf-action": "captcha" } }, unread: ["sitemap", "machine_readable"], score: 100 },
  { name: "SiteGround's bot check with a status other than 202, for the sitemap", sitemap: { status: 405, body: "", headers: { "sg-captcha": "challenge" } }, unread: ["sitemap", "machine_readable"], score: 100 },
  { name: "a firewall that says to come back in a minute, for the sitemap", sitemap: { status: 503, body: "", headers: { "retry-after": "60" } }, unread: ["sitemap", "machine_readable"], score: 100 },
  { name: "a cache that says to come back in five seconds, for the sitemap", sitemap: { status: 503, body: "", headers: { "retry-after": "5" } }, unread: ["sitemap"], score: 100 },
  { name: "an error that says when to come back, for the sitemap", sitemap: { status: 500, body: "", headers: { "retry-after": "60" } }, unread: ["sitemap"], score: 100 },
  { name: "a bot check's waiting page for llms.txt", llms: { status: 202, body: LLMS, headers: { "sg-captcha": "challenge" } }, unread: ["machine_readable"], score: 100 },
  { name: "a sitemap that errors and an llms.txt that never answers", sitemap: 503, llms: 0, unread: ["sitemap", "machine_readable"], score: 100 },
  { name: "an unread robots.txt, which may declare the sitemap that is not at the usual address", robots: 500, sitemap: 404, unread: [...FROM_ROBOTS, "sitemap"], score: null },
  { name: "an unread robots.txt and a sitemap at the usual address", robots: 0, unread: FROM_ROBOTS, score: null },
  { name: "none of the three files", robots: 404, sitemap: 410, llms: 404, failed: ["robots_reachable", "content_signals", "sitemap", "machine_readable"], score: 65 },
  { name: "a refused llms.txt on a site that serves markdown", home: { body: page(), headers: { "content-type": "Text/Markdown" } }, llms: 403 },

  // HTML as sites really write it.
  { name: "a description written content first, with a > in it", home: page(`<meta content="Pumps > valves" name="description">${ORGANIZATION}`) },
  { name: "a minified page without quotes", home: page(`<meta name=description content=Pumps><script type=application/ld+json>{"@type":"Organization"}</script>`, "<h1 class=a>Acme</h1>") },
  { name: "a + written as an entity in the JSON-LD type", home: page(DESCRIPTION + ORGANIZATION.replace("+", "&#43;")) },
  { name: "an empty description before the real one", home: page(`<meta name="description" content="">${DESCRIPTION}${ORGANIZATION}`) },
  { name: "a second h1 in a comment", home: page(undefined, "<!-- <h1>Old</h1> --><h1>Acme</h1>") },
  { name: "a description, JSON-LD and h1 that are only in comments", home: page(`<!-- ${DESCRIPTION}${ORGANIZATION} -->`, "<!-- <h1>Old</h1> -->"), failed: ["title_meta", "structured_data", "entity_schema", "single_h1"] },
  { name: "a script that holds an h1 and opens a comment", home: page(`<script>var card = "<h1>" + name + "</h1><!--";</script>${DESCRIPTION}${ORGANIZATION}`, "<h1>Acme</h1><!-- end -->") },
  { name: "byte order marks before the page and inside its JSON-LD", home: BOMS + page(DESCRIPTION + ORGANIZATION.replace("{", "\ufeff{")), robots: BOMS + OPEN },
  { name: "charsets that do not exist", home: { body: page(), headers: { "content-type": "text/html; charset=utf8mb4" } }, robots: { body: OPEN, headers: { "content-type": "text/plain; charset=undefined" } }, score: 100 },
  { name: "a stray quote in the tag before the description", home: page(`<meta name="keywords" content="15" pumps">${DESCRIPTION}${ORGANIZATION}`) },
  { name: "a misspelled rule before a group that closes everything", robots: `${OPEN}\nUser-agent: OAI-SearchBot\nDissallow: /admin\n\nUser-agent: AhrefsBot\nDisallow: /\n` },
  { name: "a title that names a tag", home: page().replace("<title>Acme</title>", "<title>What the <script> tag does, and <!-- too</title>") },
  { name: "a description that names tags", home: page(`<meta name="description" content="Check your <title>, your <h1>, a <script> and <!-- notes.">${ORGANIZATION}`, "<h1>Acme</h1><svg><title>Home</title></svg><!-- <h1>Old</h1> -->") },
  { name: "a drawing whose title is not closed", home: page(undefined, "<svg><title>Logo</svg><h1>Acme</h1><svg><title>Home</title></svg>") },
  { name: "a title in a drawing that holds an h1", home: page(undefined, "<h1>Acme</h1><svg><title><h1>Logo</h1></title></svg>"), failed: ["single_h1"] },
  { name: "a title whose end tag is mistyped", home: page(undefined, "<h1>Acme</h1><svg><title>Home</title></svg>").replace("</title>", "</title/>") },
  { name: "a minified style that names a tag", home: page(undefined, "<style data-href=/css/>/* the <h1> */</style><h1>Acme</h1>") },
  { name: "an empty style in a drawing before the h1", home: page(undefined, "<svg><defs><style/></defs></svg><h1>Acme</h1><style>p{}</style>") },
  { name: "a page that begins with blank lines", robots: "\n".repeat(3000) + page(), failed: ["robots_reachable", "content_signals"] },
  { name: "a bare NaN in the JSON-LD, which is not JSON", home: page(`${DESCRIPTION}<script type="application/ld+json">{"@type":"Organization","r":NaN}</script>`), failed: ["structured_data", "entity_schema"] },
  { name: "a page with nothing on it", home: "<html><body>Soon</body></html>", failed: ["title_meta", "structured_data", "entity_schema", "single_h1"] },

  // One homepage for every address is not a robots.txt, a sitemap or an llms.txt.
  { name: "a site that answers every address with its homepage", robots: page(), sitemap: page(), llms: page(), failed: ["robots_reachable", "content_signals", "sitemap", "machine_readable"], score: 65 },
  { name: "the same with two byte order marks in front, as PHP files leave them", robots: BOMS + page(), sitemap: BOMS + page(), llms: BOMS + page(), failed: ["robots_reachable", "content_signals", "sitemap", "machine_readable"] },
  { name: "the same with XHTML that prints a robots.txt", home: xhtml, robots: xhtml, sitemap: xhtml, llms: xhtml, failed: ["robots_reachable", "content_signals", "sitemap", "machine_readable"] },

  // A more specific type names the business too. A project or a web page does not.
  { name: "a restaurant", home: page(DESCRIPTION + jsonLd("Restaurant")) },
  { name: "a dentist", home: page(DESCRIPTION + jsonLd("Dentist")) },
  { name: "an online shop with two types", home: page(DESCRIPTION + jsonLd(["WebSite", "OnlineStore"])) },
  { name: "a consultant who names a school and an employer", home: page(DESCRIPTION + jsonLd("Person", { alumniOf: { "@type": "School" }, worksFor: { "@type": "LegalService" } })) },
  { name: "a consultant who names only a school", home: page(DESCRIPTION + jsonLd("Person", { alumniOf: { "@type": "CollegeOrUniversity" } })), failed: ["entity_schema"] },
  { name: "a concert that names the band and the club", home: page(DESCRIPTION + jsonLd("Event", { performer: [{ "@type": "MusicGroup" }], location: { "@type": "NightClub" } })), failed: ["entity_schema"] },
  { name: "a web page about a project", home: page(DESCRIPTION + jsonLd(["WebPage", "Project"])), failed: ["entity_schema"] },

  // robots.txt lines.
  { name: "User_agent, which is not a field", robots: `${OPEN}User_agent: OAI-SearchBot\nDisallow: /\n`, failed: [] },
  { name: "a Sitemap line between two User-agent lines", robots: "User-agent: OAI-SearchBot\nSitemap: https://acme.example/s.xml\nUser-agent: GPTBot\nDisallow: /\nContent-Signal: search=yes\n", sitemap: 404, failed: ["ai_crawlers_allowed"] },
  { name: "a Sitemap line with nothing on it", robots: `Sitemap:\n${OPEN}`, sitemap: 404, failed: ["sitemap"] },
  { name: "old Mac line ends", robots: `${OPEN}Sitemap : https://acme.example/s.xml\n`.replaceAll("\n", "\r"), sitemap: 404 },
];

function answers({ home = page(), robots = OPEN, sitemap = SITEMAP, llms = LLMS }: Site): Record<string, FetchedResource> {
  const answer = (a: Answer): FetchedResource =>
    typeof a === "string" ? { status: 200, headers: {}, body: a } : typeof a === "number" ? { status: a, headers: {}, body: "" } : { status: 200, headers: {}, ...a };
  return { "/": answer(home), "/robots.txt": answer(robots), "/sitemap.xml": answer(sitemap), "/llms.txt": answer(llms) };
}

const ORIGIN = "https://acme.example";
const checkHere = (site: Site) =>
  runAgentReadiness("acme.example", async (url) => {
    const answer = answers(site)[url.slice(ORIGIN.length)];
    return { ...answer, body: await new Response(answer.body).text() }; // decoded as fetchResource does
  });
const told = (r: ReadinessResult) => ({ score: r.score, findings: r.findings.map((f) => [f.check, f.passed, Boolean(f.inconclusive), f.detail]) });

/** Runs `lines` with the Python checker as `a`, its network replaced by `sites`; `lines` must fill `out`. */
function python(sites: Site[], lines: string[]): unknown {
  const script = [
    "import io, json, sys, urllib.error, urllib.request",
    "from email.message import Message",
    "sys.path.insert(0, sys.argv[1])",
    "import agent_readiness as a",
    "a.DB_PATH, out = ':memory:', []",
    "def check(site):",
    "    def urlopen(req, **_):",
    "        r = site.get(req.full_url[len('https://acme.example'):] or '/', {'status': 404, 'headers': {}})",
    "        headers = Message()",
    "        for name, value in r['headers'].items(): headers[name] = value",
    "        if r['status'] == 0: raise TimeoutError",
    "        if r['status'] >= 400: raise urllib.error.HTTPError(req.full_url, r['status'], '', headers, None)",
    "        res = io.BytesIO(r['body'].encode())",
    "        res.status, res.headers = r['status'], headers",
    "        return res",
    "    urllib.request.urlopen = urlopen",
    "    return a.check_domain('acme.example')",
    "sites = json.load(sys.stdin)",
    ...lines,
    "print(json.dumps(out))",
  ].join("\n");
  return JSON.parse(execFileSync("python3", ["-B", "-c", script, TOOL], { encoding: "utf8", input: JSON.stringify(sites.map(answers)) }));
}

describe("the site check on invented sites", () => {
  it.each(SITES)("$name", async (site) => {
    const { findings, score } = await checkHere(site);
    const named = (keep: (f: (typeof findings)[number]) => boolean) => findings.filter(keep).map((f) => f.check).sort();
    expect({ unread: named((f) => Boolean(f.inconclusive)), failed: named((f) => !f.passed && !f.inconclusive) }).toEqual({
      unread: [...(site.unread ?? [])].sort(),
      failed: [...(site.failed ?? [])].sort(),
    });
    expect(findings).toHaveLength(9);
    if (site.score !== undefined) expect(score).toBe(site.score);
  });

  it("says the same in Python, word for word", async () => {
    const there = python(SITES, [
      "for site in sites:",
      "    run = check(site)",
      "    out.append({'score': run.score, 'findings': [[f.check, f.passed, f.inconclusive, f.detail] for f in run.findings]})",
    ]);
    expect(there).toEqual(await Promise.all(SITES.map(async (s) => told(await checkHere(s)))));
  });

  it("reads nothing into a waiting page where the homepage should be", async () => {
    const site: Site = { name: "", home: { status: 202, body: page() } };
    expect(await checkHere(site)).toMatchObject({ findings: [], error: "homepage returned 202" });
    expect(python([site], ["run = check(sites[0])", "out += [run.error, len(run.findings)]"])).toEqual(["homepage returned 202", 0]);
  });

  it("knows the same types of organisation in Python, and the same properties that name somebody else", () => {
    const source = readFileSync(join(TOOL, "agent_readiness.py"), "utf8");
    const list = (name: string) => source.split(`\n${name} = set("""`)[1].split('"""')[0].trim().split(/\s+/);
    expect(list("ENTITY_TYPES")).toEqual([...ENTITY_TYPES]);
    expect(list("SOMEONE_ELSE")).toEqual([...SOMEONE_ELSE]);
  });
});

describe("the Python tool on files it could not read", () => {
  const refused = SITES.filter((s) => s.name === "a server that refuses every file");
  const REPORT = ["a.store(conn, run, {})", "out += [a.report(conn, run.domain), a.summary(conn)]"];

  it("reports them as unknown: not missing, not in place, and in no count", () => {
    const [report, summary] = python(refused, ["conn, run = a.db(), check(sites[0])", ...REPORT]) as string[];
    expect(report).toContain("**Punteggio: non calcolabile** (4 di 4 controlli superati, 5 non verificabili)");
    expect(report).not.toContain("assente");
    expect(report).not.toContain("## Da sistemare");
    const [, unread, inPlace] = report.split(/^## .+$/m);
    expect(report).toContain("## Non verificabili");
    expect(report).toContain("`/llms.txt`: non è stato possibile leggerlo");
    expect(unread).toContain("**robots.txt non leggibile.**");
    expect(unread.trim().split("\n")).toHaveLength(5);
    expect(inPlace).not.toContain("crawler");
    expect(summary).toMatch(/entity_schema +1\/1 /);
    expect(summary).not.toContain("robots_reachable");
    expect(summary).not.toContain("/100");
    expect(summary).toContain("no score, not enough could be read: 1");
  });

  // Rows stored before 2026-12-28 called only robots.txt itself inconclusive.
  it("reads a run stored before the fix the same way", () => {
    const [report] = python([], [
      "conn = a.db()",
      "run = a.Run('acme.example', [a.Finding(*f) for f in [",
      "    ('robots_reachable', False, a.MEDIUM, 'server returned 403 for /robots.txt, not conclusive'),",
      "    ('ai_crawlers_allowed', True, a.HIGH, 'all major AI crawlers allowed'),",
      "    ('sitemap', False, a.MEDIUM, 'no sitemap declared or at /sitemap.xml'),",
      "    ('content_signals', False, a.LOW, 'no content-signal directive (optional, emerging)'),",
      "    ('entity_schema', True, a.HIGH, 'Organization-type schema present')]])",
      ...REPORT,
    ]) as string[];
    expect(report).toContain("**Punteggio: non calcolabile** (1 di 1 controlli superati, 4 non verificabili)");
    expect(report).not.toMatch(/assente|Nessuna sitemap|possono accedere/);
  });
});
