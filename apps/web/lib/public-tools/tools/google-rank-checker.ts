// ---------------------------------------------------------------------------
// Google rank checker: one live Google search, where does the domain appear
// ---------------------------------------------------------------------------
//
// One DataForSEO live SERP call (advanced, top 100 organic results) for the
// keyword in the chosen country. "Position" is the organic rank (rank_group):
// ads, answer boxes and other features are not counted, which is how people
// usually mean "position". A subdomain counts as the domain.
//
// The site a result belongs to comes from organicSite(), not from the row's
// `domain`: behind Google's goto redirect that says google.com on every row
// (lib/seo/organic-site.ts).

import { z } from "zod";
import { defineTool } from "../types";
import { dataforseoLive } from "../data";
import { kv, table, text, type Block, type KvItem } from "../blocks";
import { countryInput, publicDomain, requiredText } from "../fields";
import { COUNTRIES } from "../locations";
import { breadcrumbHost, organicSite } from "@/lib/seo/organic-site";

const SLUG = "google-rank-checker";
export const DEPTH = 100;

interface SerpItem {
  type: string;
  rank_group?: number;
  rank_absolute?: number;
  domain?: string;
  url?: string;
  title?: string;
  /** "https://ahrefs.com › Free SEO Tools": the only place a wrapped row still names its site. */
  breadcrumb?: string | null;
  /** "Ahrefs", or "YouTube · <channel>" on a video row whose breadcrumb names no host. */
  website_name?: string | null;
}
interface SerpResult {
  datetime?: string;
  check_url?: string;
  items?: SerpItem[] | null;
}

/**
 * Below this share of organic rows with a known site, "not in the top N" would
 * be a guess: the results were there and could not be read. Video and forum
 * rows have no site (about one row in eight for "backlink checker"); a page
 * mostly made of rows like that is a page this tool cannot answer for.
 */
export const MIN_KNOWN_SITES = 0.5;

export function sameSite(host: string | null | undefined, domain: string): boolean {
  if (!host) return false;
  const h = host.toLowerCase().replace(/^www\./, "");
  return h === domain || h.endsWith(`.${domain}`);
}

export const googleRankChecker = defineTool({
  slug: SLUG,
  kind: "data",
  input: z.object({
    domain: publicDomain,
    keyword: requiredText("a keyword", 100),
    country: countryInput,
  }),
  perIpLimit: { limit: 5, windowMs: 60 * 60 * 1000 },
  // One live advanced SERP at depth 100 plus the reference page that
  // resolve_poisoned_results buys: $0.022 a run on 2026-12-03.
  estimateCents: 3,
  async run({ domain, keyword, country }) {
    const loc = COUNTRIES[country];
    const [serp] = await dataforseoLive<SerpResult>(SLUG, "/serp/google/organic/live/advanced", {
      keyword,
      location_code: loc.locationCode,
      language_code: loc.languageCode,
      device: "desktop",
      depth: DEPTH,
      // Google answers some automated searches with a made-up results page:
      // two of three plain calls for "backlink checker" (2026-12-03) put
      // gone.domains and blog.linkforce.io on top and had neither ahrefs.com
      // nor semrush.com anywhere. DataForSEO checks the page against Google's
      // Web results and puts the real listing back, for one page more.
      resolve_poisoned_results: true,
    });
    const organic = (serp?.items ?? [])
      .filter((i) => i.type === "organic" && typeof i.rank_group === "number")
      .map((i) => ({ ...i, site: organicSite(i) }));
    organic.sort((a, b) => (a.rank_group ?? 0) - (b.rank_group ?? 0));
    const mine = organic.filter((i) => sameSite(i.site.domain, domain));
    const best = mine[0];
    const known = organic.filter((i) => i.site.domain).length;
    const hidden = organic.some((i) => i.site.domain && !i.site.url);
    // Where Google hides the page, the address line it prints under the title
    // ("https://ahrefs.com › Free SEO Tools") is the nearest thing to one.
    const pageOf = (i: (typeof organic)[number]) =>
      i.site.url ?? (breadcrumbHost(i.breadcrumb) ? (i.breadcrumb ?? "") : (i.site.domain ?? ""));

    const items: KvItem[] = best
      ? [
          { label: "Position", value: `#${best.rank_group} in organic results`, status: best.rank_group! <= 10 ? "pass" : "info" },
          { label: "Ranking URL", value: pageOf(best), status: "info" },
        ]
      : organic.length && known < organic.length * MIN_KNOWN_SITES
        ? [{ label: "Position", value: `unknown: Google did not say which site ${organic.length - known} of the ${organic.length} organic results belong to`, status: "warn" }]
        : [{ label: "Position", value: `not in the top ${organic.length || DEPTH} organic results`, status: "warn" }];
    if (mine.length > 1) {
      items.push({
        label: "Also ranks",
        value: mine
          .slice(1, 4)
          .map((i) => `#${i.rank_group} ${pageOf(i)}`)
          .join(", "),
        status: "info",
      });
    }
    items.push({ label: "Search", value: `"${keyword}", Google ${loc.name}, desktop`, status: "info" });
    if (serp?.datetime) items.push({ label: "Checked", value: serp.datetime.replace(/ \+00:00$/, " UTC"), status: "info" });

    const blocks: Block[] = [kv(items, `${domain} for "${keyword}"`)];
    if (organic.length) {
      blocks.push(
        table(
          ["Position", "Domain", "URL", "Title", "This domain"],
          organic.slice(0, 10).map((i) => [
            i.rank_group ?? null,
            // A video row names no host; "YouTube · <channel>" says what it is.
            (i.site.domain ?? "").replace(/^www\./, "") || (i.website_name ?? ""),
            i.site.domain ? pageOf(i) : "",
            i.title ?? "",
            sameSite(i.site.domain, domain) ? "yes" : "",
          ]),
          "Top 10 organic results",
        ),
      );
    } else {
      blocks.push(text("The search returned no organic results.", "Results"));
    }
    blocks.push(
      text(
        `One live Google search for this keyword in ${loc.name}, fetched through DataForSEO. It is a real result but a snapshot: rankings vary with location, device, language and time, so someone else may see a different order. For your own site, the average position in Google Search Console is the better measure.` +
          (hidden
            ? " Google now sends clicks on its results through its own redirect, which hides the address: for those results the site is read from the address line Google prints under the title, and the exact page is not known."
            : ""),
        "About this result",
      ),
    );
    return blocks;
  },
});
