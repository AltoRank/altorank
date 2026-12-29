// ---------------------------------------------------------------------------
// What the writer knows about the business: its own pages, as fetched
// ---------------------------------------------------------------------------
//
// A real signup, 2026-09-22 (Turkish web/mobile agency). His first article was
// a competent guide to choosing an agency - any agency. The writer had been
// given his name, a two-sentence description and his audiences, and nothing
// the onboarding crawl had read a minute earlier: not the services page, not
// the portfolio with named public apps, not the about page, not the contact
// page. It marketed the category, and the contact link it did know was a
// guessed path that answered 404.
//
// This turns the pages already fetched into one input for the writer:
//
//   offerings   the services or products its pages name, with the page
//   work        the projects its portfolio names, as the site names them
//   stated      founding, team and location - only where a page states them
//   about       the opening of its about page, in its own words
//   pages       its section pages, which exist and may be linked
//   conversion  where a ready reader goes, checked again now
//
// Nothing here is inferred. Every entry is text a page carried
// (lib/audit/site-extract.ts kept it at crawl time, migration 095), every URL
// is one that answered 2xx, and what could not be found or checked is said in
// `notes` so the prompt can tell the writer plainly instead of leaving a gap
// it would fill.
//
// Costs no model call and no paid API: one database read, and at most three
// plain GETs to the customer's own site to re-check the conversion page.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SafeFetch } from "@/lib/public-tools/safe-fetch";
import type { ResearchLayer } from "@/lib/seo/research";
import type { SiteFacts } from "@/lib/ai/types";
import { fold, ROLE_LANGUAGES, type SitePageExtract } from "@/lib/audit/site-extract";
import type { ObservedCheck } from "@/lib/onboarding/business-profile";
import { absoluteOnSite, checkSiteUrl } from "@/lib/onboarding/observed-facts";
import { classifyHref, normaliseSiteUrl } from "@/lib/seo/links";
import { ownPageName, shopPageKind, withoutSiteName } from "@/lib/content/own-page-names";
import { LISTING_BYTES, pageIsFor, readPage, type ReadPage } from "@/lib/content/shop-listing";

/** A `site_pages` row, as much of it as the facts are built from. */
export interface SitePageRow {
  url: string;
  title: string | null;
  h1: string | null;
  page_type?: string | null;
  status: number | null;
  extract: SitePageExtract | null;
}

const MAX_OFFERINGS = 12;
const MAX_WORK = 12;
const MAX_STATED = 8;
const MAX_PAGES = 10;
const MAX_PEOPLE = 8;
/** Conversion candidates re-checked per draft. Each is one GET to the customer's site. */
const MAX_CONVERSION_CHECKS = 3;

const ROLE_NAME: Record<string, string> = {
  home: "Home",
  offering: "Services",
  work: "Work",
  about: "About",
  contact: "Contact",
  pricing: "Pricing",
};

function isOk(status: number | null): boolean {
  return typeof status === "number" && status >= 200 && status < 300;
}

/**
 * A page the site has: it answered 2xx on the last crawl, or it carries an
 * extract. An extract is only ever written from a 2xx body and is cleared
 * when the page answers 404/410, and a crawl that could not read the page (a
 * timeout, a 429, a 5xx) leaves it alone (lib/seo/site-crawl.ts). So a
 * business page does not drop out of what the writer knows because one
 * nightly run was rate-limited; the notes say it was not re-read.
 */
export function isReadPage(row: Pick<SitePageRow, "status" | "extract">): boolean {
  return isOk(row.status) || row.extract?.v === 1;
}

/** The PostgREST filter for `isReadPage`, so the query and the check cannot drift. */
export const READ_PAGE_FILTER = "and(status.gte.200,status.lt.300),extract.not.is.null";

function pathDepth(url: string): number {
  try {
    return new URL(url).pathname.split("/").filter(Boolean).length;
  } catch {
    return 99;
  }
}

/**
 * Build the facts from the rows, without the conversion page (which needs a
 * network check; see `resolveConversionPage`). Pure, so what the writer is
 * told can be tested against fixture rows.
 */
