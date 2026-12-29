// ---------------------------------------------------------------------------
// Which products a page of a shop shows
// ---------------------------------------------------------------------------
//
// A listing's own words do not always say what is on it: a "Sports nutrition"
// page sells creatine without naming it, and an empty category names what it
// does not sell. The product pages it links to say both.
//
// Read off the page's HTML; nothing here fetches.

import { decode, decodeEntities, headingText, TAG } from "@/lib/audit/html-utils";
import { classifyHref, WHOLE_LINK } from "@/lib/seo/links";
import { addressNames, coversWords, identityWords, isListingView, missingWords, namingWords, productTerms, productWords, shopPageAddress, shopPageKey, shopPageKind, type OwnPage, type ShopPageKind } from "@/lib/content/own-page-names";

/** Enough of a shop's listing page to hold the products it shows. */
export const LISTING_BYTES = 2_000_000;
/** Products that show something of a page: one gift card does not make a shop general. */
const MIN_PRODUCTS = 3;
/** The products of a page, and the words for its shop's groups, that are held against each other: the first ones. */
const MAX_PRODUCTS = 200;
const MAX_GROUP_WORDS = 500;

export interface ListedProduct {
  /** The product page, absolute. */
  url: string;
  /** The words of its address, of every link to it and of the pictures in those. */
  words: string[];
}

/** An own page that was opened, with what it lists when it is a shop page. */
export interface ReadPage extends OwnPage {
  products?: ListedProduct[];
  /** The groups of products the shop has a page of their own for, each by the names the links to that page give it. */
  groups?: string[][][];
  /** The words of its text: not its title, its menus or its links, nor a filter that only names one of the groups. */
  text?: string[];
  /** Only the first part of it arrived: what is not in it may be on the page. */
  cut?: boolean;
}

/**
 * What a page repeats on every page of the site is not on this page: menus,
 * the footer, scripts. To the end, when the page was cut inside one. Not an
 * element of the theme's own, `<header-menu>`.
 */
const CHROME = /<(script|style|template|noscript|nav|header|footer)(?![\w-])[\s\S]*?(?:<\/\1\s*>|$)/gi;
const SCRIPTS = /<(script|style|template|noscript)(?![\w-])[\s\S]*?(?:<\/\1\s*>|$)/gi;
// The page is the site's, and as long as it likes: each of these reads it
// once, however many of its tags are never closed.
const TITLE = /<title\b[^<>]*>((?:(?!<title\b)[\s\S])*?)<\/title\s*>/gi;
const H1 = /<h1\b[^<>]*>((?:(?!<h1\b)[\s\S])*?)<\/h1\s*>/gi;
const MAIN = /<main(?![\w-])/i;
/** A tag, or the start of the page, and the text up to the next tag: "ages < 12" is all text. */
const TAG_AND_TEXT = /(^(?!<)|<[a-z/!?][^<>]*>)([^<]*(?:<(?![a-z/!?])[^<]*)*)/gi;
/** A tag inside a line of text; any other ends the line. */
const INLINE = /^<\/?(?:b|em|i|span|strong)\b/i;
/** What a picture shows: on many a product's card, the only place that says what it is. */
const ALT = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** A page of the shop that another page links to. */
export interface ShopLink extends ListedProduct {
  kind: ShopPageKind;
  /** What it is called, without the words for a listing: by its address, and by each link to it. */
  names: string[][];
}

/** The shop's own pages a page links to, one entry each: menus and footer aside, unless asked for. */
export function shopLinks(html: string, pageUrl: string, domain: string, opts: { menus?: boolean } = {}): ShopLink[] {
  const byPage = new Map<string, Omit<ShopLink, "words"> & { words: Set<string> }>();
  for (const m of html.replace(opts.menus ? SCRIPTS : CHROME, " ").matchAll(WHOLE_LINK)) {
    const href = decodeEntities(m[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean) ?? "").trim();
    if (!href || classifyHref(href, domain) !== "internal") continue;
    let url: string;
    try {
      url = new URL(href, pageUrl).href;
    } catch {
      continue;
    }
    const kind = shopPageKind(url);
    if (!kind) continue;
    const key = shopPageKey(url, domain);
    const entry = byPage.get(key) ?? { url: shopPageAddress(url), kind, words: new Set(identityWords({ url })), names: addressNames(url) };
    const text = decodeEntities(m[2].replace(TAG, " "));
    const pictured = [...m[2].matchAll(ALT)].map((alt) => decodeEntities(alt[1] ?? alt[2])).join(" ");
    for (const w of namingWords(`${text} ${pictured}`)) entry.words.add(w);
    const name = productTerms(text);
    if (name.length) entry.names.push(name);
    byPage.set(key, entry);
  }
  return [...byPage.values()].map((p) => ({ ...p, words: [...p.words] }));
}

/** The product pages a page links to, menus and footer aside, one entry each. */
export function listedProducts(html: string, pageUrl: string, domain: string): ListedProduct[] {
  const here = shopPageKey(pageUrl, domain);
  return shopLinks(html, pageUrl, domain)
    .filter((l) => l.kind === "product" && shopPageKey(l.url, domain) !== here)
    .map(({ url, words }) => ({ url, words }));
}

/**
 * The words of what a page says in its own text. A line or a link that is
 * only the name of one of the shop's groups says no more than that there is
 * one, as in a list of filters, until it comes back: then it is on the
 * products' cards. And what a page says of its cookies is of nothing it
 * sells: "functional cookies", in a shop with functional mushrooms.
 */
