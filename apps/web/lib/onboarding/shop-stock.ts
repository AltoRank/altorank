// ---------------------------------------------------------------------------
// Whether a shop has a page with the products a topic is about
// ---------------------------------------------------------------------------
//
// A shop's first article was about products it does not sell online. Its
// homepage said it had them, so setup listed them as something it offers, and
// the category page for them shows nothing. Other topics suggested for it were
// about products it had plenty of.
//
// So before a topic is chosen, the shop's own pages are asked. Its homepage
// and its listings are opened while the model is thinking of topics, a dozen
// pages at most, and each topic that names a product is then looked for:
//
//   live      a page with those products on it, and which one
//   empty     the shop has a page for them, with nothing on it
//   missing   none of its pages we know of is about them
//   unknown   not a shop, no product named, or the pages could not say
//
// A topic is never refused here. The planner (./first-look-plan.ts) reads the
// empty and the missing ones last.
//
// Read off addresses, titles and links, with no model: what is in stock, and
// a listing drawn in the browser by a script, are not seen, and a listing that
// cannot be read is unknown, not empty.

import { checkSiteUrl, absoluteOnSite, type SiteUrlCheck } from "./observed-facts";
import {
  addressNames, coversWords, identityWords, missingWords, offeredItems, pageNames, productAsked, productTerms, shopPageAddress, shopPageKey, shopPageKind, withoutSiteName,
  type AskedProduct, type OwnPage, type ShopPageKind,
} from "@/lib/content/own-page-names";
import { LISTING_BYTES, ownLinks, readPage, sellsProducts, shopLinks, type ListedProduct } from "@/lib/content/shop-listing";

export type OnSale =
  | { state: "live"; url: string }
  | { state: "empty"; url: string }
  | { state: "missing" }
  | { state: "unknown" };

export interface AskedTopic {
  query: string;
  offering: string;
}

export interface ShopStock {
  /** What the shop has for each topic, by its search, once the pages that takes are open. */
  has(topics: readonly AskedTopic[]): Promise<Map<string, OnSale>>;
}

export interface ShopInput {
  domain: string;
  business: { name?: string | null; offerings?: string[] | null; conversionUrl?: string | null } | null;
  /** The pages of the site already known: often its blog's posts and little else. */
  pages: readonly OwnPage[];
  /** Opens one page of the site, in the time it is given. Tests pass their own. */
  open?: (url: string, timeoutMs: number) => Promise<SiteUrlCheck>;
}

/** Pages opened before the topics are known, and for the topics once they are. */
const LISTINGS = 12;
const FOR_TOPICS = 8;
/** Beside the rest of setup, on a stranger's server (./site-assessment.ts). */
const SIDE_BY_SIDE = 3;
/** How long one page may take, and how long all of them may, before the topics are known and after. */
const PAGE_MS = 6_000;
const LISTINGS_MS = 12_000;
const FOR_TOPICS_MS = 6_000;

interface KnownPage {
  url: string;
  kind: ShopPageKind;
  /** The words of its address, its title and the links to it. */
  words: string[];
  /** What its address and the links to it call it (`pageNames`), and what its title and its heading do. */
  names: string[][];
  titles: string[][];
}

interface Listing {
  page: KnownPage;
  products: ListedProduct[];
  /** Only the first part of it arrived. */
  cut?: boolean;
  /** The pages of the site it links to outside its menus, by address. */
  links: Set<string>;
}

