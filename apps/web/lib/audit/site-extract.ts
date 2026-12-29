// ---------------------------------------------------------------------------
// What a business says about itself, kept from pages we already fetched
// ---------------------------------------------------------------------------
//
// A real signup, 2026-09-22 (Turkish web/mobile agency): onboarding read his
// services page, his portfolio with named public projects, his about page and
// his contact page, stored their titles and threw the rest away. The writer
// then got three profile fields and wrote an article that marketed the
// category - "how to choose an agency" - instead of him. Everything it needed
// to market his own offer had been downloaded and discarded a minute earlier.
//
// This keeps the minimal part of each such page while the HTML is in hand: no
// second request, no model, no paid API. Two crawls call it - the sitemap
// crawl (lib/seo/site-crawl.ts) and the homepage-first link crawl
// (lib/audit/crawler.ts), because a hand-built site with no sitemap is only
// ever reached the second way - and the result is stored on the page's
// `site_pages` row (migration 095). lib/content/site-facts.ts turns the rows
// into what the writer is told.
//
// Which page is which is decided by the page itself, in this order: its
// structured data (AboutPage, ContactPage, Service...), then the words in its
// URL - its own name before the section it sits in - then its own heading. The words are a table in the languages listed in
// ROLE_LANGUAGES. A page in any other language is not guessed at: it gets no
// role, and the writer is told plainly that no such page was recognised.
//
// Pure functions over one HTML string. Nothing here fetches.

import { decode, decodeEntities, headingText, stripTags } from "./html-utils";
import { extractMainContent } from "./markdown";

/** What a page is for the business. Articles and everything else have none. */
export type PageRole = "offering" | "work" | "about" | "contact" | "pricing";

export interface SiteLink {
  /** The link's visible text, as the site writes it. */
  text: string;
  /** Absolute URL. */
  url: string;
}

export interface StatedFact {
  kind: "founded" | "team" | "location";
  /**
   * The sentence exactly as the page states it, or - with `from` set - the
   * structured-data value alone ("2014", "Leeds, GB"), never a sentence we
   * wrote around it.
   */
  text: string;
  /**
   * Set when the fact is a value from the page's JSON-LD, which has no words
   * of the site's to quote. The prompt gives these as values and asks for
   * them in the article's language; wrapping them in an English sentence
   * handed a Turkish article English text labelled as the site's own words.
   */
  from?: "structured-data";
}

/** A person a page names, with the role it gives them. */
export interface StatedPerson {
  /** The name as the page writes it, credentials after it included ("Jane Doe, PT"). */
  name: string;
  /** The role or credential as the page states it, or null when it states none. */
  role: string | null;
  /** Set when read from the page's JSON-LD (a `Person`), not its text. */
  from?: "structured-data";
}

export interface SitePageExtract {
  /** Shape version, so a reader can tell an extract written by older code. */
  v: 1;
  /** "home" is the site root; the rest are PageRole. */
  role: PageRole | "home";
  /** Which signal decided the role, so a wrong one can be traced. */
  roleFrom: "root" | "schema" | "path" | "heading";
  /**
   * A page about ONE service, product or project (`/services/web-design`,
   * `/portfolio/some-app`), as opposed to the index that lists them.
   */
  detail: boolean;
  /** What the page calls itself: its H1, else the first part of its title. */
  name: string | null;
  /** H2/H3 inside the main content, in order. An index page's (or the homepage's) list of services or plans. */
  headings: string[];
  /** Links inside the main content that carry words. A portfolio's projects, a services index's services. */
  links: SiteLink[];
  /** The opening of the page's main text. Only on an about page; everywhere else it is not needed. */
  text: string;
  /** Founding year, team size and location, only where the page states them. */
  stated: StatedFact[];
  /**
   * The people an about or team page names with a professional role, and
   * any `Person` in the page's structured data. The only source the writer's
   * reviewer line may name (lib/content/trust.ts): a health article that
   * names a reviewer nobody found on the site is a fabricated credential.
   * Absent on extracts written before 2026-09-28; the next crawl adds it.
   */
  people?: StatedPerson[];
}

/** The languages whose page names the role table knows. Said out loud wherever it matters. */
export const ROLE_LANGUAGES = ["English", "Turkish", "Italian", "Spanish", "French", "German", "Portuguese", "Dutch"] as const;

