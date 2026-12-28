// ---------------------------------------------------------------------------
// Which products a page of a shop shows
// ---------------------------------------------------------------------------
//
// A listing's own words do not always say what is on it: a "Sports nutrition"
// page sells creatine without naming it, and an empty category names what it
// does not sell. The product pages it links to say both.
//
// Read off the page's HTML; nothing here fetches.

import { decodeEntities } from "@/lib/audit/html-utils";
import { classifyHref, WHOLE_LINK } from "@/lib/seo/links";
import { addressNames, coversWords, identityWords, missingWords, namingWords, pageNames, productTerms, productWords, shopPageAddress, shopPageKey, shopPageKind, type OwnPage, type ShopPageKind } from "@/lib/content/own-page-names";
import { PRICE } from "@/lib/i18n/shop-words";

/** Enough of a shop's listing page to hold the products it shows. */
export const LISTING_BYTES = 2_000_000;

export interface ListedProduct {
  /** The product page, absolute. */
  url: string;
  /** The words of its address and of every link to it. */
  words: string[];
}

/** An own page that was opened, with what it lists when it is a shop page. */
export interface ReadPage extends OwnPage {
  products?: ListedProduct[];
  /** What the shop has pages of their own for, as it calls each: by the links to those pages. */
  groups?: string[][];
  /** The words of its text: not its title, its menus or its links. */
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

/** A link's address. Not a script's own attribute, `:href` or `data-href`. */
const HREF = /(?<![\w:.-])href\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/** The links of a page to its own site, with their text: menus and footer aside, unless asked for. */
export function ownLinks(html: string, pageUrl: string, domain: string, opts: { menus?: boolean } = {}): Array<{ url: string; text: string }> {
  return [...html.replace(opts.menus ? SCRIPTS : CHROME, " ").matchAll(WHOLE_LINK)].flatMap((m) => {
    const href = decodeEntities(m[1].match(HREF)?.slice(1).find(Boolean) ?? "").trim();
    if (!href || classifyHref(href, domain) !== "internal") return [];
    try {
      return [{ url: new URL(href, pageUrl).href, text: decodeEntities(m[2].replace(/<[^>]*>/g, " ")) }];
    } catch {
      return [];
    }
  });
}

/** A page of the shop that another page links to. */
export interface ShopLink extends ListedProduct {
  kind: ShopPageKind;
  /** What it is called (`pageNames`): by its address, and by each link to it. */
  names: string[][];
}

/** The shop's own pages a page links to, one entry each: menus and footer aside, unless asked for. */
export function shopLinks(html: string, pageUrl: string, domain: string, opts: { menus?: boolean } = {}): ShopLink[] {
  const byPage = new Map<string, Omit<ShopLink, "words"> & { words: Set<string> }>();
  for (const { url, text } of ownLinks(html, pageUrl, domain, opts)) {
    const kind = shopPageKind(url);
    if (!kind) continue;
    const key = shopPageKey(url, domain);
    const entry = byPage.get(key) ?? { url: shopPageAddress(url), kind, words: new Set(identityWords({ url })), names: addressNames(url) };
    for (const w of namingWords(text)) entry.words.add(w);
    entry.names.push(...pageNames(text));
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

const plainText = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** Whether a page sells: products on it, and prices. A software maker's page of its features has the same addresses and no price. */
export function sellsProducts(html: string, pageUrl: string, domain: string): boolean {
  const prices = plainText(html.replace(CHROME, " ")).match(PRICE)?.length ?? 0;
  return Math.min(prices, listedProducts(html, pageUrl, domain).length) >= MIN_PRODUCTS;
}

/** The page an address opened, as its HTML says it is. `cut`: that is not all of it. */
export function readPage(url: string, html: string, domain: string, cut = false): ReadPage {
  const text = (re: RegExp) => plainText(html.match(re)?.[1] ?? "") || null;
  return {
    url,
    title: text(/<title\b[^>]*>([\s\S]*?)<\/title>/i),
    h1: text(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i),
    ...(cut ? { cut } : {}),
    ...(shopPageKind(url)
      ? {
          products: listedProducts(html, url, domain),
          groups: shopLinks(html, url, domain, { menus: true }).filter((l) => l.kind === "category").flatMap((l) => l.names),
          text: namingWords(plainText(html.replace(CHROME, " ").replace(/<(a|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " "))),
        }
      : {}),
  };
}

export interface ListedTopic {
  query: string;
  offering: string | null | undefined;
}

/** What a page is held against: the topic's product. */
interface Product {
  /** The words of its name. */
  words: string[];
  /** Whether words name it. */
  said: (have: readonly string[]) => boolean;
  /** Whether the shop has a page of its own for it: one called that, and nothing the plan does not say. "Knife care" is not where the knives are. */
  hasOwnPage: (page: ReadPage) => boolean;
}

/** The topic's product, or null when the topic names none. */
function productOf(topic: ListedTopic): Product | null {
  const asked = productWords(topic.query, topic.offering);
  // The search names no product ("how to sleep better", for a shop of teas):
  // then any of what the offering names will do.
  const words = asked.length ? asked : productTerms(topic.offering ?? "");
  if (!words.length) return null;
  const said: Product["said"] = (have) => (asked.length ? coversWords(have, words) : words.some((w) => coversWords(have, [w])));
  const planned = productTerms(`${topic.query} ${topic.offering ?? ""}`);
  return { words, said, hasOwnPage: (page) => Boolean(page.groups?.some((name) => said(name) && missingWords(name, planned).length === 0)) };
}

/** Products before a site is read as a shop, and before what is not among a page's says anything. */
export const MIN_PRODUCTS = 3;

/**
 * Whether a page is about the product an article is: its own name says so, or
 * it is the page of everything the shop sells, and most of that is.
 *
 * False is said only of the page of everything, and only for a reason: some
 * of its products are the topic's and most are not; or none is, and the shop
 * has a page of their own for them, or the page does not mention them. That
 * no product says so is no reason by itself: a roaster's coffees are called
 * "Guji" and "Huila".
 *
 * Null for every other page, and when there is nothing to tell by: no product
 * named, a page never opened or cut short, or one on which no list of
 * products was recognised. The caller then does nothing about it: a page that
 * is not known to be the wrong one is left alone.
 */
export function pageIsFor(page: ReadPage, topic: ListedTopic): boolean | null {
  const product = productOf(topic);
  if (!product) return null;
  if (product.said(identityWords(page))) return true;
  const listed = page.products ?? [];
  if (shopPageKind(page.url) !== "catalogue" || listed.length < MIN_PRODUCTS) return null;
  const matching = listed.filter((p) => product.said(p.words)).length;
  if (matching * 2 >= listed.length) return true;
  if (page.cut) return null;
  if (matching || product.hasOwnPage(page)) return false;
  return product.said(page.text ?? []) ? null : false;
}

/**
 * Whether a page of everything may show the topic's product all the same: a
 * product on it is one, or its text has part of the name and the shop has no
 * other page for it. "Freshly roasted coffee" stands over coffees called
 * "Guji" and "Huila", for an article about coffee beans.
 */
export function mayShow(page: ReadPage, topic: ListedTopic): boolean {
  const product = productOf(topic);
  if (!product) return false;
  if (page.products?.some((p) => product.said(p.words))) return true;
  return !product.hasOwnPage(page) && product.words.some((w) => coversWords(page.text ?? [], [w]));
}