function textWords(html: string, groups: readonly string[][][]): string[] {
  const nameIn = (text: string) => productTerms(text).join(" ");
  const times = new Map(groups.flat().map((name) => [name.join(" "), 0]));
  const words = new Set<string>();
  let line = "";
  let heading = false;
  const end = () => {
    const said = decodeEntities(line);
    line = "";
    const seen = times.get(nameIn(said));
    if (seen !== undefined) times.set(nameIn(said), seen + 1);
    // A heading does say more: that some are under it.
    if (seen !== undefined && seen + 1 < MIN_PRODUCTS && !heading) return;
    for (const w of /cookie/i.test(said) ? ["cookies"] : namingWords(said)) words.add(w);
  };
  const own = html.replace(CHROME, " ").replace(TITLE, " ").replace(WHOLE_LINK, (_, __, inner: string) => {
    const text = inner.replace(TAG, " ");
    return times.has(nameIn(decodeEntities(text))) ? `<p>${text}</p>` : " ";
  });
  for (const [, tag, text] of own.matchAll(TAG_AND_TEXT)) {
    if (!INLINE.test(tag)) {
      end();
      heading = /^<h\d/i.test(tag);
    }
    line += ` ${text}`;
  }
  end();
  return [...words];
}

/** What a shop's page lists, what else the shop has pages for, and what the page says. */
function shownOn(url: string, html: string, domain: string): Pick<ReadPage, "products" | "groups" | "text"> {
  const groups = shopLinks(html, url, domain, { menus: true }).filter((l) => l.kind === "category" && !isListingView(l.url)).map((l) => l.names);
  return { products: listedProducts(html, url, domain), groups, text: textWords(html, groups) };
}

/** What a page calls itself. Its heading is the main part's: a cart drawer before that may have one of its own. */
function namesOf(html: string): Pick<ReadPage, "title" | "h1"> {
  const first = (element: RegExp, part = html) => part.matchAll(element).next().value?.[1] ?? "";
  const main = html.slice(Math.max(0, html.search(MAIN)));
  return { title: decode(first(TITLE)) || null, h1: headingText(first(H1, main)) || headingText(first(H1)) || null };
}

/** The page an address opened, as its HTML says it is. `cut`: that is not all of it. */
export function readPage(url: string, html: string, domain: string, cut = false): ReadPage {
  return {
    url,
    ...namesOf(html),
    ...(cut ? { cut } : {}),
    ...(shopPageKind(url) ? shownOn(url, html, domain) : {}),
  };
}

export interface ListedTopic {
  query: string;
  offering: string | null | undefined;
}

/** What a page is held against: the topic's product. */
interface Product {
  /** Whether words name it: all of its name. */
  said: (have: readonly string[]) => boolean;
  /** Whether they have any of its name: a "Cork Mat" may be a yoga mat. */
  hinted: (have: readonly string[]) => boolean;
  /** Whether a name is its own: all of it, and nothing the plan does not say. "Knife care" is not where the knives are. */
  isCalled: (name: string[]) => boolean;
}

const hasAny = (have: readonly string[], words: readonly string[]) => words.some((w) => coversWords(have, [w]));

/** The topic's product, or null when the topic names none. */
function productOf(topic: ListedTopic): Product | null {
  const asked = productWords(topic.query, topic.offering);
  // The search names no product ("how to sleep better", for a shop of teas):
  // then any of what the offering names will do.
  const words = asked.length ? asked : productTerms(topic.offering ?? "");
  if (!words.length) return null;
  const hinted: Product["hinted"] = (have) => hasAny(have, words);
  const said: Product["said"] = (have) => (asked.length ? coversWords(have, words) : hinted(have));
  const planned = productTerms(`${topic.query} ${topic.offering ?? ""}`);
  return { said, hinted, isCalled: (name) => said(name) && missingWords(name, planned).length === 0 };
}

/**
 * Whether a page is about the product an article is: true when its own name
 * says so, false when it is known to be the page of everything the shop sells
 * and not of that product, null when neither is known. The caller acts on
 * false alone, and leaves any other page, and every link to it, as it is.
 *
 * False needs the shop's word for it. The shop has a page of its own for the
 * product, and this one shows other things: three products or more that are
 * each one of another of its groups, a "Fig Candle" where it has "Candles".
 * The very word a group goes by says less: "Travel" and "Travel Mat" are a
 * series of mats. And the page hardly speaks of the topic's product: no word
 * of its name in the title or the text, nor in half of the products.
 *
 * That no product here is called by the product's name is no reason. A yoga
 * shop's mats are "Cork Mat" and "Travel Mat", a roaster's coffees "Guji" and
 * "Huila", and their shop page is where to send a reader who wants one.
 */
export function pageIsFor(page: ReadPage, topic: ListedTopic): boolean | null {
  const product = productOf(topic);
  if (!product) return null;
  const itself = identityWords(page);
  if (product.said(itself)) return true;
  const { products = [], groups = [], text = [] } = page;
  if (shopPageKind(page.url) !== "catalogue" || page.cut) return null;
  const others = products.filter((p) => !product.hinted(p.words));
  if (product.hinted([...itself, ...text]) || others.length * 2 <= products.length) return null;
  if (!groups.some((names) => names.some(product.isCalled))) return null;
  const besides = [...new Set(groups.filter((names) => !names.some(product.hinted)).flat(2))].slice(0, MAX_GROUP_WORDS);
  const elsewhere = others.slice(0, MAX_PRODUCTS).filter((p) => besides.some((w) => !p.words.includes(w) && coversWords(p.words, [w])));
  return elsewhere.length >= MIN_PRODUCTS ? false : null;
}