/**
 * Path segments that name a blog: Shopify's /blogs/<handle>/, /magazine/,
 * /journal/, /learn/ and the common Italian, Spanish, French and German
 * names among them. Shared with lib/seo/site-crawl.ts, which
 * uses it to tell a post from a page; here it keeps a post whose slug happens
 * to contain "contact" from being taken for the contact page.
 */
export const POST_SEGMENTS = /\/(blogs?|posts?|articles?|news|insights|stories|guides?|guida|magazine|magazin|journal|learn|articoli|notizie|noticias|actualites|ratgeber)\//i;

/**
 * Schema types that say "this page is a piece of writing". Shared with
 * lib/seo/site-crawl.ts, which classifies pages by it; here it keeps a post
 * headed "Contact" from being taken for the contact page.
 */
export const ARTICLE_SCHEMA = /^(Article|BlogPosting|NewsArticle|TechArticle|Report|ScholarlyArticle)$/i;

/** The Open Graph tag a post carries and a business page does not. */
const PUBLISHED_TIME = /<meta\b[^>]*["']article:published_time["'][^>]*>/i;

/**
 * Lower-case, accents folded, Turkish dotless i and German sharp s spelled
 * out. "İletişim", "iletisim" and "ILETISIM" are one word here, which is how
 * a hand-built Turkish site and a WordPress slug of the same page compare.
 */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .replace(/ß/g, "ss")
    .trim();
}

/**
 * The words a page's URL or heading uses for each role, folded. One entry per
 * spelling a site actually uses; a slug and a heading are both matched whole,
 * never as a substring, so "/blog/how-to-contact-support" is not a contact page.
 */
const ROLE_WORDS: Record<PageRole, readonly string[]> = {
  offering: [
    // en
    "services", "our-services", "service", "what-we-do", "solutions", "our-solutions", "capabilities",
    "expertise", "products", "our-products", "product", "features",
    // tr
    "hizmetler", "hizmetlerimiz", "hizmet", "cozumler", "cozumlerimiz", "urunler", "urunlerimiz", "ozellikler",
    // it
    "servizi", "i-nostri-servizi", "cosa-facciamo", "soluzioni", "prodotti", "funzionalita",
    // es
    "servicios", "nuestros-servicios", "soluciones", "productos", "funcionalidades", "caracteristicas",
    // fr
    "nos-services", "prestations", "produits", "fonctionnalites",
    // de
    "leistungen", "dienstleistungen", "unsere-leistungen", "losungen", "loesungen", "produkte", "funktionen",
    // pt
    "servicos", "nossos-servicos", "solucoes", "produtos",
    // nl
    "diensten", "onze-diensten", "oplossingen", "producten", "functies",
  ],
  work: [
    // en
    "portfolio", "work", "our-work", "projects", "our-projects", "case-studies", "case-study", "clients",
    "our-clients", "customers", "showcase", "references", "success-stories",
    // tr
    "referanslar", "referanslarimiz", "projeler", "projelerimiz", "portfolyo", "calismalarimiz", "islerimiz",
    "musterilerimiz", "musteriler",
    // it
    "progetti", "i-nostri-progetti", "lavori", "i-nostri-lavori", "clienti", "casi-studio", "referenze",
    // es
    "proyectos", "trabajos", "clientes", "casos-de-exito", "portafolio",
    // fr
    "realisations", "nos-realisations", "projets", "etudes-de-cas", "nos-clients",
    // de
    "referenzen", "projekte", "kunden", "fallstudien",
    // pt
    "projetos", "trabalhos", "casos-de-sucesso",
    // nl
    "projecten", "referenties", "klanten", "cases",
  ],
  about: [
    // en
    "about", "about-us", "company", "who-we-are", "our-story", "team", "our-team",
    // tr
    "hakkimizda", "hakkinda", "kurumsal", "biz-kimiz", "ekibimiz", "ekip",
    // it
    "chi-siamo", "azienda", "chi-sono",
    // es
    "sobre-nosotros", "quienes-somos", "nosotros", "empresa",
    // fr
    "a-propos", "qui-sommes-nous", "entreprise", "equipe",
    // de
    "ueber-uns", "uber-uns", "unternehmen",
    // pt
    "sobre", "sobre-nos", "quem-somos",
    // nl
    "over-ons",
  ],
  contact: [
    // en
    "contact", "contact-us", "contacts", "get-in-touch", "get-a-quote", "quote", "request-a-quote",
    "book-a-call", "book-a-demo", "demo",
    // tr
    "iletisim", "bize-ulasin", "teklif-al", "teklif-iste",
    // it
    "contatti", "contattaci", "preventivo", "richiedi-preventivo",
    // es
    "contacto", "contactenos", "contactanos", "presupuesto",
    // fr
    "contactez-nous", "devis",
    // de
    "kontakt", "angebot", "anfrage",
    // pt
    "contato", "fale-conosco", "orcamento",
    // nl
    "offerte",
  ],
  pricing: [
    // en
    "pricing", "prices", "plans", "rates",
    // tr
    "fiyatlar", "fiyatlandirma", "paketler", "fiyat-listesi",
    // it
    "prezzi", "listino", "tariffe", "piani",
    // es
    "precios", "planes", "tarifas",
    // fr
    "tarifs", "prix", "offres",
    // de
    "preise", "preisliste", "tarife",
    // pt
    "precos", "planos",
    // nl
    "prijzen", "tarieven",
  ],
};

