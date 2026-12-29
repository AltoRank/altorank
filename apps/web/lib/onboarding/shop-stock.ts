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
// pages at most, then the few more that the topics turn on, and each topic
// that names a product is looked for:
//
//   live      a page with those products on it, and which one
//   empty     the shop has a page for them, with nothing on it
//   missing   none of its pages is about them, and its listings were all read
//   unknown   not a shop, no product named, or the pages could not say
//
// A page is a product's by its name, not by one like it: "Planters" is not
// "Plants" (@/lib/content/product-names), and "Carpets" is not where the
// carpet cleaner is. A name that is only close, or a listing that was not
// read, leaves the answer unknown: a wrong "empty" costs a good topic its turn.
//
// A topic is never refused here. The planner (./first-look-plan.ts) reads the
// empty and the missing ones last.
//
// Read off addresses, titles and links, with no model: what is in stock is not
// seen, nor is a listing drawn in the browser by a script, which is unknown
// and not empty when the page gives that away.

import { checkSiteUrl, absoluteOnSite, type SiteUrlCheck } from "./observed-facts";
import { noteRefusal, REFUSED_STATUSES } from "@/lib/audit/host-circuit";
import { addressTexts, identityWords, isListingView, shopPageAddress, shopPageKey, shopPageKind, withoutSiteName, type OwnPage, type ShopPageKind } from "@/lib/content/own-page-names";
import { distance, hints, mayName, nameWords, offered, pageNames, productAsked, sameWord, says, thingOf, type AskedProduct } from "@/lib/content/product-names";
import { LISTING_BYTES, MIN_PRODUCTS, readShelf } from "@/lib/content/shop-listing";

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
  /** The language it is written in: which word of a name says what the thing is (`thingOf`). */
  language?: string | null;
  /** Opens one page of the site, in the time it is given. Tests pass their own. */
  open?: (url: string, timeoutMs: number) => Promise<SiteUrlCheck>;
}

/** Pages opened before the topics are known, and in all, however often the check is asked. */
const LISTINGS = 12;
const PAGES = 20;
/** Beside the rest of setup, on a stranger's server (./site-assessment.ts). */
const SIDE_BY_SIDE = 3;
/** How long one page may take, and how long all of them may, before the topics are known and after. */
const PAGE_MS = 6_000;
const LISTINGS_MS = 12_000;
const FOR_TOPICS_MS = 6_000;
/** What this share of the other listings have too is the site's, not one listing's own: a menu, a strip of favourites. */
const COMMON = 0.8;

/** A page of the site, by what it says it is and what the links to it say. */
interface KnownPage {
  key: string;
  url: string;
  /** Null for a page that is not the shop's: the homepage, a post. */
  kind: ShopPageKind | null;
  words: Set<string>;
  /** What its address and the links to it call it (`pageNames`), and each part of its title and its heading. */
  names: string[][];
  titles: Array<{ text: string; key: string; names: string[][] }>;
  texts: Set<string>;
}

/** A listing that was opened. */
interface Listing {
  page: KnownPage;
  /** The pages of the site it links to, by key, and the ones outside its menus: also from its end, by the last link to each, and how often. */
  links: Set<string>;
  own: Set<string>;
  fromEnd: Set<string>;
  times: Map<string, number>;
  scripts: Set<string>;
  /** How often it says that it has no products, and the words of its text. */
  none: number;
  said: string[];
  /** Only the first part of it arrived. */
  cut: boolean;
  /** It goes on, on a second page. */
  more: boolean;
}

/** What a listing turned out to be. */
interface Reading {
  state: "products" | "nothing" | "unclear";
  /** The products it shows: this listing's, when some are, and not every listing's. */
  products: KnownPage[];
  /** All of it was seen, as far as can be told. */
  whole: boolean;
  /** Smaller listings are kept under its address. */
  isParent: boolean;
}