export function buildSiteFacts(rows: SitePageRow[], domain: string): SiteFacts {
  const read = rows.filter(isReadPage);
  const byKey = new Map<string, SitePageRow>();
  for (const r of read) {
    const key = normaliseSiteUrl(r.url, domain);
    if (!byKey.has(key) || (!byKey.get(key)!.extract && r.extract)) byKey.set(key, r);
  }
  const pages = [...byKey.values()].sort((a, b) => pathDepth(a.url) - pathDepth(b.url));
  /** A same-site URL the writer may link: only one we fetched ourselves. */
  const fetchedUrl = (url: string): string | null => byKey.get(normaliseSiteUrl(url, domain))?.url ?? null;
  const isSameSite = (url: string) => classifyHref(url, domain) === "internal";
  /**
   * Whether a link on a section's index page is an item of that section:
   * under the same first path segment (`/hizmetler/web` on `/hizmetler`), or
   * a fetched page with the same role. A services page also links "Contact
   * us", and that is not a service.
   */
  const inSection = (indexUrl: string, url: string, role: string): boolean => {
    const first = (u: string) => {
      try {
        return new URL(u).pathname.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
      } catch {
        return "";
      }
    };
    if (first(indexUrl) && first(indexUrl) === first(url) && normaliseSiteUrl(indexUrl, domain) !== normaliseSiteUrl(url, domain)) return true;
    return byKey.get(normaliseSiteUrl(url, domain))?.extract?.role === role;
  };

  const facts: SiteFacts = {
    pagesRead: pages.length,
    offerings: [],
    work: [],
    stated: [],
    about: null,
    people: [],
    headings: [],
    pages: [],
    conversion: null,
    notes: [],
  };

  const addNamed = (
    list: { name: string; url: string | null }[],
    cap: number,
    name: string | null | undefined,
    url: string | null,
  ) => {
    const clean = (name ?? "").replace(/\s+/g, " ").trim();
    if (clean.length < 2 || list.length >= cap) return;
    const existing = list.find((x) => fold(x.name) === fold(clean));
    if (existing) {
      if (!existing.url && url) existing.url = url;
      return;
    }
    list.push({ name: clean, url });
  };
  /** A link's URL as the writer may use it: fetched when on this site, as-is when elsewhere. */
  const linkUrl = (url: string): string | null => (isSameSite(url) ? fetchedUrl(url) : url);

  const withExtract = pages.filter((p): p is SitePageRow & { extract: SitePageExtract } => p.extract?.v === 1);

  // Detail pages first: a page about one service names it best.
  for (const p of withExtract.filter((x) => x.extract.role === "offering" && x.extract.detail)) {
    addNamed(facts.offerings, MAX_OFFERINGS, p.extract.name ?? p.h1 ?? p.title, p.url);
  }
  for (const p of withExtract.filter((x) => x.extract.role === "offering" && !x.extract.detail)) {
    for (const l of p.extract.links) {
      if (inSection(p.url, l.url, "offering")) addNamed(facts.offerings, MAX_OFFERINGS, l.text, linkUrl(l.url));
    }
  }

  for (const p of withExtract.filter((x) => x.extract.role === "work" && x.extract.detail)) {
    addNamed(facts.work, MAX_WORK, p.extract.name ?? p.h1 ?? p.title, p.url);
  }
  for (const p of withExtract.filter((x) => x.extract.role === "work" && !x.extract.detail)) {
    // A portfolio names its projects by linking them, often to the live app
    // or the client's site rather than to a page here.
    for (const l of p.extract.links) {
      if (!isSameSite(l.url) || inSection(p.url, l.url, "work")) addNamed(facts.work, MAX_WORK, l.text, linkUrl(l.url));
    }
  }

  // The homepage last: on a one-page site it is where the services and the
  // work are, and on any other it repeats what the section pages say.
  for (const role of ["offering", "work", "pricing", "home"] as const) {
    for (const p of withExtract.filter((x) => x.extract.role === role && !x.extract.detail && x.extract.headings?.length)) {
      if (facts.headings.length >= 4) break;
      facts.headings.push({ page: p.extract.name ?? p.h1 ?? p.title ?? ROLE_NAME[role] ?? "Home", url: p.url, items: p.extract.headings });
    }
  }

  const seenStated = new Set<string>();
  for (const role of ["about", "home", "contact"] as const) {
    for (const p of withExtract.filter((x) => x.extract.role === role)) {
      for (const s of p.extract.stated) {
        const key = fold(s.text);
        if (seenStated.has(key) || facts.stated.length >= MAX_STATED) continue;
        seenStated.add(key);
        facts.stated.push({ kind: s.kind, text: s.text, source: p.url, ...(s.from ? { from: s.from } : {}) });
      }
    }
  }

  const about = withExtract.find((x) => x.extract.role === "about" && x.extract.text);
  if (about) facts.about = { text: about.extract.text, source: about.url };

  // The team, as the about pages name it, then anyone the homepage declares
  // in structured data. One entry per name.
  const seenPeople = new Set<string>();
  for (const role of ["about", "home"] as const) {
    for (const p of withExtract.filter((x) => x.extract.role === role)) {
      for (const person of p.extract.people ?? []) {
        const key = fold(person.name);
        if (seenPeople.has(key) || facts.people.length >= MAX_PEOPLE) continue;
        seenPeople.add(key);
        facts.people.push({ name: person.name, role: person.role, source: p.url, ...(person.from ? { from: person.from } : {}) });
      }
    }
  }

  for (const role of ["offering", "work", "about", "contact", "pricing"] as const) {
    for (const p of withExtract.filter((x) => x.extract.role === role && !x.extract.detail)) {
      if (facts.pages.length >= MAX_PAGES || facts.pages.some((x) => x.url === p.url)) continue;
      facts.pages.push({ role: ROLE_NAME[role], name: p.extract.name ?? p.h1 ?? p.title ?? ROLE_NAME[role], url: p.url });
    }
  }

  const stale = pages.filter((p) => !isOk(p.status));
  if (stale.length) {
    facts.notes.push(
      `${stale.length} of these pages did not answer the latest crawl (${[...new Set(stale.map((p) => (p.status ? `HTTP ${p.status}` : "no answer")))].join(", ")}); ` +
        "what they say is from the last time they answered.",
    );
  }

  if (facts.pagesRead === 0) {
    facts.notes.push("No page of this site has been read yet, so nothing is known about it beyond the profile.");
  } else if (!withExtract.some((x) => x.extract.role !== "home")) {
    facts.notes.push(
      `None of the ${facts.pagesRead} pages read was recognised as a services, portfolio, about or contact page. ` +
        `Pages are recognised by their structured data, or by their names in ${ROLE_LANGUAGES.slice(0, -1).join(", ")} ` +
        `and ${ROLE_LANGUAGES[ROLE_LANGUAGES.length - 1]}; a site in another language was not checked this way.`,
    );
  }
  return facts;
}