const SLUG_ROLE = new Map<string, PageRole>();
const LABEL_ROLE = new Map<string, PageRole>();
for (const [role, words] of Object.entries(ROLE_WORDS) as [PageRole, readonly string[]][]) {
  for (const w of words) {
    SLUG_ROLE.set(w, role);
    LABEL_ROLE.set(w.replace(/-/g, " "), role);
  }
}
// The heading forms a site writes that its slug does not spell.
for (const [label, role] of [
  ["about us", "about"], ["contact us", "contact"], ["get in touch", "contact"], ["our work", "work"],
  ["bize ulasin", "contact"], ["neler yapiyoruz", "offering"], ["kimiz", "about"],
] as const) LABEL_ROLE.set(label, role);

/** Schema types that say what a page is, whatever language it is in. */
const SCHEMA_ROLE: Record<string, { role: PageRole; detail: boolean }> = {
  aboutpage: { role: "about", detail: false },
  contactpage: { role: "contact", detail: false },
  service: { role: "offering", detail: true },
  product: { role: "offering", detail: true },
};

/** Two-letter locale segments (`/tr`, `/en-gb`), skipped when reading a path. */
const LOCALE_SEGMENT = /^[a-z]{2}(-[a-z]{2})?$/i;

/** Anchor texts that name no thing: "read more" is a link to a project, not the project's name. */
const GENERIC_ANCHORS = new Set([
  "read more", "learn more", "more", "details", "detail", "view", "view project", "view more", "see more",
  "see project", "discover", "discover more", "click here", "here", "next", "previous", "back",
  "devami", "devamini oku", "detaylar", "detay", "incele", "daha fazla", "tumunu gor", "projeyi incele",
  "scopri", "scopri di piu", "leggi", "leggi di piu", "dettagli", "ver mas", "leer mas", "saber mas",
  "en savoir plus", "voir", "voir plus", "lire la suite", "mehr", "mehr erfahren", "weiterlesen",
  "saiba mais", "ver mais", "leia mais", "lees meer", "meer", "bekijk",
]);

const MAX_HEADINGS = 12;
const MAX_LINKS = 24;
const MAX_TEXT = 600;
const MAX_STATED = 4;
const MAX_SENTENCE = 220;

function segmentsOf(url: string): string[] {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url;
  }
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return fold(decodeURIComponent(s));
      } catch {
        return fold(s);
      }
    })
    .map((s) => s.replace(/\.(html?|php|aspx?)$/, ""))
    .filter((s) => !LOCALE_SEGMENT.test(s));
}

/** A heading or title, reduced to the form the label table holds. */
function labelOf(text: string): string {
  return fold(text).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function firstTitlePart(title: string | null): string | null {
  if (!title) return null;
  const part = title.split(/\s[|–—·-]\s|\s::?\s/)[0]?.trim();
  return part || null;
}

/**
 * The JSON-LD objects a page declares about itself: each block's top-level
 * object, array items and `@graph` members, and every object nested under
 * them when `deep` is set.
 *
 * Shallow for the page's role: an Organization block that lists what it
 * offers nests a `Service` under `makesOffer`, and that block is on every
 * page of the site, so a nested type says nothing about THIS page. Deep for
 * stated facts, because an address sits inside the organisation it belongs to.
 */
function jsonLdNodes(html: string, deep: boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, depth));
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    out.push(record);
    if (Array.isArray(record["@graph"])) (record["@graph"] as unknown[]).forEach((n) => walk(n, depth));
    if (!deep) return;
    for (const [k, v] of Object.entries(record)) if (k !== "@graph" && v && typeof v === "object") walk(v, depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1].trim()), 0);
    } catch {
      // Malformed JSON-LD states nothing.
    }
  }
  return out;
}

