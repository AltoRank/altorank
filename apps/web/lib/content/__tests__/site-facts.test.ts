import { describe, it, expect } from "vitest";
import { buildSiteFacts, conversionCandidates, loadSiteFacts, READ_PAGE_FILTER, resolveBriefPage, resolveConversionPage, type SitePageRow } from "../site-facts";
import { extractSitePage } from "@/lib/audit/site-extract";
import { buildSystemPrompt, buildSiteFactsSection, siteFactUrls } from "@/lib/ai/prompts";
import { fakeFetch } from "@/lib/public-tools/__tests__/fake-fetch";

// A real signup, 2026-09-22 (Turkish web/mobile agency): the first article
// marketed the category, because the writer got three profile fields and none
// of the services, portfolio, about or contact pages the crawl had read. The
// pages below are invented; the shape is his.

const DOMAIN = "ornek-ajans.example";
const O = `https://${DOMAIN}`;
const NOW = new Date("2026-09-25T00:00:00Z");

const shell = (title: string, main: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body><nav><a href="/iletisim">İletişim</a></nav><main>${main}</main></body></html>`;

/** A row as the crawl stores it: an extract only from a 2xx body; a 404 clears it. */
function row(url: string, html: string, status = 200): SitePageRow {
  const answered = status >= 200 && status < 300;
  return { url, title: null, h1: null, page_type: "page", status, extract: answered ? extractSitePage(html, url, { now: NOW }) : null };
}

const ROWS: SitePageRow[] = [
  row(`${O}/`, shell("Örnek Ajans", `<h1>Örnek Ajans</h1><p>2012'den beri mobil uygulama geliştiriyoruz.</p>`)),
  row(
    `${O}/hizmetler`,
    shell(
      "Hizmetlerimiz",
      `<h1>Hizmetlerimiz</h1><h2>Mobil Uygulama Geliştirme</h2><h2>Neden Biz?</h2>
       <p><a href="/hizmetler/mobil-uygulama">Mobil Uygulama Geliştirme</a>
          <a href="/hizmetler/web-tasarim">Web Tasarım</a>
          <a href="/iletisim">Bize ulaşın</a></p>`,
    ),
  ),
  row(`${O}/hizmetler/mobil-uygulama`, shell("Mobil Uygulama Geliştirme", "<h1>Mobil Uygulama Geliştirme</h1><p>iOS ve Android.</p>")),
  row(
    `${O}/referanslar`,
    shell(
      "Referanslarımız",
      `<h1>Referanslarımız</h1>
       <a href="https://play.google.com/store/apps/details?id=com.example.kargo">Kargo Takip Uygulaması</a>
       <a href="/referanslar/lezzet-duragi">Lezzet Durağı Web Sitesi</a>`,
    ),
  ),
  row(`${O}/hakkimizda`, shell("Hakkımızda", "<h1>Hakkımızda</h1><p>Örnek Ajans 2012 yılında kuruldu.</p><p>15 kişilik ekibimizle çalışıyoruz.</p>")),
  row(`${O}/iletisim`, shell("İletişim", "<h1>İletişim</h1><p>Adres: Moda Cad. No:1 Kadıköy/İstanbul</p>")),
  // A page that did not answer contributes nothing, and is not a page the writer may link.
  row(`${O}/fiyatlar`, shell("Fiyatlar", "<h1>Fiyatlar</h1>"), 404),
  // A post: no extract.
  { url: `${O}/blog/uygulama-maliyeti`, title: "Uygulama maliyeti", h1: null, page_type: "article", status: 200, extract: null },
];

