// ---------------------------------------------------------------------------
// What one of the site's own pages is, by its own title, heading and address
// ---------------------------------------------------------------------------
//
// A link promises the page behind it, and only that page can say what it is.
// These read it off what the crawl or a check already holds: the page's
// `<title>`, its `<h1>` and its address. No model, no request.

import { decodeEntities } from "@/lib/audit/html-utils";
import { foldCase, foldMarks } from "@/lib/i18n/locale";
import { FUNCTION_WORDS, ITEM_SEGMENTS, LISTING_WORDS, NAME_BREAKS, PRODUCT_SEGMENTS, SHORT_WORDS } from "@/lib/i18n/shop-words";
import { normaliseDomain, normaliseSiteUrl } from "@/lib/seo/links";

export interface OwnPage {
  url: string;
  title?: string | null;
  h1?: string | null;
}

export const fold = (s: string) => foldMarks(foldCase(s));
export const tokens = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether a folded word can name something: three letters or more, no function word, no number. */
export const isNamingWord = (w: string) => w.length > 2 && !/^\d+$/.test(w) && !FUNCTION_WORDS.has(w);

/** The words of a text that can name something, folded. */
export function namingWords(text: string): string[] {
  return [...new Set(tokens(text).filter(isNamingWord))];
}

/** Endings a short word takes in the plural. */
const PLURAL = /^(?:s|es|e|n|en|er|x|i|a|lar|ler)$/;
const VOWEL = /^[aeiou]$/;
/** "Knives" as "knife", "loaves" as "loaf". */
const oneF = (w: string) => w.replace(/ives$/, "ife").replace(/(ea|oa|oo|ie|[lr])ves$/, "$1f");

/**
 * One word in two forms ("livro" / "livros", "natural" / "naturais"), one the
 * start of the other ("physio" / "physiotherapy"), or one the thing another
 * is a kind of, in a language that writes them together ("Tee" / "Grüntee").
 * Both folded.
 */
export function sameStem(a: string, b: string): boolean {
  if (a === b || oneF(a) === oneF(b)) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 5 && long.startsWith(short)) return true;
  if (short.length >= 3 && long.length - short.length >= 4 && long.endsWith(short)) return true;
  let same = 0;
  while (same < short.length && short[same] === long[same]) same++;
  const endings = [short.slice(same), long.slice(same)];
  if (short.length < 5) {
    if (same === short.length) return PLURAL.test(endings[1]);
    return same >= 3 && VOWEL.test(endings[0]) && VOWEL.test(endings[1]);
  }
  return same >= Math.max(4, short.length - 2) && endings[1].length <= 3;
}

/** The words of `want` that no word of `have` is a form of. */
export function missingWords(want: readonly string[], have: readonly string[]): string[] {
  return want.filter((w) => !have.some((h) => sameStem(w, h)));
}

/** Whether every word of `want` is in `have`. False for nothing wanted: that shows nothing. */
export function coversWords(have: readonly string[], want: readonly string[]): boolean {
  return want.length > 0 && missingWords(want, have).length === 0;
}

/** `namingWords` without the words a shop uses for its listings. */
export function productTerms(text: string): string[] {
  return namingWords(text).filter((w) => !LISTING_WORDS.has(w));
}

/**
 * The words that name the product a topic is about: those of the brief's
 * offering that the search itself uses, from one named thing in it.
 *
 * The offering is a phrase ("a tea catalogue with personal advice"), and only
 * part of it is the product. The part the reader also typed is; and it is
 * read from one item of the phrase, so that "teas and infusions for sleep"
 * against "tea for sleep" is the tea. Empty when the two share nothing: then
 * the topic is not about a product by name, and nothing is claimed.
 */