/** The pages worth offering as the conversion page, best first. */
export function conversionCandidates(rows: SitePageRow[], domain: string): string[] {
  const facts = rows.filter((r) => isReadPage(r) && r.extract?.v === 1 && !r.extract.detail);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const role of ["contact", "pricing"] as const) {
    for (const r of facts.filter((x) => x.extract!.role === role).sort((a, b) => pathDepth(a.url) - pathDepth(b.url))) {
      const key = normaliseSiteUrl(r.url, domain);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r.url);
    }
  }
  return out;
}

/**
 * A phone number or an email address saved as the conversion page, as a
 * `tel:` / `mailto:` URL, or null for anything else.
 *
 * A real clinic's profile held `tel:` and a number as its conversion page
 * (2026-09-27). `absoluteOnSite` answers null for any scheme but http(s), so
 * the number was dropped without a word and the article closed on the
 * homepage. Only a person can have put one there: the site read stores only
 * a page it fetched (lib/onboarding/observed-facts.ts). A number cannot be
 * opened to check, so it is used as the owner gave it, and the check says so.
 */
export function directContact(value: string | null | undefined): string | null {
  const v = value?.trim() ?? "";
  const tel = v.match(/^tel:\s*(\+?[\d\s().\-/]+)$/i);
  if (tel && (tel[1].match(/\d/g)?.length ?? 0) >= 6) return `tel:${tel[1].replace(/[^\d+]/g, "")}`;
  const mail = v.match(/^mailto:\s*([^\s@?]+@[^\s@?]+\.[^\s@?]+)$/i);
  if (mail) return `mailto:${mail[1]}`;
  return null;
}

export interface ConversionOutcome {
  conversion: SiteFacts["conversion"];
  /** For the reviewer: what was checked, and why the page is what it is. */
  note: string;
  /** The page as it was opened, when it answered. */
  page?: ReadPage;
}

/**
 * Where a ready reader goes, checked now.
 *
 * The saved conversion page first - it was checked when the profile was
 * proposed, or a person typed it - then the contact and pricing pages the
 * crawl read. Each is opened once. A page that answers is used; a page that
 * is definitively gone is skipped; a page the site will not let us check
 * right now (a rate limit, a bot wall) is used only if it had already been
 * shown to exist, and the note says it was not re-checked. When none is
 * left, there is no conversion page, and the prompt says so rather than
 * letting the writer build one from a word.
 */