describe("buildSiteFacts", () => {
  const facts = buildSiteFacts(ROWS, DOMAIN);

  it("names what the business sells from its own pages, with a URL only for a page that was fetched", () => {
    expect(facts.pagesRead).toBe(7);
    expect(facts.offerings).toEqual([
      { name: "Mobil Uygulama Geliştirme", url: `${O}/hizmetler/mobil-uygulama` },
      // Linked from the services page, never fetched: named, not linkable.
      { name: "Web Tasarım", url: null },
    ]);
    // "Bize ulaşın" is a contact link on the services page, not a service.
    expect(facts.offerings.some((o) => o.name === "Bize ulaşın")).toBe(false);
  });

  it("keeps the portfolio's projects by the names the site uses, including the store link out", () => {
    expect(facts.work).toEqual([
      { name: "Kargo Takip Uygulaması", url: "https://play.google.com/store/apps/details?id=com.example.kargo" },
      { name: "Lezzet Durağı Web Sitesi", url: null },
    ]);
  });

  it("keeps what the about, home and contact pages state, with the page it came from", () => {
    expect(facts.stated).toEqual([
      { kind: "founded", text: "Örnek Ajans 2012 yılında kuruldu.", source: `${O}/hakkimizda` },
      { kind: "team", text: "15 kişilik ekibimizle çalışıyoruz.", source: `${O}/hakkimizda` },
      { kind: "founded", text: "2012'den beri mobil uygulama geliştiriyoruz.", source: `${O}/` },
      { kind: "location", text: "Adres: Moda Cad. No:1 Kadıköy/İstanbul", source: `${O}/iletisim` },
    ]);
  });

  it("keeps index headings apart from the named offerings, as the page's outline", () => {
    expect(facts.headings).toEqual([{ page: "Hizmetlerimiz", url: `${O}/hizmetler`, items: ["Mobil Uygulama Geliştirme", "Neden Biz?"] }]);
  });

  it("lists the section pages that exist, and not the one that answered 404", () => {
    expect(facts.pages.map((p) => p.url)).toEqual([`${O}/hizmetler`, `${O}/referanslar`, `${O}/hakkimizda`, `${O}/iletisim`]);
    expect(conversionCandidates(ROWS, DOMAIN)).toEqual([`${O}/iletisim`]);
  });

  it("offers a contact page nested under the corporate menu as the conversion page", () => {
    // `/kurumsal/iletisim` used to be read as a page inside the about section,
    // and a contact page the crawl had fetched was never offered.
    const nested = [
      row(`${O}/kurumsal/hakkimizda`, shell("Hakkımızda", "<h1>Hakkımızda</h1><p>Örnek Ajans 2012 yılında kuruldu.</p>")),
      row(`${O}/kurumsal/iletisim`, shell("İletişim", "<h1>İletişim</h1><p>Adres: Moda Cad. No:1 Kadıköy/İstanbul</p>")),
    ];
    expect(conversionCandidates(nested, DOMAIN)).toEqual([`${O}/kurumsal/iletisim`]);
    expect(buildSiteFacts(nested, DOMAIN).pages.map((p) => [p.role, p.url])).toEqual([
      ["About", `${O}/kurumsal/hakkimizda`],
      ["Contact", `${O}/kurumsal/iletisim`],
    ]);
  });

  it("keeps a business page whose latest crawl was rate-limited, and says it was not re-read", () => {
    // The nightly crawl got a 429 for the about page: its extract stood (it
    // is only cleared by a 404/410), and what it says is still true.
    const rows = ROWS.map((r) => (r.url === `${O}/hakkimizda` ? { ...r, status: 429 } : r));
    const facts = buildSiteFacts(rows, DOMAIN);
    expect(facts.pagesRead).toBe(7);
    expect(facts.stated[0]).toEqual({ kind: "founded", text: "Örnek Ajans 2012 yılında kuruldu.", source: `${O}/hakkimizda` });
    expect(facts.notes).toContain("1 of these pages did not answer the latest crawl (HTTP 429); what they say is from the last time they answered.");
    // A page that answered 404 was cleared by that crawl and stays out.
    expect(facts.pages.some((p) => p.url === `${O}/fiyatlar`)).toBe(false);
  });

  it("says so when no page was recognised, and names the languages it can recognise", () => {
    const fi = buildSiteFacts([{ url: "https://example.fi/yhteystiedot", title: "Yhteystiedot", h1: null, status: 200, extract: null }], "example.fi");
    expect(fi.notes[0]).toMatch(/None of the 1 pages read was recognised/);
    expect(fi.notes[0]).toMatch(/English, Turkish, Italian, Spanish, French, German, Portuguese and Dutch/);
    expect(buildSiteFacts([], DOMAIN).notes[0]).toMatch(/No page of this site has been read yet/);
  });
});