export function productWords(query: string, offering: string | null | undefined): string[] {
  const asked = productTerms(query);
  if (!asked.length || !offering?.trim()) return [];
  const items: string[][] = [[]];
  for (const part of fold(offering).split(/[,;:()/|·•&+]|\s[-–—]\s/)) {
    items.push([]);
    for (const w of tokens(part)) {
      if (NAME_BREAKS.has(w)) items.push([]);
      else items[items.length - 1].push(w);
    }
  }
  let best: string[] = [];
  for (const item of items) {
    const shared = productTerms(item.join(" ")).filter((w) => asked.some((a) => sameStem(a, w)));
    if (shared.length > best.length) best = shared;
  }
  return best;
}

/** `/pt`, `/en-gb`: a language, at the start of an address. Further in it is a name: `/category/tv`. */
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-z]{2})?$/;
/** `index.php`, which some sites put in every address, and the ending of a page's own file. */
const INDEX_FILE = /^(?:index|default)(?:\.\w+)?$/i;
const FILE_ENDING = /\.(?:html?|php|aspx?)$/i;
/** Asks for one group of the shop, which may be a number or two letters: `?cat=12`, `?category_id=7`, `?c=tv`. */
const GROUP_KEY = /^(?:c|(?:product_?)?cat(?:egor(?:y|ie|ia))?|kategorie|kategori|collection)(?:_?id)?$/i;

function addressOf(url: string): { segments: string[]; query: string[] } {
  try {
    const u = new URL(url, "https://invalid.local");
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    return {
      segments: u.pathname.split("/").filter((s) => s && !INDEX_FILE.test(s)).map((s) => decode(s).replace(FILE_ENDING, "")),
      // `?category=teas` is a page of its own; a campaign tag, a sort order or a language is not.
      query: [...u.searchParams].filter(([k]) => !/^(?:utm_|gclid|fbclid|ref$|sort|order|currency|lang|locale)/i.test(k)).flatMap(([k, v]) => {
        const named = productTerms(v);
        return named.length || !GROUP_KEY.test(k) ? named : tokens(v).filter((w) => !LISTING_WORDS.has(w));
      }),
    };
  } catch {
    return { segments: [], query: [] };
  }
}

export type ShopPageKind =
  /** Everything the shop sells: `/catalogo`, `/shop`, `/collections/all`. */
  | "catalogue"
  /** One group of it: `/catalogo/chas`, `/product-category/teas`. */
  | "category"
  /** One product. */
  | "product";

/** What kind of shop page an address is, or null when it does not say it is one. */
export function shopPageKind(url: string): ShopPageKind | null {
  const { segments, query } = addressOf(url);
  let listing: string | null = null;
  let kind: ShopPageKind | null = null;
  let named = false;
  for (const segment of segments) {
    if ((!listing && !named && LOCALE_SEGMENT.test(segment.toLowerCase())) || /^\d+$/.test(segment)) continue;
    const words = tokens(segment);
    const said = words.filter((w) => !SHORT_WORDS.has(w) && !FUNCTION_WORDS.has(w));
    if (PRODUCT_SEGMENTS.has(words.join("-")) || (said.length && said.every((w) => LISTING_WORDS.has(w) || PRODUCT_SEGMENTS.has(w)))) {
      listing = words.join("-");
      continue;
    }
    if (listing && ITEM_SEGMENTS.has(words.join("-"))) {
      listing = "product";
      continue;
    }
    named = true;
    if (listing) kind = PRODUCT_SEGMENTS.has(listing) ? "product" : "category";
  }
  if (!listing) return null;
  return kind ?? (named || query.length ? "category" : "catalogue");
}

