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
import { addressNames, coversWords, fold, identityWords, isFurtherPage, isListingView, missingWords, namingWords, productTerms, productWords, shopPageAddress, shopPageKey, shopPageKind, type OwnPage, type ShopPageKind } from "@/lib/content/own-page-names";
import { NO_PRODUCTS, PRICE } from "@/lib/i18n/shop-words";

/** Enough of a shop's listing page to hold the products it shows. */
export const LISTING_BYTES = 2_000_000;
/** Products that show something: one gift card does not make a shop general, nor a site a shop. */
export const MIN_PRODUCTS = 3;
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
/** Any tag, for the text of a whole page: there, one quote too many would take in all up to the next. */
const ANY_TAG = /<[^<>]*>/g;
const TITLE = /<title\b[^<>]*>((?:(?!<title\b)[\s\S])*?)<\/title\s*>/gi;
const H1 = /<h1\b[^<>]*>((?:(?!<h1\b)[\s\S])*?)<\/h1\s*>/gi;
const MAIN = /<main(?![\w-])/i;
/** A tag, or the start of the page, and the text up to the next tag: "ages < 12" is all text. */
const TAG_AND_TEXT = /(^(?!<)|<[a-z/!?][^<>]*>)([^<]*(?:<(?![a-z/!?])[^<]*)*)/gi;
/** A tag inside a line of text; any other ends the line. */
const INLINE = /^<\/?(?:b|em|i|span|strong)\b/i;
/** What a picture shows: on many a product's card, the only place that says what it is. */
const ALT = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** A link's address. Not a script's own attribute, `:href` or `data-href`. */
const HREF = /(?<![\w:.-])href\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/** A page's link to its own site. */
export interface OwnLink {
  url: string;
  text: string;
  /** What the pictures in it show. */
  pictured: string;
  /** Where in the HTML it starts. */
  at: number;
}

function ownLinks(html: string, pageUrl: string, domain: string): OwnLink[] {
  return [...html.matchAll(WHOLE_LINK)].flatMap((m) => {
    const href = decodeEntities(m[1].match(HREF)?.slice(1).find(Boolean) ?? "").trim();
    if (!href || classifyHref(href, domain) !== "internal") return [];
    try {
      const pictured = [...m[2].matchAll(ALT)].map((alt) => decodeEntities(alt[1] ?? alt[2])).join(" ");
      return [{ url: new URL(href, pageUrl).href, text: decodeEntities(m[2].replace(TAG, " ")), pictured, at: m.index }];
    } catch {
      return [];
    }
  });
}

/** A page of the shop that another page links to. */
export interface ShopLink extends ListedProduct {
  kind: ShopPageKind;
  /** What it is called, without the words for a listing: by its address, and by each link to it. */
  names: string[][];
}