describe("resolveConversionPage", () => {
  it("uses the saved page when it answers", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 200 } });
    const out = await resolveConversionPage({ stored: "/iletisim", candidates: [], domain: DOMAIN, fetch });
    expect(out.conversion).toEqual({ url: `${O}/iletisim`, check: "the saved conversion page answered HTTP 200 when this draft was written" });
  });

  it("replaces a saved page that answers 404 with the contact page the crawl read", async () => {
    const fetch = fakeFetch({ [`${O}/contact`]: { status: 404 }, [`${O}/iletisim`]: { status: 200 } });
    const out = await resolveConversionPage({ stored: `${O}/contact`, candidates: [`${O}/iletisim`], domain: DOMAIN, fetch });
    expect(out.conversion?.url).toBe(`${O}/iletisim`);
    expect(out.note).toMatch(/The saved conversion page https:\/\/ornek-ajans\.example\/contact answered HTTP 404, page gone; using https:\/\/ornek-ajans\.example\/iletisim instead/);
  });

  it("keeps a page shown to exist before when the site rate-limits the re-check, and says it was not re-checked", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 429 } });
    const out = await resolveConversionPage({ stored: null, candidates: [`${O}/iletisim`], domain: DOMAIN, fetch });
    expect(out.conversion?.check).toMatch(/not re-checked now \(HTTP 429, could not verify\)/);
  });

  it("does not use a never-verified saved page the site will not let us check", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 429 } });
    const out = await resolveConversionPage({ stored: "/iletisim", candidates: [], domain: DOMAIN, fetch });
    expect(out.conversion).toBeNull();
    expect(out.note).toMatch(/could not be checked/);
  });

  it("accepts a booking page a person typed on another host, checked like any other", async () => {
    const fetch = fakeFetch({ "https://booking.example/ornek": { status: 200 } });
    const out = await resolveConversionPage({ stored: "https://booking.example/ornek", candidates: [], domain: DOMAIN, fetch });
    expect(out.conversion?.url).toBe("https://booking.example/ornek");
  });

  it("returns none, with the reason, when nothing answers", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 404 } });
    const out = await resolveConversionPage({ stored: "/iletisim", candidates: [], domain: DOMAIN, fetch });
    expect(out).toEqual({ conversion: null, note: `No conversion page could be confirmed: ${O}/iletisim answered HTTP 404, page gone.` });
  });
});

describe("loadSiteFacts", () => {
  function db(rows: SitePageRow[], error: { message: string } | null = null) {
    const filters: string[] = [];
    const chain = {
      eq: () => chain,
      or: (f: string) => {
        filters.push(f);
        return chain;
      },
      // What READ_PAGE_FILTER asks PostgREST for: answered 2xx, or carries an extract.
      limit: async () => {
        expect(filters).toEqual([READ_PAGE_FILTER]);
        return { data: error ? null : rows.filter((r) => ((r.status ?? 0) >= 200 && (r.status ?? 0) < 300) || r.extract !== null), error };
      },
    };
    return { from: () => ({ select: () => chain }) } as never;
  }

  it("builds the facts and re-checks the saved conversion page, for the research panel too", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 200 } });
    const { facts, layer } = await loadSiteFacts(db(ROWS), "ws-1", DOMAIN, { conversionUrl: "/iletisim" }, { fetch });
    expect(facts.conversion?.url).toBe(`${O}/iletisim`);
    expect(layer).toMatchObject({ id: "site_facts", status: "ok" });
    expect(layer.detail).toMatch(/^2 offerings, 2 pieces of work, 4 stated facts from 7 pages read\./);
  });

  it("says why when the table cannot be read, and throws nothing", async () => {
    const { facts, layer } = await loadSiteFacts(db([], { message: "column site_pages.extract does not exist" }), "ws-1", DOMAIN, null);
    expect(layer.status).toBe("failed");
    expect(facts.notes[0]).toMatch(/column site_pages\.extract does not exist/);
  });
});