/** A shop page's address without what makes it no other page: `/product/x?ref=grid` is `/product/x`; `/shop?category=teas` is one of its own. */
export function shopPageAddress(url: string): string {
  const path = url.replace(/[?#].*$/, "");
  return shopPageKind(path) === "catalogue" && shopPageKind(url) === "category" ? url.replace(/#.*$/, "") : path;
}

/**
 * A listing's further pages (`/shop/page/2`, `/teas?page=2`), and the listing
 * filtered, searched or shown another way (`/shop?filter_color=green`,
 * `/shop?view=grid`): no pages of their own.
 */
const FURTHER_PAGE = /\/(?:page|pagina|seite|sayfa)[/-]?\d+\/?(?:[?#]|$)|[?&](?:page|paged|product-page|pagina|seite|sayfa|p)=\d/i;
export const isFurtherPage = (url: string) => FURTHER_PAGE.test(url);
export const isListingView = (url: string) => isFurtherPage(url) || /[?&](?:filter[._]|pa_|pr_|m(?:in|ax)_price|q=|s=|search|(?:view|display|layout|dir|limit|per_?page|stock_status|on_sale|rating_filter)=)/i.test(url);

/** One key for every way a link writes a shop page's address. */
export function shopPageKey(url: string, domain: string | null | undefined): string {
  const address = shopPageAddress(url);
  return `${normaliseSiteUrl(address, domain)}${address.includes("?") ? `?${addressOf(address).query.join("+")}` : ""}`;
}

/** What an address calls its page: its last part, and the group its query asks for. */
export function addressTexts(url: string): string[] {
  const { segments, query } = addressOf(url);
  return [segments.at(-1) ?? "", query.join(" ")];
}

/** The same, without the words for a listing: there are none in the query, and its group may be two letters. */
export function addressNames(url: string): string[][] {
  const { segments, query } = addressOf(url);
  return [productTerms(segments.at(-1) ?? ""), query].filter((name) => name.length);
}

/** Every word a page says it is by: its title, its heading and its address. */
export function identityWords(page: OwnPage): string[] {
  const { segments, query } = addressOf(page.url);
  return [...new Set([...namingWords(decodeEntities(page.title ?? "")), ...namingWords(decodeEntities(page.h1 ?? "")), ...namingWords(segments.join(" ")), ...query])];
}

/** How a title joins the page's name to the site's: "Teas | Shop", "Teas - Shop". */
const TITLE_JOINT = /\s*\|\s*|\s+[·•–—-]\s+|\s*:\s+/;
const MAX_NAME = 80;

const clean = (s: string | null | undefined) => decodeEntities(s ?? "").replace(/\s+/g, " ").trim();
const letters = (s: string) => tokens(s).join("");

/**
 * The page without the site's own name in its title or heading, which says
 * whose page it is and not what it is. A shop called "Green Shop" would
 * otherwise look, on every page, like one about something green.
 */
export function withoutSiteName<T extends OwnPage>(page: T, site: { business?: string | null; domain?: string | null }): T {
  const names = [tokens(site.business ?? ""), tokens((normaliseDomain(site.domain) ?? "").split(".")[0])].filter((n) => n.length);
  /** The name alone, or with one word after it: "Green Shop", "green-shop", "Green Shop Leeds". */
  const isSite = (part: string) => {
    const said = tokens(part);
    return names.some((n) => letters(part) === n.join("") || (n.every((w, i) => said[i] === w) && said.length <= n.length + 1));
  };
  const title = clean(page.title).split(TITLE_JOINT).filter((p) => p.trim() && !isSite(p)).join(" | ");
  const h1 = clean(page.h1);
  return { ...page, title: title || null, h1: h1 && !isSite(h1) ? h1 : null };
}

/**
 * The page's own name, or null when it gives none: its heading, unless other
 * pages of the site carry the same one, else the first part of its title.
 * Of a page without the site's name in it (`withoutSiteName`).
 */
export function ownPageName(page: OwnPage, opts: { domain?: string | null; others?: readonly OwnPage[] } = {}): string | null {
  const usable = (s: string) => s.length <= MAX_NAME && namingWords(s).length > 0;
  const h1 = clean(page.h1);
  const here = normaliseSiteUrl(page.url, opts.domain);
  const shared = (opts.others ?? []).some((o) => letters(clean(o.h1)) === letters(h1) && normaliseSiteUrl(o.url, opts.domain) !== here);
  if (h1 && !shared && usable(h1)) return h1;
  return clean(page.title).split(TITLE_JOINT).map((p) => p.trim()).find(usable) ?? (h1 && usable(h1) ? h1 : null);
}