/** The categories called a product, by how much of its name they have. */
interface Called {
  /** All of it; or what the thing is, and all the search says of it: "Teas", for "loose-leaf teas". */
  own: KnownPage[];
  /** What the thing is, and not all the search says: "Supplements", for "magnesium supplements". What is on it says whether they are. */
  kind: KnownPage[];
  /** All the search says but what the thing is: "Magnesium". For "carpet cleaner" it is the carpets. */
  near: Array<{ page: KnownPage; lacks: string[] }>;
}

const middle = (numbers: number[]) => numbers.sort((a, b) => a - b)[numbers.length >> 1] ?? 0;

/** The shop's listings, read. Null for a site that is not a shop. */
export async function readShopStock(input: ShopInput): Promise<ShopStock | null> {
  const { domain, business } = input;
  const open = input.open ?? ((url: string, timeoutMs: number) => checkSiteUrl(url, domain, { keep: LISTING_BYTES, timeoutMs }));
  const keyOf = (url: string) => shopPageKey(url, domain);

  // --- What is known of the site ------------------------------------------------
  const known = new Map<string, KnownPage>();
  /** The listings each part of a title or heading is on, by its words. */
  const titled = new Map<string, Set<KnownPage>>();
  /** Addresses that answered that there is no such page, whatever still links to them. */
  const gone = new Set<string>();
  /** The pages kept under a product's address, by that address: with several, it is a group, on a shop that keeps its groups under `/products`. */
  const beneath = new Map<string, Set<string>>();
  const kindOf = (page: KnownPage) => (page.kind === "product" && (beneath.get(page.key)?.size ?? 0) > 1 ? "category" : page.kind);
  const forget = (key: string) => {
    gone.add(key);
    for (const pages of titled.values()) pages.delete(known.get(key)!);
    known.delete(key);
  };
  const learn = (url: string, texts: Iterable<string> = [], page?: Pick<OwnPage, "title" | "h1">): KnownPage | null => {
    const key = keyOf(url);
    if (gone.has(key) || isListingView(url)) return null;
    const kind = shopPageKind(url);
    const it = known.get(key) ?? {
      key, kind, url: kind ? shopPageAddress(url) : url,
      words: new Set([...identityWords({ url }), ...addressTexts(url).flatMap(nameWords)]),
      names: addressTexts(url).flatMap(pageNames), titles: [], texts: new Set<string>(),
    };
    known.set(key, it);
    if (kind === "product") {
      const folder = url.replace(/[?#].*$|\/+$/g, "").replace(/\/[^/]*$/, "");
      if (shopPageKind(folder) === "product") beneath.set(keyOf(folder), (beneath.get(keyOf(folder)) ?? new Set()).add(key));
    }
    // The shop's own name says whose page it is, not what is on it.
    const named = (text: string) => withoutSiteName({ url, title: text }, { business: business?.name, domain }).title;
    for (const text of texts) {
      if (it.texts.has(text)) continue;
      it.texts.add(text);
      const name = named(text) ?? "";
      for (const w of nameWords(name)) it.words.add(w);
      it.names.push(...pageNames(name));
    }
    const { title, h1 } = withoutSiteName({ url, ...page }, { business: business?.name, domain });
    for (const text of [title, h1].flatMap((t) => t?.split("|") ?? [])) {
      const words = nameWords(text);
      const key = words.join(" ");
      for (const w of words) it.words.add(w);
      it.titles.push({ text, key, names: pageNames(text) });
      if (kind && kind !== "product") titled.set(key, (titled.get(key) ?? new Set()).add(it));
    }
    return it;
  };
  for (const page of input.pages) learn(page.url, [], page);
  const ofKind = (kind: ShopPageKind) => [...known.values()].filter((p) => kindOf(p) === kind);

  // --- Opening its pages ----------------------------------------------------------
  const listings = new Map<string, Listing>();
  const opened = new Set<string>();
  /** Products whose own page is there. */
  const there = new Set<string>();
  /** Products shown with their price: a shop, not a site with a page for each thing its product does. */
  const priced = new Set<string>();
  /** It turned our reader away. One more knock extends a ban (lib/audit/host-circuit.ts). */
  let refused = false;
  /** What each listing turned out to be, until another page says more. */
  let readings = new Map<Listing, Reading>();
  const productsOn = (l: Listing, from: Set<string> = l.own) => [...from].flatMap((key) => known.get(key) ?? []).filter((p) => kindOf(p) === "product");

  const readOne = async (url: string, timeoutMs: number) => {
    const answer = await open(url, timeoutMs).catch(() => null);
    const key = keyOf(url);
    if (answer?.state === "unverified" && REFUSED_STATUSES.has(answer.status ?? 0)) {
      refused = true;
      // A 403 may be about this one page. A 429 is about us.
      if (answer.status === 429) noteRefusal(url, Date.now(), "rate");
    }
    if (answer?.state === "dead") forget(key);
    if (answer?.state !== "verified" || answer.html === undefined) return;
    const shelf = readShelf(answer.html, answer.url, domain);
    for (const product of shelf.priced) priced.add(product);
    for (const link of shelf.links) learn(link.url, [link.text]);
    // Moved. What the old page was called, the new one is only near: a
    // category the shop has dropped leads to the one above it, or to
    // everything, and then it is just gone.
    const was = keyOf(answer.url) === key ? null : known.get(key);
    if (was) forget(key);
    const page = learn(answer.url, [], shelf);
    if (was && page?.kind !== "catalogue") for (const w of was.words) page?.words.add(w);
    readings = new Map();
    if (!page?.kind || listings.has(page.key)) return;
    if (kindOf(page) === "product") {
      if (shelf.isProduct) there.add(page.key);
      if (shelf.isProduct || shelf.priced.length < MIN_PRODUCTS) return;
      page.kind = "category";
    }
    const keys = (links: ReadonlyArray<{ url: string }>) => links.map((l) => keyOf(l.url));
    const main = keys(shelf.main);
    const times = new Map<string, number>();
    for (const key of main) times.set(key, (times.get(key) ?? 0) + 1);
    listings.set(page.key, {
      page, own: new Set(main), fromEnd: new Set([...main].reverse()), times, links: new Set(keys(shelf.links)), scripts: new Set(shelf.scripts), none: shelf.none, said: shelf.said,
      cut: Boolean(answer.cut), more: shelf.more,
    });
  };
  /** Open these in turn, each once, a few side by side: up to `limit` pages in all, and none past `until`. */
  const readAll = async (urls: () => readonly string[], until: number, limit: number) => {
    await Promise.all(Array.from({ length: SIDE_BY_SIDE }, async () => {
      while (!refused && opened.size < limit && Date.now() < until) {
        const next = urls().find((url) => !opened.has(keyOf(url)));
        if (!next) return;
        opened.add(keyOf(next));
        await readOne(next, Math.min(PAGE_MS, until - Date.now()));
      }
    }));
  };

  // --- What a listing shows ---------------------------------------------------------
  const readingOf = (l: Listing): Reading => {
    const done = readings.get(l);
    if (done) return done;
    const products = productsOn(l);
    const others = [...listings.values()].filter((o) => o !== l && productsOn(o).length > 0);
    /** What most of the others have. */
    const common = (of: (o: Listing) => Set<string>) => {
      const count = new Map<string, number>();
      for (const o of others) for (const key of of(o)) count.set(key, (count.get(key) ?? 0) + 1);
      return new Set([...count].filter(([, n]) => n > 1 && n >= others.length * COMMON).map(([key]) => key));
    };
    const links = common((o) => o.links);
    const scripts = common((o) => o.scripts);
    /** How often the others link to a page. */
    const usual = (key: string) => middle(others.map((o) => o.times.get(key) ?? 0));
    /** Not what the site has on every listing, unless this one has it once more: its only product, and one of the favourites. */
    const ownOf = (o: Listing) => productsOn(o).filter((p) => !links.has(p.key) || (o.times.get(p.key) ?? 0) > usual(p.key));
    const own = ownOf(l);
    const typical = middle(others.map((o) => productsOn(o).length));
    // The site's own menus are on it, so it is not a bot check or an empty
    // answer; nor, with no products, a page that a script of its own fills.
    const whole = !l.cut && links.size > 0 && [...links].filter((key) => l.links.has(key)).length * 2 >= links.size && (own.length > 0 || [...l.scripts].every((src) => scripts.has(src)));
    /** A link that every listing has. To a category, outside its menus: the tiles of smaller listings are in the menu too. */
    const mains = common((o) => o.own);
    const isSites = (key: string) => (known.has(key) && kindOf(known.get(key)!) === "category" ? mains : links).has(key);
    /** The page itself, one on the way back up from it, or the page of everything. */
    const above = (key: string) => l.page.key === key || l.page.key.startsWith(`${key}/`) || l.page.key.startsWith(`${key}?`) || known.get(key)?.kind === "catalogue";
    const isParent = ofKind("category").some((p) => p.key.startsWith(`${l.page.key}/`));
    /**
     * What it shows is a strip the site puts on every listing: a few products,
     * the same and in the same order, at the start or the end of the others,
     * which have no other in common. A small shop's have most of what it sells.
     */
    const isStrip = () => {
      const starts = (o: Listing, from: "own" | "fromEnd") => productsOn(l, l[from]).every((p, i) => p === productsOn(o, o[from])[i]);
      return products.length * 2 < typical && productsOn(l, mains).every((p) => l.own.has(p.key))
        && others.filter((o) => starts(o, "own") || starts(o, "fromEnd")).length >= Math.max(2, others.length * COMMON);
    };
    // It says that it has none, and those with products do not: the few it
    // shows are suggestions. As many as the others show are its products,
    // whatever its text or a filter has none of.
    const saysSo = others.length > 0 && l.none > middle(others.map((o) => o.none));
    const many = middle(others.map((o) => ownOf(o).length));
    const state =
      saysSo && own.length < Math.max(1, many) ? (own.length * 2 < many || !own.length ? "nothing" : "unclear")
      : own.length || (typical && products.length >= typical) ? "products"
      // Nothing of its own, not even a link: not a listing of smaller ones,
      // nor of posts. A small shop's others may show all that it does.
      : typical && whole && !isParent && [...l.own].every((key) => isSites(key) || above(key)) && (!products.length || isStrip()) ? "nothing"
      : "unclear";
    const reading: Reading = { state, whole, isParent, products: own.length ? own : products };
    readings.set(l, reading);
    return reading;
  };
  const stateOf = (page: KnownPage) => {
    const listing = listings.get(page.key);
    return listing ? readingOf(listing).state : null;
  };
  const productsOf = (page: KnownPage) => (stateOf(page) === "products" ? readingOf(listings.get(page.key)!).products : []);
  const folderOf = (page: KnownPage) => page.key.replace(/\/[^/]*$/, "");
  /** The listings opened under the same address, and whether any had a product on it. None on two: its posts by subject, or its stores. */
  const beside = (page: KnownPage) => {
    const read = [...listings.values()].filter((l) => folderOf(l.page) === folderOf(page));
    return { read, sells: read.some((l) => productsOn(l).length > 0) };
  };
  /** Not where it lists what it sells: two others under the same address were seen whole, and none has a product or a smaller listing. */
  const isElsewhere = (page: KnownPage) => {
    const { read, sells } = beside(page);
    return !sells && read.filter((l) => readingOf(l).whole).length > 1 && !read.some((l) => readingOf(l).isParent);
  };

  // --- Which of them, in turn -----------------------------------------------------
  // The homepage first. What is known may be a blog's posts and no product,
  // and a listing left out of the sitemap is often left out for being empty.
  const until = Date.now() + LISTINGS_MS;
  const offers = nameWords((business?.offerings ?? []).join(", "));
  /** The listings to open next: beside one with products first, beside two without last, and of those of what it says it offers. */
  const unread = () => {
    const rank = (page: KnownPage) => {
      const { read, sells } = beside(page);
      return (sells ? 2 : read.length > 1 ? -2 : 0) + Number(hints([...page.words], offers));
    };
    const left = ofKind("category").filter((p) => !opened.has(p.key) && !isElsewhere(p)).map((page) => ({ page, rank: rank(page) }));
    return [...ofKind("catalogue").slice(0, 1), ...left.sort((a, b) => b.rank - a.rank).map(({ page }) => page)].map((p) => p.url);
  };
  const target = business?.conversionUrl ? absoluteOnSite(business.conversionUrl, domain) : null;
  await readAll(() => [`https://${domain}/`, ...(target && shopPageKind(target) ? [target] : [])], until, LISTINGS);
  // A blog has categories too, and software has product pages: the first few
  // say whether anything is on sale.
  await readAll(unread, until, opened.size + 3);
  if (!priced.size) return null;
  await readAll(unread, until, LISTINGS);
  if (priced.size < MIN_PRODUCTS) return null;

  // --- What it has for a topic ----------------------------------------------------------
  /** The titles and headings of a listing. One that another has too says what the shop is, not what the page is. */
  const titlesOf = (page: KnownPage) => page.titles.filter(({ key }) => titled.get(key)?.size === 1);
  const namesOf = (page: KnownPage): string[][] => [...page.names, ...titlesOf(page).flatMap(({ names }) => names)];
  /**
   * The categories called a product, and nothing the topic does not say:
   * "Knife care" is not where the knives are. The closest of each sort only,
   * "Essential oils" before "Oils", the plainest address first.
   */
  const called = ({ words, name }: AskedProduct, planned: readonly string[]): Called => {
    const thing = thingOf(name, input.language);
    const pages = ofKind("category").flatMap((page) => {
      const names = namesOf(page).filter((n) => hints(n, name) && n.every((w) => /^\d+$/.test(w) || planned.some((p) => sameWord(p, w))))
        .map((n) => ({ page, lacks: name.filter((w) => !says(n, [w])), far: distance(n, name) }));
      return names.sort((a, b) => a.lacks.length - b.lacks.length || a.far - b.far).slice(0, 1);
    }).sort((a, b) => a.lacks.length - b.lacks.length || a.far - b.far || a.page.url.length - b.page.url.length);
    type Named = (typeof pages)[number];
    const closest = (of: (p: Named) => boolean) => pages.filter(of).filter((p, _, [first]) => p.lacks.length === first.lacks.length && p.far === first.far);
    const isThing = ({ lacks }: Named) => thing !== null && !lacks.includes(thing);
    /** What the search says besides what the thing is. */
    const said = words.filter((w) => w !== thing);
    const hasSaid = ({ lacks }: Named) => said.every((w) => !lacks.includes(w));
    return {
      own: closest((p) => !p.lacks.length || (isThing(p) && hasSaid(p))).map(({ page }) => page),
      kind: closest(isThing).map(({ page }) => page),
      near: said.length ? closest((p) => hasSaid(p) && !isThing(p)) : [],
    };
  };
  /**
   * What a topic is about: the thing on offer its search names, or any of
   * those on offer when it names none ("how to sleep better", for "magnesium
   * for sleep"). `purpose`: what they are for, when the search names that.
   * `unsure`: the search names something the offering may only be for.
   */
  const aboutOf = ({ query, offering }: AskedTopic) => {
    const planned = [...nameWords(query), ...nameWords(offering)];
    const { items, asides, either } = offered(offering);
    const named = productAsked(query, items);
    const purpose = named ? null : productAsked(query, [...asides, ...either]);
    const unsure = Boolean(purpose) && either.some((name) => says(purpose!.name, name) && says(name, purpose!.name));
    const products = named ? [named] : unsure ? [purpose!] : items.map((name) => ({ words: name, name }));
    return { named: Boolean(named), products, purpose: unsure ? null : purpose, unsure, planned };
  };
  const categoriesRead = () => [...listings.values()].filter((l) => kindOf(l.page) === "category" && readingOf(l).state === "products");
  /**
   * A product of another kind with this one's name in it: a "diffuser oil" is
   * on "Oils", so it is an oil, and what is on "Socks in wool" are socks.
   */
  const isOther = (p: KnownPage, { words }: AskedProduct, planned: readonly string[]) =>
    categoriesRead().some((l) => {
      if (!readingOf(l).products.includes(p)) return false;
      const things = [...addressTexts(l.page.url), ...l.page.texts].flatMap((text) => offered(text).items);
      return !things.some((thing) => says(thing, words)) && things.flat().some((w) => !planned.some((x) => sameWord(x, w)) && p.names.some((n) => says(n, [w])));
    });
  /** The category that lists most of a product, by the names of what is on it: "creatine", on "Sports nutrition". */
  const listing = (product: AskedProduct, planned: readonly string[]): KnownPage | null =>
    categoriesRead()
      .map((l) => ({ page: l.page, n: readingOf(l).products.filter((p) => says([...p.words], product.words) && says([...p.words, ...l.page.words], product.name) && !isOther(p, product, planned)).length }))
      .filter(({ n }) => n > 0)
      .sort((a, b) => b.n - a.n)[0]?.page ?? null;
  /** The product pages whose words name all of this, the plainest address first. */
  const productsNamed = (name: readonly string[]) => ofKind("product").filter((p) => says([...p.words], name)).sort((a, b) => a.url.length - b.url.length);
  /** Where products named this are: the page of the only one, or the page of everything when it shows one of several. */
  const pageOf = (product: AskedProduct, planned: readonly string[]): KnownPage | null => {
    const [first, ...more] = productsNamed(product.name).filter((p) => (there.has(p.key) || priced.has(p.key)) && !isOther(p, product, planned));
    const all = more.length ? [...listings.values()].find((l) => l.page.kind === "catalogue" && [first, ...more].some((p) => l.own.has(p.key))) : null;
    return all?.page ?? first ?? null;
  };

  const isFull = (page: KnownPage) => stateOf(page) === "products";
  /** Whether a category is, by its address or a title of its own, of one kind of a product: "Green tea", of teas. Not "Socks in wool", of wool. */
  const isKindOf = (page: KnownPage, name: readonly string[]) => {
    const thing = thingOf(name, input.language);
    return [...addressTexts(page.url), ...titlesOf(page).map(({ text }) => text)].flatMap((text) => offered(text).items)
      .some((n) => says(n, name) && (!thing || sameWord(thing, thingOf(n, input.language)!)));
  };
  /** Where one product is; or its own page, when that is empty. */
  const find = (product: AskedProduct, planned: readonly string[]): { live?: KnownPage; empty?: KnownPage } => {
    const { own, kind, near } = called(product, planned);
    /** Some of what is on it is on the page of the thing too, so that is what they are: "Magnesium", beside "Supplements". */
    const isAmong = (page: KnownPage) => kind.some((k) => productsOf(page).filter((p) => productsOf(k).includes(p)).length >= Math.min(2, productsOf(page).length));
    const full = own.find(isFull) ?? near.find(({ page }) => isFull(page) && isAmong(page))?.page;
    if (full) return { live: full };
    const shown = listing(product, planned) ?? pageOf(product, planned);
    const asksThing = near.some(({ lacks }) => lacks.some((w) => product.words.includes(w)));
    // Its own page, or the one of what the search says of it. Not that one for
    // "how to choose bike lights", when the lights have a page with some on it.
    const [pages, name] = own.length ? [own, product.name] : asksThing && kind.some(isFull) ? [[], []] : [near.map(({ page }) => page), product.words];
    const isEmpty = pages.length > 0 && pages.every((p) => stateOf(p) === "nothing");
    // Its own page is empty and something elsewhere has its name: a "tea
    // towel" may be all there is of tea.
    if (shown) return isEmpty && own.length ? {} : { live: shown };
    if (isEmpty) {
      // Unless they are on a page not seen, or on one of a kind of them:
      // "Green tea", beside an empty "Teas".
      const elsewhere = ofKind("category").some((p) => !stateOf(p) && !isElsewhere(p) && hints([...p.words], product.name))
        || productsNamed(name).some((p) => !opened.has(p.key) && ![...listings.values()].some((l) => l.own.has(p.key)))
        || categoriesRead().some((l) => isKindOf(l.page, name));
      return elsewhere ? {} : { empty: pages[0] };
    }
    const said = (words: readonly string[], but: KnownPage) => [...known.values()].some((p) => p !== but && p.kind && hints([...p.words], words));
    return { live: own.length || asksThing ? undefined : near.find(({ page, lacks }) => isFull(page) && !said(lacks, page))?.page };
  };

  const judge = (topic: AskedTopic): OnSale => {
    const { named, products, purpose, unsure, planned } = aboutOf(topic);
    const found = products.map((p) => find(p, planned));
    // The page of what they are for, "Sleep", may have several of them on it.
    // "Carpets" has no vacuum cleaner.
    const forIt = purpose ? called(purpose, planned).own.find(isFull) : undefined;
    const hasOne = forIt && products.length > 1 && products.some(({ name }) => productsOf(forIt).some((p) => says([...p.words], name)));
    const live = hasOne ? forIt : found.find((f) => f.live)?.live ?? forIt;
    if (live) return { state: "live", url: live.url };
    if (unsure || !found.length) return { state: "unknown" };
    if (found.every((f) => f.empty)) return { state: "empty", url: found[0].empty!.url };
    if (!named) return { state: "unknown" };
    // Part of the name on any page ("Running", for running shoes) or in the
    // text of a listing, one not read, or one that goes on: the shop may well
    // have it.
    const { name } = products[0];
    const allRead = ofKind("category").every((p) => isElsewhere(p) || (listings.has(p.key) && readingOf(listings.get(p.key)!).whole));
    const mayHave = !allRead || [...listings.values()].some((l) => l.more) || [...known.values()].some((p) => mayName([...p.words], name)) || [...listings.values()].some((l) => mayName(l.said, name));
    return { state: mayHave ? "unknown" : "missing" };
  };

  /** The pages that may settle a topic: the categories called that, the product called that, the categories called something close. */
  const toOpen = (topic: AskedTopic): string[] => {
    if (judge(topic).state !== "unknown") return [];
    const { products, purpose, planned } = aboutOf(topic);
    const names = products.map((p) => called(p, planned));
    return [...new Set([
      ...names.flatMap((n) => n.own), ...(purpose ? called(purpose, planned).own : []), ...names.flatMap((n) => [...n.near.map(({ page }) => page), ...n.kind]),
      ...products.flatMap((p) => productsNamed(p.name).slice(0, 2)), ...ofKind("category").filter((p) => products.some(({ name }) => hints([...p.words], name))),
    ])].filter((p) => !opened.has(p.key)).slice(0, 2).map((p) => p.url);
  };

  return {
    has: async (topics) => {
      const until = Date.now() + FOR_TOPICS_MS;
      const first = topics.flatMap(toOpen);
      await readAll(() => first, until, PAGES);
      // A product the search names, still not found: it may be on a listing not looked at.
      if (topics.some((t) => aboutOf(t).named && judge(t).state === "unknown")) await readAll(unread, until, PAGES);
      return new Map(topics.map((t) => [t.query, judge(t)]));
    },
  };
}