describe("the writer prompt", () => {
  it("carries the business's own facts, the rule to market its offer with them, and the ban on inventing", async () => {
    const facts = buildSiteFacts(ROWS, DOMAIN);
    facts.conversion = { url: `${O}/iletisim`, check: "answered HTTP 200 when this draft was written" };
    const p = buildSystemPrompt({
      keyword: "mobil uygulama ajansı",
      language: "Turkish",
      site: { name: "Örnek Ajans", description: "İstanbul'da mobil uygulama ajansı.", audiences: [], offerings: ["mobil uygulama geliştirme"], confirmed: true },
      siteFacts: facts,
    });
    expect(p).toContain("WHAT THIS BUSINESS'S OWN SITE SAYS (read from 7 of its pages that answered):");
    expect(p).toContain(`- Mobil Uygulama Geliştirme: ${O}/hizmetler/mobil-uygulama`);
    expect(p).toContain("- Kargo Takip Uygulaması: https://play.google.com/store/apps/details?id=com.example.kargo");
    expect(p).toContain(`- "Örnek Ajans 2012 yılında kuruldu." (${O}/hakkimizda)`);
    expect(p).toContain(`Where a reader who is ready should go: ${O}/iletisim`);
    expect(p).toContain("Market its own offer with these facts, not the category.");
    expect(p).toContain("Never invent clients, projects, results, numbers,");
    expect(p).toContain("prices, years, team sizes");
    expect(p).toContain("What people buy from it, in the owner's confirmed words: mobil uygulama geliştirme");
    // No articles in the pool, but its own pages may be linked by exact URL.
    expect(p).toContain("INTERNAL LINKS — only the business's own pages listed above.");
    expect(p).not.toContain("INTERNAL LINKS — do not add any.");
  });

  it("does not call offerings a model read off the site the owner's confirmed words", () => {
    // The scheduled repair saves the model's reading of the site unattended.
    const site = { name: "Örnek Ajans", description: "İstanbul'da mobil uygulama ajansı.", audiences: [], offerings: ["mobil uygulama geliştirme"], confirmed: false };
    const p = buildSystemPrompt({ keyword: "k", site });
    expect(p).not.toContain("owner's confirmed words");
    expect(p).toContain("- What people buy from it, as read from its site (not confirmed by the owner; assert only what its own pages below say): mobil uygulama geliştirme");
    expect(p).toContain("- This profile was read from the site by a model; the owner has not confirmed it.");
  });

  it("tells the writer plainly when no conversion page could be confirmed", () => {
    const facts = buildSiteFacts([], DOMAIN);
    const section = buildSiteFactsSection(facts);
    expect(section).toContain("NO PAGE COULD BE CONFIRMED");
    expect(section).toContain("do not write a path such as /contact");
    expect(section).toContain("Do not fill that gap");
    // Nothing to link: the old "do not add any" rule stands.
    expect(buildSystemPrompt({ keyword: "k", siteFacts: facts })).toContain("INTERNAL LINKS — do not add any.");
  });

  it("gives structured-data facts as values, not as the site's quoted words", () => {
    // The page's JSON-LD has no wording to quote. An English sentence around
    // the value, quoted as the site's own words, told the writer of a
    // Turkish article to quote English.
    const facts = buildSiteFacts([], DOMAIN);
    facts.stated = [
      { kind: "founded", text: "2014", source: `${O}/hakkimizda`, from: "structured-data" },
      { kind: "team", text: "12 kişilik bir ekibiz.", source: `${O}/hakkimizda` },
    ];
    const section = buildSiteFactsSection(facts);
    expect(section).toContain(`- "12 kişilik bir ekibiz." (${O}/hakkimizda)`);
    expect(section).toContain(`- founding date: 2014 (${O}/hakkimizda)`);
    expect(section).toContain("state them in the article's language");
    expect(section).not.toContain('"2014"');
    expect(section).not.toContain("is quoted from the business's pages");
  });

  it("allows the business's pages alongside the article pool, and nothing else on the site", () => {
    const facts = buildSiteFacts(ROWS, DOMAIN);
    const p = buildSystemPrompt({ keyword: "k", siteFacts: facts, internalLinkTargets: [{ keyword: "maliyet", title: "Uygulama maliyeti" }] });
    expect(p).toContain("apart from the business's own pages listed above by their URL");
    expect(p).toContain("A link to a page on neither list is removed before publishing.");
  });
});