function typesOf(node: Record<string, unknown>): string[] {
  const t = node["@type"];
  return (Array.isArray(t) ? t : t ? [t] : []).map((x) => String(x).toLowerCase());
}

/**
 * The page's role and how it was decided. Null for a page that is none of
 * them, which is most pages, and for any piece of writing.
 */
export function roleOf(
  url: string,
  opts: {
    h1?: string | null;
    title?: string | null;
    /** The page's own JSON-LD types, top level only (see `jsonLdNodes`). */
    schemaTypes?: string[];
    /** The page carries `article:published_time`: it says it is a post. */
    published?: boolean;
  } = {},
): { role: PageRole | "home"; roleFrom: SitePageExtract["roleFrom"]; detail: boolean } | null {
  let pathname = "/";
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url;
  }
  // A post is writing, whatever its slug says.
  if (POST_SEGMENTS.test(`${pathname.replace(/\/?$/, "/")}`)) return null;

  const segments = segmentsOf(url);
  if (segments.length === 0) return { role: "home", roleFrom: "root", detail: false };

  for (const t of (opts.schemaTypes ?? []).map((x) => x.toLowerCase())) {
    const hit = SCHEMA_ROLE[t];
    if (hit) return { role: hit.role, roleFrom: "schema", detail: hit.detail };
  }

  // The page's own name first: the last meaningful segment, when it says
  // what the page is. `/company/contact`, `/kurumsal/iletisim` (a Turkish
  // site's "Corporate" menu) and `/products/pricing` are the contact and
  // pricing pages, not pages inside the about or products section - taking
  // the first segment made them "about" and "offering" detail pages, and a
  // contact page the crawl had fetched was never offered as one.
  const leaf = SLUG_ROLE.get(segments[segments.length - 1]);
  if (leaf) return { role: leaf, roleFrom: "path", detail: false };

  // A page that says it is a post - its own schema type is an article, or it
  // carries a publication time - is writing, and a post headed "Contact" is
  // not the contact page. Only its heading is set aside: a URL that names the
  // page still does, because some SEO plugins stamp a publication time on
  // every page, the contact page included.
  const writing = opts.published || (opts.schemaTypes ?? []).some((t) => ARTICLE_SCHEMA.test(t));
  const heading = writing ? null : headingRole(opts);
  // Otherwise the section names it, from the first two meaningful segments:
  // `/tr/hizmetler/web` is one of the services. The leaf named nothing, so
  // this is always a page inside the section - unless its own heading says
  // it is the contact, pricing or about page (`/kurumsal/bize-yazin` headed
  // "İletişim"), which outranks the section it sits in.
  for (let i = 0; i < Math.min(2, segments.length); i++) {
    const role = SLUG_ROLE.get(segments[i]);
    if (!role) continue;
    if (heading && heading !== role && PAGE_LEVEL_ROLES.has(heading)) return { role: heading, roleFrom: "heading", detail: false };
    return { role, roleFrom: "path", detail: true };
  }

  return heading ? { role: heading, roleFrom: "heading", detail: false } : null;
}

/** Roles a single page holds, as opposed to a section of many (services, work). */
const PAGE_LEVEL_ROLES: ReadonlySet<PageRole> = new Set(["contact", "pricing", "about"]);

/** The role the page's H1, else the first part of its title, names; null when neither names one. */
function headingRole(opts: { h1?: string | null; title?: string | null }): PageRole | null {
  for (const candidate of [opts.h1, firstTitlePart(opts.title ?? null)]) {
    if (!candidate) continue;
    const role = LABEL_ROLE.get(labelOf(candidate));
    if (role) return role;
  }
  return null;
}

/**
 * The page's main text as lines, one per block element, so a contact page's
 * "Adres: ..." and "Telefon: ..." - which carry no full stop between them -
 * stay two statements instead of one run-on.
 */