/** The shop's listings, read. Null for a site that is not a shop. */
export async function readShopStock(input: ShopInput): Promise<ShopStock | null> {
  const { domain, business } = input;
  const open = input.open ?? ((url: string, timeoutMs: number) => checkSiteUrl(url, domain, { keep: LISTING_BYTES, timeoutMs }));
  const keyOf = (url: string) => shopPageKey(url, domain);
  // The shop's own name says whose page it is, not what is on it.
  const nameless = (page: OwnPage) => withoutSiteName(page, { business: business?.name, domain });

  // --- What is known of the shop, and opening its pages -----------------------
  const known = new Map<string, KnownPage>();
  /** The listings each title or heading is on, by its words. */
  const titled = new Map<string, Set<KnownPage>>();
  /** Addresses that answered that there is no such page, whatever still links to them. */
  const gone = new Set<string>();
  const learn = (url: string, words: readonly string[], names: readonly string[][], titles: readonly string[][] = []): KnownPage | null => {
    const kind = shopPageKind(url);
    const key = keyOf(url);
    if (!kind || gone.has(key)) return null;
    const page = known.get(key) ?? { url: shopPageAddress(url), kind, words: [], names: [], titles: [] };
    known.set(key, page);
    page.words = [...new Set([...page.words, ...words])];
    page.names.push(...names);
    page.titles.push(...titles);
    if (kind !== "product") for (const t of titles) titled.set(t.join(" "), (titled.get(t.join(" ")) ?? new Set()).add(page));
    return page;
  };
  const learnPage = (page: OwnPage) => {
    const { url, title, h1 } = nameless(page);
    return learn(url, identityWords({ url, title, h1 }), addressNames(url), [...pageNames(title), ...pageNames(h1)]);
  };
  for (const page of input.pages) learnPage(page);
  const ofKind = (kind: ShopPageKind) => [...known.values()].filter((p) => p.kind === kind);

  const home = `https://${domain}/`;
  const listings: Listing[] = [];
  const opened = new Set<string>();
  /** Products a listing shows, or whose own page answered. */
  const live = new Set<string>();
  let homeWords: string[] = [];
  /** A page showed products with their prices: a shop, not a site with a page for each thing its product does. */
  let sells = false;

  const readOne = async (url: string, timeoutMs: number) => {
    const answer = await open(url, timeoutMs).catch(() => null);
    if (answer?.state === "dead") {
      gone.add(keyOf(url));
      known.delete(keyOf(url));
    }
    if (answer?.state !== "verified" || answer.html === undefined) return;
    sells ||= sellsProducts(answer.html, answer.url, domain);
    const read = readPage(answer.url, answer.html, domain, answer.cut);
    for (const link of shopLinks(answer.html, answer.url, domain, { menus: true })) learn(link.url, link.words, link.names);
    if (url === home) homeWords = identityWords(nameless(read));
    const page = learnPage(read);
    if (!page || listings.some((l) => l.page === page)) return;
    if (page.kind === "product") {
      live.add(keyOf(page.url));
      return;
    }
    const products = read.products ?? [];
    listings.push({ page, products, cut: read.cut, links: new Set(ownLinks(answer.html, answer.url, domain).map((l) => keyOf(l.url))) });
    for (const p of products) live.add(keyOf(p.url));
  };
  /** Open these, each once, a few side by side; none past `until`. */
  const readAll = async (urls: readonly string[], until: number) => {
    const queue = [...new Map(urls.map((u) => [keyOf(u), u])).entries()].filter(([key]) => !opened.has(key));
    await Promise.all(Array.from({ length: SIDE_BY_SIDE }, async () => {
      for (let next = queue.shift(); next && Date.now() < until; next = queue.shift()) {
        opened.add(next[0]);
        await readOne(next[1], Math.min(PAGE_MS, until - Date.now()));
      }
    }));
  };

  // The homepage first. What is known may be a blog's posts and no product,
  // and a listing left out of the sitemap is often left out for being empty.
  const until = Date.now() + LISTINGS_MS;
  const offered = productTerms((business?.offerings ?? []).join(" "));
  const isOffered = (page: KnownPage) => page.words.some((w) => coversWords(offered, [w]));
  const nextListings = (n: number) =>
    [...ofKind("catalogue").slice(0, 1), ...ofKind("category").sort((a, b) => Number(isOffered(b)) - Number(isOffered(a)))]
      .filter((p) => !opened.has(keyOf(p.url))).slice(0, n).map((p) => p.url);
  const target = business?.conversionUrl ? absoluteOnSite(business.conversionUrl, domain) : null;
  await readAll([home, ...(target && shopPageKind(target) ? [target] : [])], until);
  // A blog has categories too, and software has product pages: the first few
  // say whether anything is on sale.
  await readAll(nextListings(3), until);
  if (!sells) return null;
  await readAll(nextListings(LISTINGS - opened.size), until);

  // --- What a listing shows ----------------------------------------------------
  /** On every other listing too: a menu, or a strip of favourites, not what one page lists. */
  const repeated = (key: string) => {
    const others = listings.filter((l) => keyOf(l.page.url) !== key);
    return listings.length > 2 && others.every((l) => l.links.has(key));
  };
  /** The page itself, or one on the way back up from it. */
  const above = (key: string, page: string) => page === key || page.startsWith(`${key}/`) || page.startsWith(`${key}?`);
  /**
   * Products of its own, or about as many as the other listings show; nothing,
   * on a shop whose others show plenty; or it cannot be told: cut short, drawn
   * by a script, or leading to pages of its own, as a listing of smaller
   * listings does, and a blog's category.
   */
  const shown = ({ page, products, cut, links }: Listing): "products" | "nothing" | "unclear" => {
    const others = listings.filter((l) => l.page !== page).map((l) => l.products.length).sort((a, b) => a - b);
    const typical = others[others.length >> 1] ?? 0;
    if (products.some((p) => !repeated(keyOf(p.url))) || products.length * 2 > typical) return "products";
    return typical > 0 && !cut && [...links].every((key) => repeated(key) || above(key, keyOf(page.url))) ? "nothing" : "unclear";
  };

  // --- What it has for a topic ---------------------------------------------------
  /** What a listing is called. A title or a heading that another has too says what the shop is, not what the page is. */
  const namesOf = (page: KnownPage): string[][] => [...page.names, ...page.titles.filter((t) => titled.get(t.join(" "))?.size === 1)];
  /**
   * The categories called a product, and nothing the topic does not say:
   * "Knife care" is not where the knives are. Those closest to its whole name
   * only, "Essential oils" before "Oils", the plainest address first.
   */
  const called = ({ words, name }: AskedProduct, planned: readonly string[]): KnownPage[] => {
    const pages = ofKind("category").flatMap((page) => {
      const names = namesOf(page).filter((n) => coversWords(n, words) && !missingWords(n, planned).length);
      return names.length ? [{ page, off: Math.min(...names.map((n) => missingWords(name, n).length)) }] : [];
    }).sort((a, b) => a.off - b.off || a.page.url.length - b.page.url.length);
    return pages.filter(({ off }) => off === pages[0].off).map(({ page }) => page);
  };
  /**
   * The categories a topic is about: by the product its search names, or,
   * when it names none ("is creatine safe", for "our sports nutrition"), by
   * what the offering says helps its reader.
   */
  const categoriesFor = ({ query, offering }: AskedTopic): KnownPage[] => {
    const product = productAsked(query, offering);
    const planned = productTerms(`${query} ${offering}`);
    const products = product.words.length ? [product] : offeredItems(offering).map((item) => ({ words: item, name: item }));
    return [...new Set(products.flatMap((p) => called(p, planned)))];
  };
  /** The category that lists most of a product, by the names of what is on it: "creatine", on "Sports nutrition". */
  const listing = ({ words, name }: AskedProduct): KnownPage | null => {
    const count = (l: Listing) =>
      l.products.filter((p) => coversWords(p.words, words) && coversWords([...p.words, ...l.page.words], name) && !repeated(keyOf(p.url))).length;
    return listings
      .filter((l) => l.page.kind === "category")
      .map((l) => ({ page: l.page, n: count(l) }))
      .filter(({ n }) => n > 0)
      .sort((a, b) => b.n - a.n)[0]?.page ?? null;
  };
  /** The product pages whose words name all of this, the plainest address first. */
  const productsNamed = (words: readonly string[]) => ofKind("product").filter((p) => coversWords(p.words, words)).sort((a, b) => a.url.length - b.url.length);
  const isLive = (page: KnownPage) => live.has(keyOf(page.url));
  /** Where products named this are: the page of the only one, or the page of everything when it shows one of several. */
  const pageOf = (name: readonly string[]): KnownPage | undefined => {
    const [first, ...more] = productsNamed(name).filter(isLive);
    const all = more.length ? listings.find((l) => l.page.kind === "catalogue" && l.products.some((p) => coversWords(p.words, name))) : null;
    return all?.page ?? first;
  };

  /** The pages that would settle a topic: opened, unless they are already. */
  const toOpen = (topic: AskedTopic): string[] => {
    const categories = categoriesFor(topic).slice(0, 2);
    if (categories.length) return categories.map((p) => p.url);
    const product = productAsked(topic.query, topic.offering);
    if (!product.words.length || listing(product)) return [];
    const products = productsNamed(product.name);
    return products.some(isLive) ? [] : products.slice(0, 1).map((p) => p.url);
  };

  const judge = (topic: AskedTopic): OnSale => {
    const product = productAsked(topic.query, topic.offering);
    const named = product.words.length > 0;
    const own = categoriesFor(topic).map((page) => ({ page, read: listings.find((l) => l.page === page) }));
    const page =
      own.find(({ read }) => read && shown(read) === "products")?.page ??
      (named ? listing(product) ?? pageOf(product.name) : null);
    if (page) return { state: "live", url: page.url };
    if (own.length) {
      return own.every(({ read }) => read && shown(read) === "nothing") ? { state: "empty", url: own[0].page.url } : { state: "unknown" };
    }
    if (!named) return { state: "unknown" };
    // Part of the name on a listing or the homepage ("Running", for running
    // shoes), or a product with the search's words and not the whole name:
    // the shop may well have it.
    const half = [homeWords, ...[...known.values()].filter((p) => p.kind !== "product").map((p) => p.words)];
    const hinted = half.some((have) => product.words.some((w) => coversWords(have, [w]))) || productsNamed(product.words).length > 0;
    return { state: hinted ? "unknown" : "missing" };
  };

  return {
    has: async (topics) => {
      await readAll([...new Set(topics.flatMap(toOpen))].slice(0, FOR_TOPICS), Date.now() + FOR_TOPICS_MS);
      return new Map(topics.map((t) => [t.query, judge(t)]));
    },
  };
}