describe("resolveConversionPage — what counts as shown to exist", () => {
  it("does not lend an old page's check to a page a person typed since", async () => {
    const fetch = fakeFetch({ [`${O}/randevu`]: { status: 429 } });
    const out = await resolveConversionPage({
      stored: "/randevu",
      storedCheck: { proposed: "/bize-ulasin", verified: true, reason: "", checkedAt: "2026-09-22T00:00:00Z" },
      candidates: [],
      domain: DOMAIN,
      fetch,
    });
    expect(out.conversion).toBeNull();
  });

  it("honours the site read's check for the URL it checked", async () => {
    const fetch = fakeFetch({ [`${O}/bize-ulasin`]: { status: 429 } });
    const out = await resolveConversionPage({
      stored: `${O}/bize-ulasin`,
      storedCheck: { proposed: "/bize-ulasin", verified: true, reason: "", checkedAt: "2026-09-22T00:00:00Z" },
      candidates: [],
      domain: DOMAIN,
      fetch,
    });
    expect(out.conversion?.url).toBe(`${O}/bize-ulasin`);
  });
});

describe("resolveConversionPage — the note", () => {
  it("does not call a failed crawl candidate the saved page", async () => {
    const fetch = fakeFetch({ [`${O}/iletisim`]: { status: 404 }, [`${O}/teklif-al`]: { status: 200 } });
    const out = await resolveConversionPage({ stored: null, candidates: [`${O}/iletisim`, `${O}/teklif-al`], domain: DOMAIN, fetch });
    expect(out.conversion?.url).toBe(`${O}/teklif-al`);
    expect(out.note).not.toMatch(/saved conversion page/);
  });
});