/** The shop's own pages a page links to, one entry each: menus and footer aside, unless asked for. */
export function shopLinks(html: string, pageUrl: string, domain: string, opts: { menus?: boolean } = {}): ShopLink[] {
  const byPage = new Map<string, Omit<ShopLink, "words"> & { words: Set<string> }>();
  for (const { url, text, pictured } of ownLinks(html.replace(opts.menus ? SCRIPTS : CHROME, " "), pageUrl, domain)) {
    const kind = shopPageKind(url);
    if (!kind) continue;
    const key = shopPageKey(url, domain);
    const entry = byPage.get(key) ?? { url: shopPageAddress(url), kind, words: new Set(identityWords({ url })), names: addressNames(url) };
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

const plainText = (html: string) => decode(html.replace(ANY_TAG, " "));

const HIDDEN = /\shidden(?=[\s=/]|$)|\sstyle\s*=\s*["'][^"']*display\s*:\s*none/i;
/** An element that holds more than this is the page itself, shown once its script has run. */
const HIDDEN_LENGTH = 20_000;
/** A page without what nobody sees on it, as "No products match your filters" often is. */
function seenOf(html: string): string {
  /** Where the hidden elements still open start, by tag, and the parts that turned out to be hidden. */
  const open = new Map<string, number[]>();
  const parts: Array<[from: number, to: number]> = [];
  for (const { 0: tag, 1: closes, 2: name, 3: attributes, index } of html.matchAll(/<(\/?)(\w+)\b([^<>]*)>/g)) {
    const key = name.toLowerCase();
    if (closes) {
      const from = open.get(key)?.find((at) => index - at <= HIDDEN_LENGTH);
      if (from !== undefined) parts.push([from, index + tag.length]);
      open.delete(key);
    } else if (HIDDEN.test(attributes)) {
      open.set(key, open.get(key) ?? []);
      open.get(key)!.push(index);
    }
  }
  let seen = "";
  let end = 0;
  for (const [from, to] of parts.sort((a, b) => a[0] - b[0])) {
    if (from >= end) seen += `${html.slice(end, from)}\n`;
    end = Math.max(end, to);
  }
  return seen + html.slice(end);
}
/** The text of a page, folded, with a line for each block of it. */
const linesOf = (html: string) =>
  fold(decodeEntities(seenOf(html).replace(/<\/?(?:a|b|em|i|span|strong)\b[^<>]*>/gi, " ").replace(ANY_TAG, "\n")))
    .replace(/[^\S\n]+/g, " ").replace(/ ?\n[ \n]*/g, "\n");
/** A button that loads a listing's next page: no link to it. */
const NEXT_PAGE = /\sdata-[\w-]+\s*=\s*["'][^"']*[?&](?:page|paged|product-page)=\d/i;

/** What the check of a shop's shelves (lib/onboarding/shop-stock.ts) reads off a page of it. */
export interface Shelf extends Pick<ReadPage, "title" | "h1"> {
  /** Every link to its own site, and the ones outside its menus and footer. */
  links: OwnLink[];
  main: OwnLink[];
  /**
   * The products it shows with a price beside the link, by key. A software
   * maker's page of features has the same addresses, and its prices, when it
   * has any, are not beside them.
   */
  priced: string[];
  /** It is a product's own page: marked up as one, or with a price under its heading and before any other product. */
  isProduct: boolean;
  /** How often it says that it has no products. */
  none: number;
  /** It goes on, on a second page. */
  more: boolean;
  /** The words of its text, menus and footer aside. */
  said: string[];
  /** The files its scripts are in. */
  scripts: string[];
}

export function readShelf(html: string, pageUrl: string, domain: string): Shelf {
  const own = html.replace(CHROME, " ");
  const main = ownLinks(own, pageUrl, domain);
  const here = shopPageKey(pageUrl, domain);
  const cards: Array<{ key: string; at: number }> = [];
  for (const { url, at } of main) {
    const key = shopPageKey(url, domain);
    if (shopPageKind(url) === "product" && key !== here && key !== cards.at(-1)?.key) cards.push({ key, at });
  }
  const priced = (from: number, to?: number) => PRICE.test(plainText(own.slice(from, to)));
  const heading = Math.max(0, own.search(/<h1\b/i));
  const links = ownLinks(html.replace(SCRIPTS, " "), pageUrl, domain);
  return {
    ...namesOf(html),
    links,
    main,
    priced: [...new Set(cards.filter(({ at }, i) => priced(at, cards[i + 1]?.at)).map(({ key }) => key))],
    isProduct: /"@type"\s*:\s*\[?\s*"Product"/.test(html) || priced(heading, cards.find(({ at }) => at > heading)?.at),
    none: linesOf(own).match(NO_PRODUCTS)?.length ?? 0,
    // Its links to them may be in a <nav>.
    more: links.some((l) => isFurtherPage(l.url)) || NEXT_PAGE.test(html),
    said: namingWords(plainText(own)),
    scripts: [...html.matchAll(/<script\b[^<>]*?\ssrc\s*=\s*["']([^"'?#]+)/gi)].map((m) => m[1]),
  };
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