export async function resolveConversionPage(opts: {
  stored: string | null | undefined;
  storedCheck?: ObservedCheck | null;
  candidates: string[];
  domain: string;
  fetch?: SafeFetch;
}): Promise<ConversionOutcome> {
  const { domain } = opts;
  const direct = directContact(opts.stored);
  if (direct) {
    const what = direct.startsWith("tel:") ? "phone number" : "email address";
    return {
      conversion: { url: direct, check: `the ${what} saved in the business profile; a ${what} cannot be opened to check, so it is used as given` },
      note: `The saved conversion ${what} ${direct.replace(/^(?:tel|mailto):/, "")} is used as given.`,
    };
  }
  const failures: string[] = [];
  const stored = opts.stored?.trim() ? absoluteOnSite(opts.stored, domain) : null;
  const tried = new Set<string>();

  const attempt = async (url: string, shownBefore: boolean, label: string, anyHost = false): Promise<ConversionOutcome | null> => {
    tried.add(normaliseSiteUrl(url, domain));
    const check = await checkSiteUrl(url, domain, { fetch: opts.fetch, anyHost, keep: LISTING_BYTES });
    // `check` completes a sentence the prompt starts; `note` is a sentence of its own.
    const inline = label.charAt(0).toLowerCase() + label.slice(1);
    if (check.state === "verified") {
      return {
        conversion: { url: check.url, check: `${inline} answered HTTP ${check.status} when this draft was written` },
        note: `${label} ${check.url} answered HTTP ${check.status}.`,
        ...(check.html ? { page: readPage(check.url, check.html, domain, check.cut) } : {}),
      };
    }
    if (check.state === "unverified" && shownBefore) {
      return {
        conversion: { url, check: `${inline} was shown to exist before; not re-checked now (${check.reason})` },
        note: `${label} ${url} could not be re-checked now (${check.reason}); used because it answered before.`,
      };
    }
    failures.push(`${url} ${check.state === "unverified" ? `could not be checked (${check.reason})` : check.reason.startsWith("HTTP") ? `answered ${check.reason}` : check.reason}`);
    return null;
  };

  // Why the saved page was passed over, for the note; null when there was
  // none or it was used.
  let storedFailure: string | null = null;
  if (stored) {
    // Shown to exist before: the site read checked this very URL (a person
    // may have typed a different one since), or the crawl fetched it.
    const same = (u: string | null | undefined) => {
      const abs = u ? absoluteOnSite(u, domain) : null;
      return abs !== null && normaliseSiteUrl(abs, domain) === normaliseSiteUrl(stored, domain);
    };
    const storedVerified = Boolean(opts.storedCheck?.verified && same(opts.storedCheck.proposed)) || opts.candidates.some(same);
    // A stored page on another host can only have been typed by a person:
    // the site read refuses to store one (lib/onboarding/observed-facts.ts).
    const hit = await attempt(stored, storedVerified, "The saved conversion page", classifyHref(stored, domain) !== "internal");
    if (hit) return hit;
    storedFailure = failures[failures.length - 1] ?? null;
  }
  let checks = 0;
  for (const url of opts.candidates) {
    if (checks >= MAX_CONVERSION_CHECKS) break;
    if (tried.has(normaliseSiteUrl(url, domain))) continue;
    checks++;
    // Every candidate was fetched with a 2xx by the crawl: shown to exist.
    const hit = await attempt(url, true, "The contact page read on the site");
    if (hit) {
      return storedFailure
        ? { ...hit, note: `The saved conversion page ${storedFailure}; using ${hit.conversion!.url} instead. ${hit.note}` }
        : hit;
    }
  }
  if (!stored && opts.candidates.length === 0) {
    return { conversion: null, note: "No contact, booking or pricing page was found among the pages read, and none is saved." };
  }
  return { conversion: null, note: `No conversion page could be confirmed: ${failures.join("; ")}.` };
}

function isRootUrl(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") === "";
  } catch {
    return false;
  }
}

