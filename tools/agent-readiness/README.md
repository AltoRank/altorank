# Agent-readiness checker

Answers one question per domain: **can an AI agent actually read this site?**

Stdlib Python, no dependencies. Writes to SQLite (`agent_readiness.db` in the
current directory, or `--db <path>`), exports CSV, and renders a per-domain
report in Italian ready to send. The shortlist runs need a lead CSV passed with
`--shortlist`; `--domain` needs nothing else.

```bash
cd tools/agent-readiness

python3 agent_readiness.py --domain example.com        # one site
python3 agent_readiness.py --limit 20                  # first 20 of the lead list
python3 agent_readiness.py                             # the whole verified shortlist
python3 agent_readiness.py --report example.com        # Italian report from stored results
python3 agent_readiness.py --summary                   # aggregate pass rates
python3 agent_readiness.py --csv out.csv --redact      # shareable export
```

There is also a TypeScript port used by the product and the CLI:

```bash
cd apps/web
npm run readiness -- example.com          # check + generate the missing artifacts
```

The two must give the same verdict on the same site.
`apps/web/lib/audit/__tests__/both-checkers.test.ts` runs both on the same
invented sites: change them together, and add a site there for every bug.

## Two tiers, and only one of them is scored

**Stable tier (scored).** robots.txt, AI-crawler directives, sitemap, structured
data, Organization schema, machine-readable content, title/meta, single h1,
content signals. Weighted into a 0-100 score by `CHECK_IMPACT`, which follows an
expert survey about Google AI answers.

The crawler check fails only for a crawler that AI answers depend on
(`AI_SEARCH_CRAWLERS`: OAI-SearchBot, Claude-SearchBot, Claude-User,
PerplexityBot, Google-Extended). Blocking a training crawler such as GPTBot is
reported and passes: OpenAI says it has no bearing on ChatGPT search.

A file the server refused, or did not answer for in time, is unknown. The report
lists it under "Non verificabili", the CSV has `?`, and no score or pass rate
counts it. Only a 404, a 410 or a web page in its place says that there is no
such file. After one refusal (202, 403, 406, 429, a bot check, or a 503 that says
to come back in more than five seconds) the remaining files of this tier are not
requested, and are unknown too. The probes below are still sent.

There is no score when the crawler check is unknown, or when most of the points
are. The report says "non calcolabile" and the CSV has `?`.

An organisation counts as the site's own unless the markup names it only as
somebody else (`SOMEONE_ELSE`): the school in `alumniOf`, the band at an event,
the brand of a product.

`--report`, `--summary` and `--csv` read stored runs with today's crawler lists
and weights. Until 2026-12-28 a blocked training crawler failed the check, and a
run stored before then is not reported that way any more. Such a run did not look
for Claude-SearchBot or Claude-User, so its crawler line says nothing about those
two. It also stored a `sitemap.xml` or `llms.txt` that was refused, and any file
that never answered, as missing, which cannot be told apart afterwards. Check the
site again before you send its report.

**Advanced tier (probed, never scored).** MCP server card, agent-skills index,
api-catalog, OAuth protected-resource, markdown negotiation.

They are kept apart on purpose. Checking for the advanced tier is one GET each;
*implementing adapters* for those draft protocols is a different and much larger
decision, and most of them will not survive. Folding them into the score would
also flatten it: 86% of sites score a flat zero there, so the number would stop
ranking outreach targets, which is its whole job.

**`AGENT_TIER` is the column that differentiates, not `SCORE`.**

## What the last full run found

274 agency sites analysed, 2026-08-16. Scores and gaps below were recounted on
2026-12-28 with today's weights and crawler lists. The run did not look for
Claude-SearchBot or Claude-User, and it had bugs 7 to 10 and 12 below, so a new run
would give other numbers.

| | |
|---|---|
| Stable-tier mean | **88/100** |
| Advanced-tier probes passing | **3%** |
| Agencies at `AGENT_TIER 0/5` | **238 of 274 (86%)** |
| Agencies at `2/5` or better | **5** |

| Probe | Pass rate |
|---|---|
| `mcp_server_card` | 1% |
| `agent_skills` | 1% |
| `api_catalog` | 1% |
| `markdown_negotiation` | 5% |
| `oauth_resource` | 8% |