function textLines(mainHtml: string): string[] {
  return decodeEntities(
    mainHtml
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|li|h[1-6]|div|section|address|td|th|dd|dt|blockquote|figcaption)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * Statements to test: a short line whole, a long one by sentence. Whole
 * where it fits because a full stop is not always a sentence end - "Moda
 * Cad. No:1" is one address, and splitting it keeps half of it.
 */
function sentencesOf(lines: string[]): string[] {
  return lines
    .flatMap((l) => (l.length <= MAX_SENTENCE ? [l] : l.split(/(?<=[.!?])\s+/)))
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

const YEAR = /\b(1[89]\d\d|20\d\d)\b/;
/** Words that make a year a founding year, folded, in the ROLE_LANGUAGES. */
const FOUNDED =
  /\b(founded|established|since|kuruldu|kurulan|kurulus|kurulusumuzdan|beri|fondat[aoie]|fondazione|dal|seit|gegrundet|depuis|fondee?|creee?|desde|fundad[ao]|opgericht|sinds)\b|\best\.\s*(1[89]|20)\d\d/;
/** A count followed, within two words, by people, folded. */
const TEAM =
  /\b\d{1,5}\+?\s+(?:[\p{L}-]+\s+){0,2}?(employees|people|staff|team members|specialists|experts|engineers|developers|designers|professionals|kisi|kisilik|calisan|calisanimiz|uzman|uzmanimiz|personel|persone|dipendenti|professionisti|collaboratori|mitarbeiter|mitarbeitende|experten|employes|personnes|collaborateurs|empleados|personas|profesionales|expertos|funcionarios|pessoas|profissionais|medewerkers|mensen)\b/u;
/** Phrases that put a business somewhere, folded. */
const LOCATION =
  /\b(based in|headquartered in|located in|offices? in|merkezli|merkezimiz|ofisimiz|adres|adresimiz|address|con sede|sede a|sede in|indirizzo|mit sitz in|anschrift|basee a|situee? a|adresse|con sede en|ubicad[ao] en|direccion|sediad[ao] em|endereco|gevestigd in)\b/;

/** Founding, team and location sentences, only as the page states them. */
export function statedFacts(mainHtml: string, html: string, now = new Date()): StatedFact[] {
  const out: StatedFact[] = [];
  const seen = new Set<string>();
  const add = (kind: StatedFact["kind"], text: string, from?: StatedFact["from"]) => {
    const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_SENTENCE);
    const key = `${kind}:${fold(clean)}`;
    if (!clean || seen.has(key) || out.length >= MAX_STATED) return;
    seen.add(key);
    out.push(from ? { kind, text: clean, from } : { kind, text: clean });
  };

  // Structured data first: it is the site stating the fact on purpose.
  for (const node of jsonLdNodes(html, true)) {
    const founding = node.foundingDate;
    if (typeof founding === "string" && YEAR.test(founding)) add("founded", founding, "structured-data");
    const employees = node.numberOfEmployees;
    const count =
      typeof employees === "number" || typeof employees === "string"
        ? String(employees)
        : employees && typeof employees === "object"
          ? String((employees as Record<string, unknown>).value ?? (employees as Record<string, unknown>).minValue ?? "")
          : "";
    if (count && /\d/.test(count)) add("team", count, "structured-data");
    const address = node.address;
    if (address && typeof address === "object" && typesOf(address as Record<string, unknown>).includes("postaladdress")) {
      const a = address as Record<string, unknown>;
      const country = typeof a.addressCountry === "object" && a.addressCountry ? (a.addressCountry as Record<string, unknown>).name : a.addressCountry;
      const parts = [a.addressLocality, a.addressRegion, country].filter((p): p is string => typeof p === "string" && p.trim() !== "");
      if (parts.length) add("location", parts.join(", "), "structured-data");
    }
  }

  // An <address> element is the page saying where the business is.
  const addressEl = html.match(/<address\b[^>]*>([\s\S]*?)<\/address>/i)?.[1];
  if (addressEl) add("location", stripTags(addressEl));

  const year = now.getUTCFullYear();
  for (const sentence of sentencesOf(textLines(mainHtml))) {
    const f = fold(sentence);
    const y = f.match(YEAR);
    if (y && Number(y[1]) <= year && FOUNDED.test(f)) add("founded", sentence);
    else if (TEAM.test(f)) add("team", sentence);
    else if (LOCATION.test(f)) add("location", sentence);
  }
  return out;
}

const MAX_PEOPLE = 8;

/**
 * Words that make a line a professional role or a credential, folded, in the
 * ROLE_LANGUAGES. A line next to a name counts as that person's role only
 * when it carries one: "Meet the team" under a heading is not a job title.
 */
const PROFESSION = new RegExp(
  String.raw`(?<![\p{L}])(?:` +
    [
      // en
      "physiotherapist", "physical therapist", "physio", "therapist", "kinesiologist", "chiropractor", "osteopath", "rmt",
      "doctor", "dr", "md", "physician", "surgeon", "nurse", "dentist", "hygienist", "pharmacist", "psychologist",
      "psychotherapist", "counsell?or", "dietitian", "nutritionist", "optometrist", "midwife", "lawyer", "attorney",
      "solicitor", "barrister", "paralegal", "notary", "accountant", "cpa", "cfa", "cfp", "bookkeeper",
      "financial (?:advisor|adviser|planner)", "broker", "electrician", "engineer", "inspector", "founder", "co-founder",
      "owner", "director", "partner", "principal", "ceo", "registered", "licensed", "certified", "pt", "dpt", "msc", "bsc", "phd",
      // tr
      "fizyoterapist", "fizik tedavi uzmani", "doktor", "uzman", "hekim", "dis hekimi", "hemsire", "psikolog", "diyetisyen",
      "avukat", "muhasebeci", "mali musavir", "smmm", "kurucu", "kurucu ortak", "sahibi", "mudur", "direktor", "muhendis",
      // it
      "fisioterapista", "medico", "dott", "dottore", "dottoressa", "chirurgo", "infermiere", "infermiera", "dentista",
      "psicologo", "psicologa", "nutrizionista", "avvocato", "avvocata", "commercialista", "notaio", "fondatore",
      "fondatrice", "titolare", "direttore", "direttrice", "ingegnere", "osteopata",
      // es / pt
      "fisioterapeuta", "doctora", "cirujano", "enfermero", "enfermera", "odontologo", "nutricionista", "abogado",
      "abogada", "contador", "contadora", "asesor", "fundador", "fundadora", "director", "directora", "ingeniero",
      "advogado", "advogada",
      // fr
      "kinesitherapeute", "kine", "physiotherapeute", "medecin", "docteur", "chirurgien", "infirmier", "infirmiere",
      "dentiste", "psychologue", "dieteticien", "dieteticienne", "osteopathe", "avocat", "avocate", "notaire",
      "expert-comptable", "comptable", "fondateur", "fondatrice", "directeur", "directrice", "gerant", "gerante", "ingenieur",
      // de
      "physiotherapeut", "physiotherapeutin", "arzt", "arztin", "facharzt", "facharztin", "chirurgin", "zahnarzt",
      "zahnarztin", "psychologe", "psychologin", "heilpraktiker", "rechtsanwalt", "rechtsanwaltin", "anwalt", "anwaltin",
      "notar", "steuerberater", "steuerberaterin", "grunder", "grunderin", "inhaber", "inhaberin", "geschaftsfuhrer",
      "geschaftsfuhrerin", "leiter", "leiterin",
      // nl
      "fysiotherapeut", "arts", "advocaat", "oprichter", "eigenaar",
    ].join("|") +
    String.raw`)(?![\p{L}])`,
  "u",
);

/** Words a heading of two to four capitalised words carries when it is not somebody's name. */
const NOT_A_NAME = /(?<![\p{L}])(?:our|the|meet|team|services?|clinic|about|contact|why|how|what|who|welcome|ekibimiz|ekip|hakkimizda|unser|unsere|nuestro|nuestra|equipo|equipe|squadra|staff|praxis|clinique|clinica|klinik|klinigi)(?![\p{L}])/u;
const NAME_TOKEN = /^(?:\p{Lu}[\p{L}'’.-]*|van|von|de|da|di|del|der|den|du|la|le|bin|al)$/u;

/** A line that reads as a person's name: two to four words, capitalised, no digits, no role words. */
function looksLikeName(text: string): boolean {
  const t = text.replace(/^(?:Dr|Prof|Dott|Doç|Av|Uzm)\.?\s+/u, "").trim();
  if (t.length < 4 || t.length > 50 || /\d/.test(t)) return false;
  const tokens = t.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 4 || !/^\p{Lu}/u.test(tokens[0]) || !/^\p{Lu}/u.test(tokens[tokens.length - 1])) return false;
  if (!tokens.every((w) => NAME_TOKEN.test(w))) return false;
  const f = fold(t);
  return !NOT_A_NAME.test(f) && !PROFESSION.test(f) && !LABEL_ROLE.has(labelOf(t));
}

/** A short line that states a role: under eight words, not a sentence, carrying a profession. */
function looksLikeRole(text: string): boolean {
  const t = text.trim();
  return t.length >= 2 && t.length <= 80 && t.split(/\s+/).length <= 8 && !/[.!?]$/.test(t) && PROFESSION.test(fold(t));
}

/**
 * The people a page names with their role: a `Person` in its structured data,
 * and on an about or team page, a name-shaped line followed by (or joined by
 * a comma to) a line that states a profession. Nothing is inferred, and a
 * name the page gives no role is not kept. The author of a review or a
 * comment is never kept: that is a customer.
 */
export function peopleOn(mainHtml: string, html: string, opts: { text: boolean }): StatedPerson[] {
  const out: StatedPerson[] = [];
  const seen = new Set<string>();
  const add = (name: string, role: string | null, from?: StatedPerson["from"]) => {
    const n = name.replace(/\s+/g, " ").trim();
    const key = fold(n);
    if (!n || seen.has(key) || out.length >= MAX_PEOPLE) return;
    seen.add(key);
    const r = role?.replace(/\s+/g, " ").trim() || null;
    out.push(from ? { name: n, role: r, from } : { name: n, role: r });
  };
  const nodes = jsonLdNodes(html, true);
  // A review's or a comment's author is a customer, not the team: their name
  // is on the page, but it is not ours to list or to put on an article.
  const reviewers = new Set<unknown>();
  for (const node of nodes) {
    if (!typesOf(node).some((t) => t === "review" || t === "comment" || t === "rating" || t === "aggregaterating")) continue;
    for (const a of Array.isArray(node.author) ? node.author : [node.author]) if (a && typeof a === "object") reviewers.add(a);
  }
  for (const node of nodes) {
    if (!typesOf(node).includes("person") || typeof node.name !== "string" || reviewers.has(node)) continue;
    const job = Array.isArray(node.jobTitle) ? node.jobTitle.filter((x) => typeof x === "string").join(", ") : node.jobTitle;
    const suffix = typeof node.honorificSuffix === "string" ? node.honorificSuffix : "";
    const role = [typeof job === "string" ? job : "", suffix].filter(Boolean).join(", ");
    // Only a person the page gives a role: a bare name is nobody a reviewer
    // line could name, and listing it only spreads a name further.
    if (role) add(node.name, role, "structured-data");
  }
  if (!opts.text) return out;
  const lines = textLines(mainHtml);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // "Jane Doe, Registered Physiotherapist" / "Jane Doe - Physiotherapist".
    const joined = line.match(/^(.{4,50}?)\s*(?:,|\s[-–|]\s)\s*(.{2,80})$/u);
    if (joined && looksLikeName(joined[1]) && looksLikeRole(joined[2])) {
      add(joined[1], joined[2]);
      continue;
    }
    if (looksLikeName(line) && i + 1 < lines.length && looksLikeRole(lines[i + 1])) {
      add(line, lines[i + 1]);
      i++;
    }
  }
  return out;
}

function headingsIn(mainHtml: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of mainHtml.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const text = stripTags(m[2]);
    if (text.length < 2 || text.length > 120 || seen.has(fold(text))) continue;
    // "Our services" over a list of services is the list's label, not an item in it.
    if (LABEL_ROLE.has(labelOf(text))) continue;
    seen.add(fold(text));
    out.push(text);
    if (out.length >= MAX_HEADINGS) break;
  }
  return out;
}