// A real store, 2026-10-21: its own Cloudflare challenge refused every read,
// so the brief and the profile came from search results nobody confirmed. The
// draft asserted product claims from them, matched a product to an ingredient
// checklist, and named the product without linking the brief's page. The
// store below is invented.
describe("a site no page of which was read, with an unconfirmed profile", () => {
  const SHOP = "babyshop.example";
  const S = `https://${SHOP}`;
  const site = {
    name: "Baby Shop",
    description: "Every product is dermatologist tested and free of parabens. Loved by the BS fam.",
    audiences: ["new parents"],
    offerings: ["Gentle Balm"],
    confirmed: false,
  };

  it("offers the brief's product page when the site refuses the check, and says it was not checked", async () => {
    const fetch = fakeFetch({ [`${S}/products/gentle-balm`]: { status: 403, headers: { server: "cloudflare", "cf-mitigated": "challenge" } } });
    const { page, note } = await resolveBriefPage({ path: "/products/gentle-balm", offering: "Gentle Balm", domain: SHOP, siteRead: false, fetch });
    expect(page).toMatchObject({ url: `${S}/products/gentle-balm`, offering: "Gentle Balm" });
    expect(page?.check).toMatch(/^named in the approved brief; not checked, because the site refuses our reader/);
    expect(note).toMatch(/could not be checked/);
  });

  it("does not offer it when the site was read and only this page refused, or when it is gone", async () => {
    const refused = fakeFetch({ [`${S}/products/gentle-balm`]: { status: 429 } });
    expect((await resolveBriefPage({ path: "/products/gentle-balm", domain: SHOP, siteRead: true, fetch: refused })).page).toBeNull();
    const gone = fakeFetch({ [`${S}/products/gentle-balm`]: { status: 404 } });
    const out = await resolveBriefPage({ path: "/products/gentle-balm", domain: SHOP, siteRead: false, fetch: gone });
    expect(out.page).toBeNull();
    expect(out.note).toMatch(/answered HTTP 404/);
  });

  it("uses a page that answers, and never offers the homepage or another host", async () => {
    const fetch = fakeFetch({ [`${S}/products/gentle-balm`]: { status: 200 } });
    expect((await resolveBriefPage({ path: `${S}/products/gentle-balm`, domain: SHOP, siteRead: true, fetch })).page?.check).toBe("answered HTTP 200 when this draft was written");
    expect((await resolveBriefPage({ path: `${S}/`, domain: SHOP, siteRead: false, fetch })).page).toBeNull();
    expect((await resolveBriefPage({ path: "https://other.example/p", domain: SHOP, siteRead: false, fetch })).page).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("loads the brief's page into the facts, so a link to it survives the unknown-link check", async () => {
    const db = { from: () => ({ select: () => ({ eq() { return this; }, or() { return this; }, limit: async () => ({ data: [], error: null }) }) }) } as never;
    const fetch = fakeFetch({ [`${S}/products/gentle-balm`]: { status: 403 } });
    const { facts } = await loadSiteFacts(db, "ws-1", SHOP, { confirmedAt: null }, { fetch, brief: { conversionPath: "/products/gentle-balm", offering: "Gentle Balm" } });
    expect(facts.pagesRead).toBe(0);
    expect(facts.conversion).toBeNull();
    expect(facts.briefPage?.url).toBe(`${S}/products/gentle-balm`);
    expect(siteFactUrls(facts)).toContain(`${S}/products/gentle-balm`);
  });

  it("tells the writer the profile is unverified, forbids product claims and criteria matches, and asks for the product link", () => {
    const facts = buildSiteFacts([], SHOP);
    facts.briefPage = { url: `${S}/products/gentle-balm`, offering: "Gentle Balm", check: "named in the approved brief; not checked" };
    const p = buildSystemPrompt({ keyword: "baby eczema cream ingredients", site, siteFacts: facts });
    expect(p).toContain("ABOUT THE SITE THIS ARTICLE IS FOR (UNVERIFIED:");
    expect(p).toContain("- What it does (unverified): Every product is dermatologist tested");
    expect(p).toContain("- What people buy from it (unverified; use only as the names of what it sells): Gentle Balm");
    expect(p).toContain("not the offering or\n  reason in the approved brief");
    expect(p).toMatch(/Do not state, imply or attribute to the business any quality, safety, testing, certification,\n  ingredient/);
    expect(p).toMatch(/meets, matches, contains, passes/);
    expect(p).toContain("community nicknames");
    expect(p).not.toContain("This profile was read from the site by a model");
    expect(p).toContain(`The page the approved brief sends this article's reader to, for Gentle Balm: ${S}/products/gentle-balm`);
    expect(p).toContain(`time, to ${S}/products/gentle-balm exactly as written.`);
    expect(p).toContain("or to the brief's page below.");
  });

  it("keeps the old wording when the owner confirmed the profile, or the site's pages were read", () => {
    const confirmed = buildSystemPrompt({ keyword: "k", site: { ...site, confirmed: true }, siteFacts: buildSiteFacts([], SHOP) });
    expect(confirmed).not.toContain("UNVERIFIED");
    expect(confirmed).toContain("in the owner's confirmed words: Gentle Balm");
    const read = buildSystemPrompt({ keyword: "k", site, siteFacts: buildSiteFacts(ROWS, DOMAIN) });
    expect(read).not.toContain("UNVERIFIED");
    expect(read).toContain("assert only what its own pages below say");
  });
});

describe("the brief's page, by what it is", () => {
  // A first article promised a catalogue of its own subject on two links to
  // the page of everything the shop sells: the prompt had said that page was
  // "for" the plan's offering. The shop here is invented.
  const SHOP = "loja-verde.example";
  const S = `https://${SHOP}`;
  const profile = { name: "Loja Verde", conversionUrl: `${S}/catalogo` };
  const brief = { conversionPath: `${S}/catalogo`, offering: "Catálogo de chá verde com aconselhamento personalizado" };
  const product = (slug: string) => `<a href="/produto/${slug}">${slug.replace(/-/g, " ")}</a>`;
  /** With the shop's menu: a page for its green teas, one for its coffees and one for its mugs. */
  const listing = (title: string, slugs: string[]) => ({
    body: `<title>${title} | Loja Verde</title><nav><a href="/catalogo/cha-verde">Chá verde</a><a href="/catalogo/cafes">Cafés</a><a href="/catalogo/canecas">Canecas</a></nav><main><h1>Catálogo</h1>${slugs.map(product).join("")}</main>`,
  });
  const stored = (path: string, title: string): SitePageRow => ({ url: `${S}${path}`, title: `${title} | Loja Verde`, h1: "Catálogo", page_type: "page", status: 200, extract: null });
  const db = (rows: SitePageRow[]) => ({ from: () => ({ select: () => ({ eq() { return this; }, or() { return this; }, limit: async () => ({ data: rows, error: null }) }) }) }) as never;
  const DRINKS = ["cafe-moido", "cafe-em-grao", "cacau-puro", "caneca-azul"];
  const load = (routes: Parameters<typeof fakeFetch>[0], over: { rows?: SitePageRow[]; brief?: typeof brief; keyword?: string } = {}) =>
    loadSiteFacts(db(over.rows ?? [stored("/catalogo", "Catálogo de bebidas"), stored("/catalogo/cafe", "Café")]), "ws", SHOP, profile, {
      fetch: fakeFetch(routes), brief: over.brief ?? brief, keyword: over.keyword ?? "chá verde benefícios",
    });

  it("is general when it is known to be of everything: named, and without the offering", async () => {
    const { facts, generalPages } = await load({ [`${S}/catalogo`]: listing("Catálogo de bebidas", DRINKS) });
    // One request answers for both: the profile's page and the brief's are the same.
    expect(facts.conversion).toMatchObject({ url: `${S}/catalogo`, name: "Catálogo de bebidas" });
    expect(facts.briefPage).toMatchObject({ url: `${S}/catalogo`, name: "Catálogo de bebidas", offering: null, general: true });
    expect(generalPages?.[0]).toMatchObject({ url: `${S}/catalogo` });

    const p = buildSiteFactsSection(facts, { keyword: "chá verde benefícios" });
    expect(p).toContain(`Where a reader who is ready should go: "Catálogo de bebidas", ${S}/catalogo (`);
    expect(p).toContain(`The page the approved brief sends this article's reader to: "Catálogo de bebidas", ${S}/catalogo (`);
    expect(p).toContain("It is the page of everything the shop sells, not one of this article's subject.");
    expect(p).toContain(`- Link ${S}/catalogo only by its own name, "Catálogo de bebidas".`);
    expect(p).toContain("- The brief's offering is a planning note: never use its wording as the text of a link, and do not\n  present it as something a page of the site holds.");
    expect(p).not.toContain("aconselhamento personalizado");
    expect(p).not.toContain("link that name, the first");
  });

  it("keeps the offering, and the product's name on the link, for a page that is for it", async () => {
    const cha = { ...brief, conversionPath: `${S}/catalogo/cha` };
    const { facts } = await load({ [`${S}/catalogo`]: listing("Catálogo", []), [`${S}/catalogo/cha`]: listing("Chá", ["cha-verde-100g", "cha-preto"]) }, { brief: cha });
    expect(facts.briefPage).toMatchObject({ name: "Chá", offering: cha.offering });
    expect(facts.briefPage).not.toHaveProperty("general");
    expect(buildSiteFactsSection(facts)).toContain(`link that name, the first\n  time, to ${S}/catalogo/cha exactly as written.`);
  });

  it("reads far enough into the page to find its products", async () => {
    // A shop's listing often starts behind 100 KB of styles and scripts.
    const { body } = listing("Catálogo de bebidas", DRINKS);
    const { facts } = await load({ [`${S}/catalogo`]: { body: body.replace("<main>", `<style>${"a{}".repeat(35_000)}</style><main>`) } });
    expect(facts.briefPage).toMatchObject({ general: true });
  });

  it("leaves the plan's word for a page it saw only part of, or whose products go by names of their own", async () => {
    const { body } = listing("Catálogo de bebidas", DRINKS);
    const long = await load({ [`${S}/catalogo`]: { body: `${body}<script>${"x".repeat(2_000_000)}</script>` } });
    expect(long.facts.briefPage).toMatchObject({ offering: brief.offering });
    expect(long.generalPages).toEqual([]);
    // The same for a page of its own, opened for the plan and not for the profile.
    const other = { brief: { ...brief, conversionPath: `${S}/loja` } };
    const whole = await load({ [`${S}/catalogo`]: { status: 404 }, [`${S}/loja`]: { body } }, other);
    expect(whole.facts.briefPage).toMatchObject({ general: true });
    const part = await load({ [`${S}/catalogo`]: { status: 404 }, [`${S}/loja`]: { body: `${body}<script>${"x".repeat(2_000_000)}</script>` } }, other);
    expect(part.facts.briefPage).toMatchObject({ offering: brief.offering });
    expect(part.facts.briefPage).not.toHaveProperty("general");
    const named = listing("Catálogo", ["sencha", "gyokuro", "bancha"]);
    const own = await load({ [`${S}/catalogo`]: { body: named.body.replace("</h1>", "</h1><p>Todo o nosso chá verde vem de pequenos produtores.</p>") } });
    expect(own.facts.briefPage).not.toHaveProperty("general");
    expect(own.generalPages).toEqual([]);
  });

  it("says nothing of a page that is not one of the shop's listings, or that it cannot tell by", async () => {
    // A clinic: the link to its contact page says what the reader does there.
    const contact = await load({ [`${S}/catalogo`]: { status: 404 }, [`${S}/contact`]: { body: "<title>Contact | Loja Verde</title><h1>Contact</h1>" } }, { rows: [stored("/contact", "Contact")], brief: { conversionPath: `${S}/contact`, offering: "Physiotherapy sessions" }, keyword: "back pain exercises" });
    expect(contact.facts.briefPage).toEqual({ url: `${S}/contact`, offering: "Physiotherapy sessions", check: expect.any(String) });
    expect(contact.generalPages).toEqual([]);
    expect(buildSiteFactsSection(contact.facts)).not.toMatch(/its own name|"Contact"|not a page about/);
    // A shop whose product addresses do not say so: its catalogue is not called anything it may not be.
    const soy = await load({ [`${S}/catalogo`]: { body: `<title>Catálogo</title><main>${["soja", "cera", "pavio"].map((x) => `<a href="/catalogo/${x}">${x}</a>`).join("")}</main>` } });
    expect(soy.facts.briefPage).toMatchObject({ offering: brief.offering, name: "Catálogo" });
    expect(soy.facts.briefPage).not.toHaveProperty("general");
    expect(soy.generalPages).toEqual([]);
  });

  it("names nothing after a page's title when the page is the whole site", async () => {
    const one = await loadSiteFacts(db([]), "ws", SHOP, { name: "Loja Verde", conversionUrl: `${S}/` }, { fetch: fakeFetch({ [`${S}/`]: { body: "<title>Loja Verde | Lisboa</title><h2>Chás de todo o mundo</h2>" } }), brief: { conversionPath: `${S}/`, offering: "Chá verde" }, keyword: "chá verde" });
    expect(one.facts.conversion).toEqual({ url: `${S}/`, check: expect.any(String) });
    expect(one.facts.briefPage?.general).toBeUndefined();
  });

  it("says nothing about a page it could not read", async () => {
    const { facts } = await load({ [`${S}/catalogo`]: { status: 429 } }, { rows: [] });
    expect(facts.conversion).toBeNull();
    const refused = await loadSiteFacts(db([]), "ws", SHOP, null, { fetch: fakeFetch({ [`${S}/produto/x`]: { status: 403 } }), brief: { conversionPath: "/produto/x", offering: "Chá" }, keyword: "chá verde" });
    expect(refused.facts.briefPage).toMatchObject({ offering: "Chá" });
    expect(refused.facts.briefPage).not.toHaveProperty("general");
  });

  it("tells every writer that a link says what it opens, and never to avoid the very words it asks for", () => {
    const facts = buildSiteFacts(ROWS, DOMAIN);
    facts.briefPage = { url: `https://${DOMAIN}/massage`, name: "Massage", offering: "sports massage", check: "answered" };
    const p = buildSiteFactsSection(facts, { keyword: "sports massage" });
    expect(p).toContain("- The words of a link say what the reader finds on the page it opens.");
    expect(p).toContain(`to, for sports massage: "Massage"`);
    expect(p).toContain("link that name, the first\n  time,");
    expect(p).not.toMatch(/planning note|never use its wording|something a page of the site holds/);
  });
});