Read that as: these are SEO professionals, so the fundamentals are fine, and
essentially nobody has done the agent-era work. The stable-tier score is not the
story; the advanced tier is.

`TOP_GAP` names the most useful single thing to say to each agency, ordered by
conversational usefulness rather than raw severity. Across the run: 96 have no
machine-readable version, 35 have no Organization schema, 6 block a crawler that
AI answers depend on (Google-Extended on 5, OAI-SearchBot on 1). Another 8 block
only training crawlers.

## Sampling caveat, which matters if you publish any of this

This cohort was sourced by looking for agencies that market GEO. It is not a
random sample of agencies, so it **cannot** sit in an adoption denominator
without saying so. The Italian and international sub-cohorts also diverge
sharply (8% vs 29% selling GEO), so treat any blended figure as a range.

## Data handling

The lead CSVs and the SQLite database live in `hanoi/leadgen/`, which is
**gitignored**, because they contain scraped business contact data for real
named people. This directory holds **code only**.

`--redact` drops `CONTACT` and `EMAIL`. Use it for anything committed, shared or
attached. The findings are all derived from public site configuration and are
safe to share; the contact columns are not.

On 2026-08-15 those CSVs were found on four branches of a public repo. Do not
recreate that. See `memory/open-loops.md`.

## Politeness

Identifies itself honestly in the User-Agent, rate-limits per host, caps at six
workers, and reads nothing but public site configuration: `robots.txt`,
`sitemap.xml`, `llms.txt`, `.well-known/*`, and the homepage.

The UA is browser-shaped (`Mozilla/5.0 (compatible; AltoRank-AgentReadiness/1.0;
+https://altorank.co)`) because a bare tool UA gets WAF-challenged or served a
stripped page, which produced false "no structured data" findings on sites that
plainly had it. The real identity stays in the string so the check remains
declarable if anyone asks.

## Bugs already found and fixed, so they are not re-introduced

The first six were found by running against live sites, the others by reviews
from 2026-12-28 to 2026-12-30. Each has a regression test:

1. **JSON-LD `@type` must be collected recursively.** Yoast and most WordPress
   schema plugins emit `{"@context":..., "@graph":[...]}`. Reading only
   top-level `@type` reported 32% schema adoption where the truth was 94%.
2. **A bare tool User-Agent gets blocked.** See above.
3. **`5xx` on `/robots.txt` is "refused", not "absent".** Reporting the latter is
   a false claim about someone's site.
4. **`llms.txt` needs its content checked, not just its status.** A site that
   301s `/llms.txt` to its homepage returns `200 text/html` and passed.
   Confirmed on `cloudflare.com`.
5. **Company names must not come from `<title>`.** Agency titles lead with
   keyword phrases, so the heuristic proposed `genesi.it` is called
   "Realizzazione siti web". Source order is now `og:site_name` → footer
   copyright line → title segment matching the domain.
6. **Logo `alt` is not a name source.** `datodigitale.it`'s logo alt is "Enel", a
   *client's* brand.
7. **An error is not a missing file, for the sitemap and `llms.txt` either.** Both
   were called missing after a 403, a 5xx or a timeout, and a refused robots.txt
   still read as absent in the Italian report.
8. **HTML has more than one spelling.** A meta description with `content` first, or
   attributes without quotes, was not found, and an h1 inside a comment counted.
9. **A site that answers every address with its homepage has no robots.txt and no
   sitemap.** Both passed on the 200.
10. **Restaurant, Dentist and OnlineStore name a business too.** Only four types
    counted as Organization schema.
11. **Four checks of nine are not 100/100.** A server that refused everything but
    the homepage got the top score, with the crawler question unanswered.
12. **A school in `alumniOf` is not the site's business.** With 10 fixed, it passed
    the Organization check of a consultant whose markup names no business.
13. **A waiting page is not the page.** Amazon's firewall and SiteGround answer a
    reader with 202 and a page that waits for a browser. It passed as the
    homepage, the robots.txt and the sitemap.

## Not implemented, deliberately

Client-domain discovery. Agency sites average 88/100, so the sharper findings
almost certainly live on their **clients'** sites. Scraping portfolio pages for
outbound client links is the obvious next increment and is not built.
