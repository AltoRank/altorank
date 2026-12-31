import type { Explainer } from "./types";
import { CHECK_IMPACT } from "@/lib/audit/agent-readiness";
import { nameSearchCrawlers, OTHER_AI_CRAWLERS } from "@/lib/audit/ai-crawlers";
import { describeCheckWeights } from "@/lib/public-check/shape";

/** "sitemap (3 points)": a check's id with its weight, from CHECK_IMPACT. */
const w = (id: keyof typeof CHECK_IMPACT) => `${id} (${CHECK_IMPACT[id]} point${CHECK_IMPACT[id] === 1 ? "" : "s"})`;

/**
 * Read from: lib/audit/agent-readiness.ts (the nine checks and CHECK_IMPACT,
 * the score weights; the per-check weights below are read from it, so this
 * copy cannot drift from the score again), lib/audit/domain-analysis.ts (where
 * the score is recorded), lib/audit/readiness-report.ts (artifacts and placement,
 * nothing persisted), components/dashboard/readiness-check.tsx.
 */
export const readinessExplainer: Explainer = {
  id: "readiness",
  title: "Agent readiness",
  intro:
    "Nine checks on whether an AI assistant can read a site at all, and the files that fix the ones that fail.",
  mountsAt: "app/(dashboard)/readiness/page.tsx, PageHead actions (this track).",
  sections: [
    {
      title: "Crawler access",
      lead: "Can the crawlers behind AI answers fetch the site, and are they told where to look?",
      bullets: [
        `${w("robots_reachable")}: /robots.txt answers with content, and not with a web page: many sites answer every address with their homepage. A 5xx, a 403 or no answer in time is reported as 'not conclusive', not as 'you have no robots.txt': we could not read the file, which is a different fact. The same goes for the sitemap and llms.txt. After a 403, 406 or 429 the others are not requested, because some hosts ban a reader that keeps asking.`,
        `${w("ai_crawlers_allowed")}: the crawlers AI answers depend on may each fetch the homepage: ${nameSearchCrawlers()}. ${OTHER_AI_CRAWLERS.join(", ")} are looked up too and never fail the check, because AI search does not use them. A group naming the bot overrides the wildcard group. Fix: remove or scope the Disallow rules.`,
        `${w("sitemap")}: declared with a Sitemap: line in robots.txt, or reachable at /sitemap.xml as a file and not as a web page. Fix: add the line and confirm the file answers 200.`,
        `${w("content_signals")}: a Content-Signal line in robots.txt declaring ai-train, search and ai-input preferences. Optional and emerging; it is reported, not demanded.`,
      ],
    },
    {
      title: "Structured data",
      lead: "Does the homepage tell a machine what the business is, in a form it can parse?",
      bullets: [
        `${w("structured_data")}: any JSON-LD on the homepage, walking into @graph and nested nodes, because Yoast and most WordPress plugins emit one block with everything inside it. Fix: a generated JSON-LD block for the head.`,
        `${w("entity_schema")}: an Organization type among them, or a more specific one such as LocalBusiness, Restaurant or Dentist, which is what says in the markup whose site it is. One named only as somebody else's, such as the school in alumniOf, the band at an event or the brand of a product, does not count. Fix: a generated Organization block with placement notes for WordPress and Shopify.`,
        `${w("machine_readable")}: /llms.txt served as non-HTML text, or a markdown content type on the homepage. A redirect to the homepage does not count, which is how two sites were once recorded as having a file they do not have. Fix: an llms.txt built from the homepage's own content.`,
      ],
    },
    {
      title: "Page basics",
      lead: "Two checks on the homepage's own markup.",
      bullets: [
        `${w("title_meta")}: a <title> and a meta description are both present.`,
        `${w("single_h1")}: exactly one h1 element. The count is reported when it is not.`,
        "Both are read from the homepage HTML as fetched with a browser-shaped but honestly identified user agent, because a bare tool agent gets a stripped page from a good share of real sites.",
      ],
    },
    {
      title: "The score, and the fixes",
      lead: "The order of the weights follows a 2026 survey in which search practitioners rated what affects Google's AI answers, so it is expert opinion, not a measurement. The survey put letting Google crawl a page first. This check does not test Google's own crawler, so giving the same weight to the AI search crawlers is our judgement. The Python checker in tools/agent-readiness uses the same weights.",
      bullets: [
        `Each check carries points: ${describeCheckWeights()} The score is the points that passed as a percentage of the points checked, so a blocked AI search crawler costs the most and a missing llms.txt the least. A check that was not conclusive counts for neither. When the crawler check is one of those, or most of the points are, there is no score.`,
        "Failed checks produce artifacts you can copy: JSON-LD blocks, an llms.txt, robots.txt edits, each with a note saying where on the site it goes.",
        "It reads public configuration only: the homepage, /robots.txt, /sitemap.xml and /llms.txt. Any domain, no workspace needed, nothing stored.",
        "A homepage that is unreachable or answers 4xx or 5xx yields the reason and no score, not a list of failed checks.",
      ],
    },
  ],
  cannotYet: [
    "Apply the fixes to your site. Artifacts are copy-and-paste, with placement instructions.",
    "Check pages beyond the homepage. The site audit crawls pages; this check reads configuration.",
    // Was: "Every nightly analysis records it". The score is written to
    // workspace_metrics only by analyseDomain (lib/audit/domain-analysis.ts),
    // which runs at the site's first look (the analyze cron, or the setup
    // run in lib/onboarding/pipeline.ts and its "Try again"); no cron re-runs
    // a completed one (app/api/cron/analyze/route.ts).
    "Re-check the score on a schedule or chart it over time. It is recorded against the workspace when the whole site is analysed, which is at first look and when a failed setup run is tried again, and the workspace chart does not plot it.",
    "Confirm a crawler actually fetched the site. robots.txt says what is allowed, not what happened.",
  ],
};