/**
 * The page the approved brief sends this article's reader to, checked now.
 *
 * A real store, 2026-10-21: its site sat behind a Cloudflare challenge, so no
 * page was ever read and there was no conversion page. The brief named its
 * product page, the draft named the product, and nothing linked it: the
 * writer had been told to link no page of the site at all, and a link it had
 * written would have been removed as unknown.
 *
 * The brief's path is a model's pick (lib/keyword-research/opportunity.ts
 * keeps it on the site, nothing more), so it is opened once. A page that
 * answers is used. A page that is gone is not. A page the site would not let
 * us check is used only when the site refused every page (`siteRead` false):
 * there, a refusal says nothing about this page that it does not say about
 * the homepage, and the check says it was not checked. The homepage is no
 * product page: the closing section already points the reader to the business.
 */
export async function resolveBriefPage(opts: {
  path: string | null | undefined;
  offering?: string | null;
  domain: string;
  siteRead: boolean;
  fetch?: SafeFetch;
}): Promise<{ page: NonNullable<SiteFacts["briefPage"]> | null; note: string | null; read?: ReadPage }> {
  const url = opts.path?.trim() ? absoluteOnSite(opts.path, opts.domain) : null;
  if (!url || isRootUrl(url) || classifyHref(url, opts.domain) !== "internal") return { page: null, note: null };
  const offering = opts.offering?.trim() || null;
  const check = await checkSiteUrl(url, opts.domain, { fetch: opts.fetch, keep: LISTING_BYTES });
  if (check.state === "verified") {
    return {
      page: { url: check.url, offering, check: `answered HTTP ${check.status} when this draft was written` },
      note: null,
      ...(check.html ? { read: readPage(check.url, check.html, opts.domain, check.cut) } : {}),
    };
  }
  if (check.state === "unverified" && !opts.siteRead) {
    return {
      page: { url, offering, check: `named in the approved brief; not checked, because the site refuses our reader (${check.reason})` },
      note: `The brief's page ${url} could not be checked (${check.reason}); offered because the site refuses every read.`,
    };
  }
  return {
    page: null,
    note: `The brief's page ${url} ${check.state === "unverified" ? `could not be checked (${check.reason})` : check.state === "dead" && check.reason.startsWith("HTTP") ? `answered ${check.reason}` : check.reason}, so it is not offered.`,
  };
}

/** One line for the draft's research panel: what the writer was told, and from what. */
function layerDetail(facts: SiteFacts, conversionNote: string): string {
  const parts = [
    `${facts.offerings.length} offering${facts.offerings.length === 1 ? "" : "s"}`,
    `${facts.work.length} piece${facts.work.length === 1 ? "" : "s"} of work`,
    `${facts.stated.length} stated fact${facts.stated.length === 1 ? "" : "s"}`,
  ];
  return [`${parts.join(", ")} from ${facts.pagesRead} page${facts.pagesRead === 1 ? "" : "s"} read.`, conversionNote, ...facts.notes]
    .filter(Boolean)
    .join(" ");
}

/**
 * The brief's page as the writer is told about it: with the brief's offering
 * unless the page is known to be of everything the shop sells.
 *
 * A shop's first article said "catalogue of X with personalised advice" on
 * two links that open everything the shop sells. The words were the brief's
 * offering; the prompt had said the page was for it, and asked
 * for the product's name on the link. The brief's page is often the general
 * one - with no better page known, the plan sends the reader to the page the
 * profile saved - so what it is for is read off the page.
 */
export function describeBriefPage(
  page: NonNullable<SiteFacts["briefPage"]>,
  read: ReadPage | null,
  topic: { keyword: string | null | undefined; name: string | null },
): NonNullable<SiteFacts["briefPage"]> {
  const named = topic.name ? { ...page, name: topic.name } : page;
  const forIt = read && topic.keyword ? pageIsFor(read, { query: topic.keyword, offering: page.offering }) : null;
  return forIt === false ? { ...named, offering: null, general: true } : named;
}

/**
 * The facts for one draft, with the conversion page re-checked. Never
 * throws: a draft is still written without them, and the layer says why.
 * `generalPages` are the shop's pages of everything it sells that were just
 * opened and are not the topic's, for the check of the draft's link texts
 * (lib/content/link-text.ts); they are not for the writer.
 */