function linksIn(mainHtml: string, pageUrl: string, opts: { external: boolean }): SiteLink[] {
  const out: SiteLink[] = [];
  const seen = new Set<string>();
  let pageHost = "";
  try {
    pageHost = new URL(pageUrl).hostname.replace(/^www\./, "");
  } catch {
    return out;
  }
  for (const m of mainHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = decodeEntities(m[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find((v) => v !== undefined) ?? "").trim();
    if (!href || href.startsWith("#") || /^(mailto|tel|sms|javascript):/i.test(href)) continue;
    let abs: URL;
    try {
      abs = new URL(href, pageUrl);
    } catch {
      continue;
    }
    if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
    abs.hash = "";
    const sameSite = abs.hostname.replace(/^www\./, "") === pageHost;
    if (!sameSite && !opts.external) continue;
    // A link to the page itself, or to the root, names nothing.
    if (sameSite && (abs.pathname === "/" || abs.href.replace(/\/$/, "") === pageUrl.replace(/#.*$/, "").replace(/\/$/, ""))) continue;
    const text = decode(m[2].replace(/<[^>]*>/g, " "));
    if (text.length < 2 || text.length > 120 || GENERIC_ANCHORS.has(labelOf(text))) continue;
    const key = abs.href;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, url: abs.href });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

const H1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i;

/**
 * The part of one fetched page the writer can use, or null when the page is
 * not the home, services, portfolio, about, contact or pricing page.
 *
 * `h1` and `title` may be passed when the caller already parsed them; they
 * are read off the HTML otherwise.
 */
export function extractSitePage(
  html: string,
  url: string,
  opts: { h1?: string | null; title?: string | null; now?: Date } = {},
): SitePageExtract | null {
  if (!html) return null;
  const main = extractMainContent(html).html;
  const heading = main.match(H1)?.[1];
  const h1 = opts.h1 ?? (headingText(heading ?? html.match(H1)?.[1] ?? "") || null);
  const title = opts.title ?? (() => {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? stripTags(m[1]) || null : null;
  })();
  const schemaTypes = jsonLdNodes(html, false).flatMap(typesOf);
  const decided = roleOf(url, { h1, title, schemaTypes, published: PUBLISHED_TIME.test(html) });
  if (!decided) return null;

  const { role, roleFrom, detail } = decided;
  // The page's own heading is its name, already kept; the text starts after
  // all of it, what only a screen reader is told included.
  const bodyText = stripTags(main);
  const written = stripTags(heading ?? "");
  const mainText = bodyText.startsWith(written) ? bodyText.slice(written.length).trim() : bodyText;
  // The homepage counts as an index: on a one-page site its sections are the
  // services and the portfolio, and its headings are the only outline of them.
  const index = !detail && (role === "offering" || role === "work" || role === "pricing" || role === "home");
  const extract: SitePageExtract = {
    v: 1,
    role,
    roleFrom,
    detail,
    name: h1 || firstTitlePart(title),
    headings: index ? headingsIn(main) : [],
    links:
      role === "offering" && !detail
        ? linksIn(main, url, { external: false })
        : role === "work"
          // A portfolio names its projects by linking them, and the link is
          // often to the live app or the client's site, not to a page here.
          ? linksIn(main, url, { external: true }).slice(0, detail ? 6 : MAX_LINKS)
          : [],
    text: role === "about" ? mainText.slice(0, MAX_TEXT) : "",
    stated: role === "about" || role === "contact" || role === "home" ? statedFacts(main, html, opts.now) : [],
  };
  // The team is on the about page (or its /team variant, which is the same
  // role); the homepage may declare its practitioners in structured data.
  if (role === "about" || role === "home") {
    const people = peopleOn(main, html, { text: role === "about" });
    if (people.length) extract.people = people;
  }
  return extract;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function isRootUrl(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") === "";
  } catch {
    return false;
  }
}

/**
 * The extract for a page as it was fetched: read off the URL its redirects
 * ended on, because that is the page whose HTML is in hand, or null.
 *
 * Both crawls used to read it off the URL they asked for. A nav link to
 * `/iletisim` that redirects to the homepage was then stored as a 2xx
 * "contact" page carrying the homepage's content, listed to the writer as a
 * page that exists and allowed as an internal link. So, the rule the
 * write-time check already applies (lib/onboarding/observed-facts.ts):
 *
 *   - a URL other than the root that ends on the root is how a site answers
 *     for a page it does not have: no extract;
 *   - a redirect off the site is not this site's page: no extract;
 *   - anything else is judged as the page it ended on.
 *
 * `finalUrl` may be empty (a body handed in rather than fetched); the
 * requested URL is then the page.
 */
export function extractFetchedPage(
  html: string,
  requestedUrl: string,
  finalUrl: string | null | undefined,
  opts: { h1?: string | null; title?: string | null; now?: Date } = {},
): SitePageExtract | null {
  const final = finalUrl || requestedUrl;
  if (hostOf(final) === null || hostOf(final) !== hostOf(requestedUrl)) return null;
  if (isRootUrl(final) && !isRootUrl(requestedUrl)) return null;
  return extractSitePage(html, final, opts);
}
