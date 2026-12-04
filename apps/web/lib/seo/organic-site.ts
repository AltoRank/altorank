// ---------------------------------------------------------------------------
// The site behind an organic result, now that Google hides the link
// ---------------------------------------------------------------------------
//
// Since 2026 Google wraps organic result links in its own redirect,
// https://google.com/goto?url=CAES… (rolled out from June, confirmed
// 2026-08-26). DataForSEO resolves the wrapper on its standard queue, but on a
// live request it passes it through unless the task asks for
// `resolve_goto_urls`, and that took 88 seconds for one results page
// (2026-12-03), more than a request here can wait. What arrives is `url` = the
// redirect and `domain` = "google.com" on every organic row, so matching on
// `domain` finds nobody: on 2026-12-02 the public rank checker reported
// ahrefs.com "not in the top 74" for "backlink checker", where it is first.
//
// The page cannot be read back out of the wrapper: the payload is opaque and
// changes on every request (the same Moz page came back under two different
// payloads thirty seconds apart). The site can. Google still prints the
// result's origin at the start of the breadcrumb line under the title,
// "https://ahrefs.com › Free SEO Tools", and that is the host the redirect
// leads to.
//
// So a real link decides; behind the wrapper the breadcrumb names the site and
// the page stays unknown: null, never the wrapper, which is Google's address
// for one session and not the result's. A row whose breadcrumb names no host
// has no site either. Video and forum rows read "23.2K+ views · 2 months ago".

/** The fields of a DataForSEO organic item this reads; the regular and the advanced shapes both fit. */
export interface OrganicLink {
  domain?: string | null;
  url?: string | null;
  breadcrumb?: string | null;
}

export interface OrganicSite {
  /** The result's host, "www." kept as DataForSEO keeps it; null when nothing in the row names one. */
  domain: string | null;
  /** The result's page; null when Google's redirect hides it. */
  url: string | null;
}

/** google.com, www.google.com, google.de, google.co.uk, google.com.br. */
const GOOGLE_HOST = /^(?:www\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;

function isGoogleHost(host: string | null | undefined): boolean {
  return Boolean(host && GOOGLE_HOST.test(host.toLowerCase()));
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Google's redirect wrapper: `/goto` on a Google host, written absolute or relative. */
export function isGotoUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim(), "https://google.com");
    return isGoogleHost(parsed.hostname) && parsed.pathname === "/goto";
  } catch {
    return false;
  }
}

/**
 * The host a breadcrumb starts with: "https://www.semrush.com › analytics" is
 * www.semrush.com.
 *
 * Only a breadcrumb that opens with a scheme names a host. Reading the first
 * word instead would take "1.2M" out of "1.2M views · 3 years ago". Google
 * shortens a long breadcrumb with an ellipsis, and a host cut that way is
 * refused rather than half-matched.
 */
export function breadcrumbHost(breadcrumb: string | null | undefined): string | null {
  const origin = (breadcrumb ?? "").trim().match(/^https?:\/\/([^\s/›?#]+)/i)?.[1];
  if (!origin || /\.\.\.|…/.test(origin)) return null;
  try {
    // Through URL so a port is dropped and a Unicode host comes out as the
    // punycode a link would carry.
    const host = new URL(`https://${origin}`).hostname.toLowerCase();
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

/** Which site and page an organic result points at, through Google's redirect if need be. */
export function organicSite(item: OrganicLink): OrganicSite {
  const url = item.url?.trim() || null;
  const given = item.domain?.trim().toLowerCase() || null;
  if (url && !isGotoUrl(url)) {
    // A real link, and DataForSEO's `domain` is the host it read from it.
    // Should a link be resolved after the fact with `domain` left saying
    // Google, the link wins.
    const host = hostOf(url);
    return { domain: isGoogleHost(given) && host && !isGoogleHost(host) ? host : (given ?? host), url };
  }
  // Behind the wrapper, or no link at all. A domain other than Google's was
  // named by DataForSEO and stands; otherwise the breadcrumb says.
  return { domain: given && !isGoogleHost(given) ? given : breadcrumbHost(item.breadcrumb), url: null };
}