export async function loadSiteFacts(
  supabase: SupabaseClient,
  workspaceId: string,
  domain: string | null | undefined,
  profile: unknown,
  opts: { fetch?: SafeFetch; brief?: { conversionPath?: string | null; offering?: string | null } | null; keyword?: string | null } = {},
): Promise<{ facts: SiteFacts; layer: ResearchLayer; generalPages?: ReadPage[] }> {
  const empty = (note: string): SiteFacts => ({
    pagesRead: 0, offerings: [], work: [], headings: [], stated: [], about: null, people: [], pages: [], conversion: null, notes: [note],
  });
  if (!domain) {
    const facts = empty("This workspace has no domain, so none of the business's pages could be read.");
    return { facts, layer: { id: "site_facts", status: "unavailable", detail: facts.notes[0] } };
  }
  try {
    const { data, error } = await supabase
      .from("site_pages")
      .select("url, title, h1, page_type, status, extract")
      .eq("workspace_id", workspaceId)
      .or(READ_PAGE_FILTER)
      .limit(1000);
    if (error) {
      const facts = empty(`The business's pages could not be read from the database (${error.message}).`);
      return { facts, layer: { id: "site_facts", status: "failed", detail: facts.notes[0] } };
    }
    // A stable order: without one the facts, and so the writer's prompt, came
    // back in a different order on two drafts of the same site.
    const rows = ((data ?? []) as SitePageRow[]).slice().sort((a, b) => a.url.localeCompare(b.url));
    const facts = buildSiteFacts(rows, domain);

    const p = (profile && typeof profile === "object" ? profile : {}) as {
      name?: unknown;
      conversionUrl?: unknown;
      observedChecks?: { conversionUrl?: ObservedCheck | null } | null;
    };
    const outcome = await resolveConversionPage({
      stored: typeof p.conversionUrl === "string" ? p.conversionUrl : null,
      storedCheck: p.observedChecks?.conversionUrl ?? null,
      candidates: conversionCandidates(rows, domain),
      domain,
      fetch: opts.fetch,
    });
    const same = (a: string, b: string) => normaliseSiteUrl(a, domain) === normaliseSiteUrl(b, domain);
    const own = { business: typeof p.name === "string" ? p.name : null, domain };
    // The crawl's title and heading, with what the page itself said just now.
    const known = (url: string, read: ReadPage | undefined): ReadPage | null => {
      const stored = rows.find((r) => same(r.url, url));
      if (!read && !stored) return null;
      return withoutSiteName({ ...read, url, title: read?.title ?? stored?.title, h1: read?.h1 ?? stored?.h1 }, own);
    };
    // Only a shop's page is linked by its name: "Contact" is what a page is
    // called, and "book a visit" is what the link to it should say.
    const nameOf = (page: ReadPage | null) =>
      page && shopPageKind(page.url) && classifyHref(page.url, domain) === "internal" ? ownPageName(page, { domain, others: rows }) : null;

    const conversionPage = outcome.conversion ? known(outcome.conversion.url, outcome.page) : null;
    const conversionName = nameOf(conversionPage);
    facts.conversion = outcome.conversion && (conversionName ? { ...outcome.conversion, name: conversionName } : outcome.conversion);
    if (!outcome.conversion) facts.notes.push(outcome.note);
    let briefPage: ReadPage | null = null;
    if (opts.brief?.conversionPath) {
      const isConversion = outcome.conversion && same(outcome.conversion.url, absoluteOnSite(opts.brief.conversionPath, domain) ?? "");
      const brief = isConversion
        ? { page: { url: outcome.conversion!.url, offering: opts.brief.offering?.trim() || null, check: outcome.conversion!.check }, note: null, read: outcome.page }
        : await resolveBriefPage({ path: opts.brief.conversionPath, offering: opts.brief.offering, domain, siteRead: facts.pagesRead > 0, fetch: opts.fetch });
      briefPage = brief.page ? known(brief.page.url, brief.read) : null;
      facts.briefPage = brief.page && describeBriefPage(brief.page, briefPage, { keyword: opts.keyword, name: nameOf(briefPage) });
      if (brief.note) facts.notes.push(brief.note);
    }
    const topic = { query: opts.keyword ?? "", offering: opts.brief?.offering };
    const generalPages = [briefPage, conversionPage].filter(
      (page): page is ReadPage => page !== null && shopPageKind(page.url) === "catalogue" && pageIsFor(page, topic) === false,
    );
    return {
      facts,
      layer: {
        id: "site_facts",
        status: facts.pagesRead > 0 ? "ok" : "unavailable",
        detail: layerDetail(facts, outcome.conversion ? outcome.note : ""),
      },
      generalPages,
    };
  } catch (err) {
    const facts = empty(`The business's pages could not be read (${err instanceof Error ? err.message : "unknown error"}).`);
    return { facts, layer: { id: "site_facts", status: "failed", detail: facts.notes[0] } };
  }
}
