import { afterEach, describe, expect, it, vi } from "vitest";
import { refusing, resetHostCircuit } from "@/lib/audit/host-circuit";
import { readShopStock, type OnSale, type ShopInput } from "../shop-stock";
import type { SiteUrlCheck } from "../observed-facts";

// A shop's first article was about products its homepage names and its page
// for them does not show. Everything here is invented.

const S = "https://fern-finch.example";
const link = (path: string, text: string) => `<a href="${path}">${text}</a>`;
const nav = (...links: string[]) => `<nav>${links.join("")}</nav>`;
const MENU = nav(link("/shop/teas", "Teas"), link("/shop/candles", "Candles"), link("/shop/diffusers", "Diffusers"), link("/shop/wellness", "Everyday wellness"));
const card = (name: string) => `${link(`/product/${name.toLowerCase().replace(/ /g, "-")}`, name)}<span>6,50</span> <span>€</span>`;
/** Two favourites every page repeats inside its own content, as shops do. */
const FAVOURITES = card("Oat soap") + card("Tin mug");
const page = (title: string, products: string[], extra = "") =>
  `<html><head><title>${title} | Fern & Finch</title></head><body>${MENU}<main><h1>Fern & Finch</h1>${products.map(card).join("")}${extra}${FAVOURITES}</main></body></html>`;

const TEAS = ["Green tea sencha", "Black tea assam", "Chamomile flowers", "Rooibos tea", "White tea", "Mint tea", "Oolong tea", "Earl grey tea"];
const CANDLES = ["Soy candle fig", "Soy candle cedar", "Beeswax candle", "Soy candle rain", "Pillar candle", "Tealight candles", "Soy candle pine", "Dinner candles"];
const WELLNESS = ["Magnesium tablets", "Magnesium flakes", "Heat pack", "Foot balm", "Hand cream", "Sleep mask", "Lip balm", "Body brush"];
const SITE: Record<string, string> = {
  "/": page("Teas, candles and wool blankets", []),
  "/shop": page("Shop all", [...TEAS.slice(0, 3), ...CANDLES.slice(0, 3), ...WELLNESS.slice(0, 2)]),
  "/shop/teas": page("Teas", TEAS),
  "/shop/candles": page("Candles", CANDLES),
  "/shop/diffusers": page("Diffusers", []),
  "/shop/wellness": page("Everyday wellness", WELLNESS),
};
/** The same shop without one of its pages. */
const without = (path: string) => Object.fromEntries(Object.entries(SITE).filter(([p]) => p !== path));
/** The same shop with more categories in its menu. */
const plus = (more: Record<string, [title: string, products: string[]]>, site = SITE) => {
  const menu = MENU.replace("</nav>", `${Object.entries(more).map(([path, [title]]) => link(path, title)).join("")}</nav>`);
  const pages = { ...site, ...Object.fromEntries(Object.entries(more).map(([path, [title, products]]) => [path, page(title, products)])) };
  return Object.fromEntries(Object.entries(pages).map(([path, html]) => [path, html.replace(MENU, menu)]));
};
/** Eight of a kind. */
const eight = (name: string) => ["amber", "blue", "cedar", "dawn", "ember", "fern", "grey", "hazel"].map((kind) => `${name} ${kind}`);
/** What the crawl and the sitemap know: products, and not the empty category. */
const KNOWN = ["/shop", "/shop/teas", "/product/green-tea-sencha", "/product/soy-candle-fig", "/product/linen-apron", "/blog/how-we-pack"].map((p) => ({ url: S + p, title: null, h1: null }));

function shop(site: Record<string, string>, over: Partial<ShopInput> = {}) {
  const open = vi.fn(async (url: string, _timeoutMs: number): Promise<SiteUrlCheck> => {
    const { pathname, search } = new URL(url);
    const html = site[pathname.replace(/(.)\/$/, "$1") + search];
    return html === undefined ? { state: "dead", url, status: 404, reason: "HTTP 404" } : { state: "verified", url, status: 200, html };
  });
  return { open, read: () => readShopStock({ domain: "fern-finch.example", business: { name: "Fern & Finch", offerings: ["Teas", "Candles", "Diffusers"], conversionUrl: `${S}/shop` }, pages: KNOWN, language: "en", open, ...over }) };
}
const ask = async (stock: Awaited<ReturnType<typeof readShopStock>>, query: string, offering: string): Promise<OnSale | undefined> => (await stock!.has([{ query, offering }])).get(query);

afterEach(resetHostCircuit);

describe("what a shop has on sale", () => {
  it("finds the page with the products a topic is about, and the one with nothing on it", async () => {
    const { read, open } = shop(SITE);
    const stock = await read();
    expect(await ask(stock, "how to store loose leaf tea", "a tea catalogue with free delivery")).toEqual({ state: "live", url: `${S}/shop/teas` });
    // In the menu and in no sitemap; it shows only what every page repeats.
    expect(await ask(stock, "how to clean a diffuser", "diffusers, with personal advice")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    // On a page whose name does not say so.
    expect(await ask(stock, "is magnesium good before bed", "magnesium tablets and flakes")).toEqual({ state: "live", url: `${S}/shop/wellness` });
    // Every listing once, and nothing more for topics they answer.
    expect(open.mock.calls.map(([url]) => new URL(url).pathname).sort()).toEqual(["/", "/shop", "/shop/candles", "/shop/diffusers", "/shop/teas", "/shop/wellness"]);
  });

  it("believes an address before a link that mentions the product on its way to another page", async () => {
    const promoted = { ...SITE, "/": page("Teas and candles", [], link("/shop/teas", "Teas to have beside your diffuser")) };
    expect(await ask(await shop(promoted).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
  });

  it("does not take a page of something else about the product for the product's", async () => {
    // Pages for its care, and posts filed under its name. Neither sells one.
    const beside = {
      ...without("/shop/diffusers"),
      "/": page("Teas and candles", [], link("/shop/diffuser-care", "Diffuser care") + link("/category/diffusers", "Diffusers")),
      "/shop/diffuser-care": page("Diffuser care", ["Cotton swabs", "Cleaning vinegar", "Spare reeds"]),
      "/category/diffusers": page("Diffusers", [], link("/blog/where-to-put-one", "Where to put one") + link("/blog/how-we-pack", "How we pack them")),
    };
    expect(await ask(await shop(beside).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
  });

  it("does not take a heading every listing has for the name of one", async () => {
    const shared = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replace("<h1>Fern & Finch</h1>", "<h1>Our teas, candles and diffusers</h1>")]));
    expect(await ask(await shop(shared).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
  });

  it("knows the groups of a shop that keeps them in the query", async () => {
    const groups = { "/": page("Teas and candles", []), "/shop": page("Shop all", [...TEAS, ...CANDLES]), "/shop?group=teas": page("Shop", TEAS), "/shop?group=candles": page("Shop", CANDLES), "/shop?group=diffusers": page("Shop", []) };
    const menu = nav(...["teas", "candles", "diffusers"].map((g) => link(`/shop?group=${g}`, g)));
    const byQuery = Object.fromEntries(Object.entries(groups).map(([path, html]) => [path, html.replace(MENU, menu)]));
    const stock = await shop(byQuery, { pages: [] }).read();
    expect(await ask(stock, "how to store loose leaf tea", "teas")).toEqual({ state: "live", url: `${S}/shop?group=teas` });
    expect(await ask(stock, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop?group=diffusers` });
  });

  it("says a product no page of the shop is about is missing, unless a page half says it", async () => {
    const stock = await shop({ ...SITE, "/": page("A shop for slow evenings", []) }).read();
    expect(await ask(stock, "how to wash a wool blanket", "wool blankets")).toEqual({ state: "missing" });
    // "Candles" is a listing; which candles, its page does not say.
    expect(await ask(stock, "how long do coconut candles burn", "coconut candles")).toEqual({ state: "unknown" });
    // The homepage calls itself a shop for them.
    expect(await ask(await shop(SITE).read(), "how to wash a wool blanket", "wool blankets")).toEqual({ state: "unknown" });
  });

  it("goes by the offering when the search names nothing it sells, and claims nothing when neither does", async () => {
    const stock = await shop(SITE).read();
    expect(await ask(stock, "is creatine safe", "the everyday wellness range")).toEqual({ state: "live", url: `${S}/shop/wellness` });
    expect(await ask(stock, "how to make a room smell fresh", "diffusers with personal advice")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    // One of the things it names is there.
    expect(await ask(stock, "how to make a room smell fresh", "diffusers and candles")).toEqual({ state: "live", url: `${S}/shop/candles` });
    expect(await ask(stock, "how to sleep better", "advice for slow evenings")).toEqual({ state: "unknown" });
  });

  it("opens a product known only from the sitemap before calling it live", async () => {
    const apron = { query: "how to iron a linen apron", offering: "linen aprons" };
    const there = shop({ ...SITE, "/product/linen-apron": page("Linen apron", [], "<p>€30</p>") });
    expect(await ask(await there.read(), apron.query, apron.offering)).toEqual({ state: "live", url: `${S}/product/linen-apron` });
    // It answers, and has no price of its own: a group with nothing in it, on a shop that keeps its groups under /product.
    const group = shop({ ...SITE, "/product/linen-apron": page("Linen apron", []) });
    expect(await ask(await group.read(), apron.query, apron.offering)).toEqual({ state: "unknown" });
    const gone = shop(SITE);
    expect(await ask(await gone.read(), apron.query, apron.offering)).toEqual({ state: "missing" });
    expect(gone.open).toHaveBeenCalledWith(`${S}/product/linen-apron`, expect.any(Number));
  });

  it("does not call a listing empty when it could not be read as one", async () => {
    // Its categories are drawn by a script: no product in their HTML.
    const scripted = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, path.startsWith("/shop/") ? `<html><head><title>${path}</title></head><body>${MENU}<div id="app"></div></body></html>` : html]));
    expect(await ask(await shop(scripted).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // Leads to smaller listings instead of showing products.
    const parent = { ...SITE, "/shop/diffusers": page("Diffusers", [], link("/shop/diffusers/reed", "Reed diffusers") + link("/shop/diffusers/electric", "Electric diffusers")) };
    expect(await ask(await shop(parent).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // Cut short before its products, if it has any.
    const { open } = shop(SITE);
    const cut = shop(SITE, { open: async (url, ms) => { const read = await open(url, ms); return url.endsWith("/diffusers") && read.state === "verified" ? { ...read, cut: true } : read; } });
    expect(await ask(await cut.read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // Refused, for now.
    const refused = shop(SITE, { open: async (url, ms) => (url.endsWith("/diffusers") ? { state: "unverified", url, status: 429, reason: "HTTP 429" } : open(url, ms)) });
    expect(await ask(await refused.read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // Its own page is empty, and one called something close did not answer.
    const close = shop(plus({ "/shop/aroma-diffusers": ["Aroma diffusers", eight("Oak diffuser")] }));
    const silent = shop(SITE, { open: async (url, ms) => (url.endsWith("/aroma-diffusers") ? { state: "unverified", url, status: null, reason: "timed out" } : close.open(url, ms)) });
    expect(await ask(await silent.read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // Not there at all: a link to it is no page.
    expect(await ask(await shop(without("/shop/diffusers")).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "missing" });
  });

  it("opens a category beside ones that only lead to smaller listings", async () => {
    const menu = nav(...["kitchen", "home", "bath", "outdoor"].map((c) => link(`/shop/${c}`, c)));
    const parent = (title: string, path: string, text: string) => page(title, [], link(path, text)).replace(FAVOURITES, "");
    const pages = {
      "/": page("A shop for slow evenings", []),
      "/shop/kitchen": parent("Kitchen", "/shop/kitchen/pans", "Pans"), "/shop/kitchen/pans": page("Pans", eight("Tin pan")),
      "/shop/home": parent("Home", "/shop/home/rugs", "Rugs"), "/shop/home/rugs": page("Rugs", eight("Wool rug")),
      "/shop/bath": parent("Bath", "/shop/bath/towels", "Towels"), "/shop/bath/towels": page("Towels", eight("Linen towel")),
      "/shop/outdoor": page("Outdoor", eight("Rope hammock")),
    };
    const site = Object.fromEntries(Object.entries(pages).map(([path, html]) => [path, html.replace(MENU, menu)]));
    const stock = await shop(site, { business: null, pages: [] }).read();
    expect(await ask(stock, "how to hang a hammock", "rope hammocks")).toEqual({ state: "live", url: `${S}/shop/outdoor` });
  });

  it("does not take the shop's own name for a product", async () => {
    const named = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replaceAll("Fern & Finch", "Diffuser House")]));
    const business = { name: "Diffuser House", offerings: [], conversionUrl: null };
    expect(await ask(await shop(named, { business }).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    // Nor from the title of something else it sells, or from a link to it. A
    // shop of that name without a page for them may still have them.
    delete named["/shop/diffusers"];
    const pages = [{ url: `${S}/product/linen-apron`, title: "Linen apron | Diffuser House" }];
    named["/shop/wellness"] = named["/shop/wellness"].replace("</main>", `${link("/product/oak-stool", "Oak stool | Diffuser House")}<p>€50</p></main>`);
    for (const [path, name] of [["/product/linen-apron", "Linen apron"], ["/product/oak-stool", "Oak stool"]]) named[path] = page(name, [], "<p>€50</p>").replaceAll("Fern & Finch", "Diffuser House");
    expect(await ask(await shop(named, { business, pages }).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
  });

  it("finds the shop from its homepage when only its posts are known", async () => {
    const stock = await shop(SITE, { business: null, pages: ["/blog/how-we-pack", "/blog/a-slow-evening"].map((p) => ({ url: S + p })) }).read();
    expect(await ask(stock, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
  });

  it("does not take what a product is for as the product", async () => {
    const site = plus({ "/shop/magnesium": ["Magnesium", eight("Magnesium tablets")] });
    const stock = await shop(site).read();
    const magnesium = { state: "live", url: `${S}/shop/magnesium` };
    expect(await ask(stock, "how to sleep better naturally", "magnesium for sleep")).toEqual(magnesium);
    expect(await ask(stock, "magnesium for sleep", "sleep supplements: magnesium, melatonin")).toEqual(magnesium);
    // Whether "Magnesium" is where its supplements are, its name does not say; that nothing is, it does not either.
    expect(await ask(stock, "how to sleep better naturally", "magnesium supplements for sleep")).toEqual({ state: "unknown" });
    // The page of what they are for is the one for several things, and for one it has no page of.
    const sleep = await shop(plus({ "/shop/magnesium": ["Magnesium", eight("Magnesium tablets")], "/shop/sleep": ["Sleep", eight("Pillow")] })).read();
    expect(await ask(sleep, "how to sleep better naturally", "magnesium for sleep")).toEqual(magnesium);
    expect(await ask(sleep, "how to sleep better naturally", "magnesium and pillows for sleep")).toEqual({ state: "live", url: `${S}/shop/sleep` });
    expect(await ask(sleep, "how to sleep better naturally", "weighted blankets for sleep")).toEqual({ state: "live", url: `${S}/shop/sleep` });
  });

  it("goes to the page called that, not to one called something close", async () => {
    const at = (path: string) => ({ state: "live", url: S + path });
    const both = await shop(plus({ "/shop/planters": ["Planters", eight("Clay planter")], "/shop/plants": ["Plants", eight("Potted plant")] })).read();
    expect(await ask(both, "how to drill holes in planters", "planters")).toEqual(at("/shop/planters"));
    expect(await ask(both, "how often to water plants", "plants")).toEqual(at("/shop/plants"));
    // Its own page is empty: the other's products are not it.
    const empty = await shop(plus({ "/shop/planters": ["Planters", []], "/shop/plants": ["Plants", eight("Potted plant")] })).read();
    expect(await ask(empty, "how to drill holes in planters", "planters")).toEqual({ state: "empty", url: `${S}/shop/planters` });
    // Nor to a wider one, when it has the narrower.
    const oils = await shop(plus({ "/shop/essential-oils": ["Essential oils", []], "/shop/oils": ["Oils", eight("Olive oil")] })).read();
    expect(await ask(oils, "how to store oils", "essential oils")).toEqual({ state: "empty", url: `${S}/shop/essential-oils` });
    // A letter or a number is part of the name.
    const vitamins = await shop(plus({ "/shop/vitamin-c": ["Vitamin C", eight("Vitamin C tablets")], "/shop/omega-3": ["Omega 3", []], "/shop/omega-6": ["Omega 6", eight("Omega 6 oil")] })).read();
    expect(await ask(vitamins, "is vitamin c safe", "vitamin C")).toEqual(at("/shop/vitamin-c"));
    expect(await ask(vitamins, "is vitamin d safe", "vitamin D")).toEqual({ state: "unknown" });
    expect(await ask(vitamins, "is omega 3 good before bed", "omega 3")).toEqual({ state: "empty", url: `${S}/shop/omega-3` });
    // Two forms of one word are one name.
    const soaps = await shop(plus({ "/shop/saboes": ["Sabões", eight("Sabão")] })).read();
    expect(await ask(soaps, "como guardar sabão", "sabão artesanal")).toEqual(at("/shop/saboes"));
  });

  it("does not take another kind of thing with the product's name in it for the product", async () => {
    // An oil for a diffuser, and socks made of wool.
    const site = plus({ "/shop/oils": ["Oils", eight("Diffuser oil")], "/shop/laine": ["Laine", []], "/shop/chaussettes-en-laine": ["Chaussettes en laine", eight("Chaussettes laine")] });
    const stock = await shop(site).read();
    expect(await ask(stock, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    expect(await ask(stock, "comment laver la laine", "laine")).toEqual({ state: "empty", url: `${S}/shop/laine` });
    // On a page whose name does not say what they are, they may be it.
    const kitchen = plus({ "/shop/kitchen": ["Kitchen", ["Diffuser towel", ...eight("Tin pan")]] });
    expect(await ask(await shop(kitchen).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // A narrower name is of the same kind.
    const reeds = plus({ "/shop/reed-diffusers": ["Reed diffusers", eight("Reed diffuser")] }, without("/shop/diffusers"));
    expect(await ask(await shop(reeds).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "live", url: `${S}/shop/reed-diffusers` });
  });

  it("says a product is missing only when every listing was read", async () => {
    const wool = ["how to wash a wool blanket", "wool blankets"] as const;
    const site = { ...SITE, "/": page("A shop for slow evenings", []) };
    const { open } = shop(site);
    const answers = (path: string, change: (read: Extract<SiteUrlCheck, { state: "verified" }>) => SiteUrlCheck) =>
      shop(site, { open: async (url, ms) => { const read = await open(url, ms); return url === S + path && read.state === "verified" ? change(read) : read; } }).read();
    expect(await ask(await answers("/shop/wellness", (read) => read), ...wool)).toEqual({ state: "missing" });
    // It did not answer in time, it was cut, and it sent a bot check.
    expect(await ask(await answers("/shop/wellness", ({ url }) => ({ state: "unverified", url, status: null, reason: "timed out" })), ...wool)).toEqual({ state: "unknown" });
    expect(await ask(await answers("/shop/wellness", (read) => ({ ...read, cut: true })), ...wool)).toEqual({ state: "unknown" });
    expect(await ask(await answers("/shop/wellness", (read) => ({ ...read, html: "<html><head><title>One moment</title></head><body></body></html>" })), ...wool)).toEqual({ state: "unknown" });
    // It goes on, on a second page; and it says that it has some, or did.
    for (const more of [`<nav>${link("/shop/wellness?page=2", "2")}</nav>`, "<p>Goes well with our blankets.</p>"]) {
      expect(await ask(await shop({ ...site, "/shop/wellness": page("Everyday wellness", WELLNESS, more) }).read(), ...wool), more).toEqual({ state: "unknown" });
    }
  });

  it("looks for a product on the listings it had not opened, before it says anything", async () => {
    const ranges = (n: number): Record<string, [string, string[]]> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/shop/range-${String.fromCharCode(97 + i)}`, [`Range ${String.fromCharCode(97 + i)}`, eight(`Tin ${i}`)]]));
    const creatine = ["is creatine safe", "creatine"] as const;
    const few = shop(plus({ ...ranges(10), "/shop/sports": ["Sports nutrition", ["Creatine powder", ...WELLNESS]] }));
    expect(await ask(await few.read(), ...creatine)).toEqual({ state: "live", url: `${S}/shop/sports` });
    expect(few.open.mock.calls.length).toBeLessThanOrEqual(20);
    // More of them than it opens.
    const many = shop(plus({ ...ranges(24), "/shop/sports": ["Sports nutrition", ["Creatine powder", ...WELLNESS]] }));
    expect(await ask(await many.read(), ...creatine)).toEqual({ state: "unknown" });
  });

  it("does not call a page empty that was not served", async () => {
    const diffuser = ["how to clean a diffuser", "diffusers"] as const;
    for (const html of ["", "<html><head><title>Just a moment</title></head><body>Checking your browser</body></html>", page("Diffusers", [], `<div id="finder"></div><script src="/apps/finder.js"></script>`)]) {
      expect(await ask(await shop({ ...SITE, "/shop/diffusers": html }).read(), ...diffuser), html).toEqual({ state: "unknown" });
    }
    // A listing of smaller ones, which a widget repeats on every listing.
    const reeds = link("/shop/diffusers/reed", "Reed diffusers");
    const parent = Object.fromEntries(Object.entries({ ...SITE, "/shop/diffusers/reed": page("Reed", eight("Glass bottle")) }).map(([path, html]) => [path, html.replace("</main>", `${reeds}</main>`)]));
    expect(await ask(await shop(parent).read(), ...diffuser)).toEqual({ state: "unknown" });
  });

  it("calls a page empty for all that shops put on one", async () => {
    const diffuser = ["how to clean a diffuser", "diffusers"] as const;
    const empty = { state: "empty", url: `${S}/shop/diffusers` };
    const news = `<html><body>${MENU}<main><h1>News</h1>${link("/blog/how-we-pack", "How we pack")}</main></body></html>`;
    // The favourites over the listing, not under it.
    const over = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replace(FAVOURITES, "").replace("<main>", `<main>${FAVOURITES}`)]));
    expect(await ask(await shop(over).read(), ...diffuser)).toEqual(empty);
    // A way back; and favourites on every listing but the blog's.
    expect(await ask(await shop({ ...SITE, "/shop/diffusers": page("Diffusers", [], link("/shop", "Continue shopping") + link("/", "Home")) }).read(), ...diffuser)).toEqual(empty);
    expect(await ask(await shop({ ...SITE, "/category/news": news }, { pages: [...KNOWN, { url: `${S}/category/news` }] }).read(), ...diffuser)).toEqual(empty);
    // Suggestions only it has, under the words for nothing.
    const none = "<p>No products were found matching your selection.</p>";
    const suggests = { ...SITE, "/shop/diffusers": page("Diffusers", ["Wool throw", "Linen towel", "Bath salts"], none) };
    expect(await ask(await shop(suggests).read(), ...diffuser)).toEqual(empty);
    // Words that every page has, for its basket or in a template, say nothing.
    const everywhere = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replace("</main>", "<p>No products in the basket.</p></main>")]));
    const stock = await shop(everywhere).read();
    expect(await ask(stock, ...diffuser)).toEqual(empty);
    expect(await ask(stock, "how to store loose leaf tea", "teas")).toEqual({ state: "live", url: `${S}/shop/teas` });
    // Nor when the page has fewer products than the others.
    const few = { ...SITE, "/shop/diffusers": page("Diffusers", ["Reed diffuser", "Oak diffuser", "Clay diffuser"]) };
    const searched = Object.fromEntries(Object.entries(few).map(([path, html]) => [path, html.replace("</main>", `${none}</main>`)]));
    expect(await ask(await shop(searched).read(), ...diffuser)).toEqual({ ...empty, state: "live" });
  });

  it("does not call a full page empty for what its text or a filter has none of", async () => {
    const candles = { state: "live", url: `${S}/shop/candles` };
    for (const none of [
      `<span class="visually-hidden">Out of stock (0 products)</span>`, "<p>No products in this range contain palm oil.</p>", `<div class="none" hidden><p>No products match your filters.</p></div>`,
      // Even when it says just that, of something.
      "<p>No products found</p>",
    ]) expect(await ask(await shop({ ...SITE, "/shop/candles": page("Candles", CANDLES, none) }).read(), "how to trim a candle wick", "candles"), none).toEqual(candles);
    // Fewer than the others show, and not few: it could be either.
    const some = { ...SITE, "/shop/diffusers": page("Diffusers", ["Wool throw", "Linen towel", "Bath salts", "Oak stool", "Clay bowl", "Tin tray"], "<p>No products found</p>") };
    expect(await ask(await shop(some).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
  });

  it("says nothing about products that every listing of a small shop has", async () => {
    const few = ["Amber fig", "Sea salt", "Cedar rain"];
    const listings: Record<string, string[]> = { "/shop": [...few, "Neroli", "Vetiver", "Basil"], "/shop/candles": few, "/shop/new-in": [...few, "Neroli", "Vetiver"], "/shop/sale": [...few, "Basil"] };
    const menu = nav(...Object.keys(listings).map((path) => link(path, path.split("/").at(-1)!)));
    const site = Object.fromEntries(Object.entries({ "/": [], ...listings }).map(([path, products]) => [path, page(path.split("/").at(-1)!, products).replace(MENU, menu).replace(FAVOURITES, "")]));
    const read = (pages: Record<string, string>) => shop(pages, { business: null, pages: [] }).read();
    expect(await ask(await read(site), "how to trim a candle wick", "candles")).toEqual({ state: "unknown" });
    // Among many others, each time somewhere else.
    const soaps = eight("Oat soap");
    const among = (at: number) => [...soaps.slice(0, at), ...few, ...soaps.slice(at)].map(card).join("");
    const larger = Object.fromEntries(Object.entries(site).map(([path, html], i) => [path, path === "/" || path === "/shop/candles" ? html : html.replace(/(<\/h1>)[\s\S]*(<\/main>)/, `$1${among(i)}$2`)]));
    expect(await ask(await read(larger), "how to trim a candle wick", "candles")).toEqual({ state: "unknown" });
  });

  it("does not call the page empty when what it is for has other pages", async () => {
    // Its kinds have their own; the way to a kind of thing made of it is none.
    const kinds = await shop(plus({ "/shop/green-tea": ["Green tea", eight("Sencha")], "/shop/tea-towels": ["Tea towels", eight("Linen towel")] }, { ...SITE, "/shop/teas": page("Teas", []) })).read();
    expect(await ask(kinds, "how to store loose leaf tea", "teas")).toEqual({ state: "unknown" });
    const towels = await shop(plus({ "/shop/diffuser-oils": ["Diffuser oils", eight("Cedar oil")] })).read();
    expect(await ask(towels, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    // A product known from the sitemap, on none of its listings.
    const sold = shop({ ...SITE, "/product/reed-diffuser": page("Reed diffuser", [], "<p>€20</p>") }, { pages: [...KNOWN, { url: `${S}/product/reed-diffuser` }] });
    expect(await ask(await sold.read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    // The page of what they are for is empty, and theirs is called something else.
    const sleep = await shop(plus({ "/shop/sleep": ["Sleep", []] })).read();
    expect(await ask(sleep, "how to sleep better naturally", "herbal teas for sleep")).toEqual({ state: "unknown" });
  });

  it("goes past the categories that only lead to smaller ones", async () => {
    const at = (path: string) => `/product-category/${path}`;
    const menu = nav(link(at("drinks/"), "Drinks"), link(at("home/"), "Home"), link(at("sports/"), "Sports"), link(at("gifts/"), "Gifts"), link("/shop", "Shop"));
    const tile = (path: string, name: string) => `<li class="product-category">${link(at(path), `${name} (4)`)}</li>`;
    const site = Object.fromEntries(Object.entries({
      "/": page("Good things", []), "/shop": page("Shop", [...TEAS, ...CANDLES]),
      [at("drinks")]: page("Drinks", [], tile("drinks/teas/", "Teas")), [at("home")]: page("Home", [], tile("home/candles/", "Candles")),
      [at("sports")]: page("Sports", ["Creatine 300g", "Whey 1kg", "Electrolytes"]), [at("gifts")]: page("Gifts", ["Gift card"]),
    }).map(([path, html]) => [path, html.replace(MENU, menu).replace(FAVOURITES, "")]));
    expect(await ask(await shop(site, { business: null, pages: [] }).read(), "is creatine safe", "creatine")).toEqual({ state: "live", url: `${S}${at("sports")}/` });
  });

  it("goes to the thing, not to what it is for or made of", async () => {
    const at = (path: string) => ({ state: "live", url: `${S}/shop/${path}` });
    const site = plus({
      "/shop/carpets": ["Carpets", eight("Wool carpet")], "/shop/cleaning-products": ["Cleaning products", ["Carpet cleaner 1L", "Window cleaner", "Oven cleaner"]],
      "/shop/plants": ["Plants", eight("Monstera")], "/shop/pots-and-planters": ["Pots and planters", eight("Terracotta pot")],
      "/shop/dogs": ["Dogs", eight("Lead")], "/shop/calming-beds": ["Calming beds", eight("Donut bed")],
      "/shop/t-shirts": ["T-shirts", eight("White tee")], "/shop/organic": ["Organic", eight("Tote bag")],
    });
    const stock = await shop(site).read();
    expect(await ask(stock, "how to clean a carpet", "carpet cleaner")).toEqual(at("cleaning-products"));
    // Not on the plants. That its pots are for plants, the shop does not say here.
    expect(await ask(stock, "when to repot a plant", "plant pots")).toEqual({ state: "unknown" });
    const pots = { ...site, "/shop/pots-and-planters": site["/shop/pots-and-planters"].replaceAll("Terracotta pot amber", "Plant pot amber") };
    expect(await ask(await shop(pots).read(), "when to repot a plant", "plant pots")).toEqual(at("pots-and-planters"));
    expect(await ask(stock, "how to calm an anxious dog", "calming beds for dogs")).toEqual(at("calming-beds"));
    // It is the thing, of a kind that has a page too.
    expect(await ask(stock, "how to wash a t-shirt", "organic cotton t-shirts")).toEqual(at("t-shirts"));
    // Nothing else is called "supplements", so what the search says is what they are; "covers" are somewhere else.
    expect(await ask(await shop(plus({ "/shop/magnesium": ["Magnesium", eight("Glycinate")] })).read(), "is magnesium good before bed", "magnesium supplements")).toEqual(at("magnesium"));
    const covers = plus({ "/shop/sofas": ["Sofas", eight("Corner sofa")], "/shop/covers-and-throws": ["Covers and throws", eight("Knitted throw")] });
    expect(await ask(await shop(covers, { language: null }).read(), "how to clean a sofa", "sofa covers")).toEqual({ state: "unknown" });
  });

  it("goes to the page of just that before the general one, when it can tell that they are the same thing", async () => {
    const at = (path: string) => ({ state: "live", url: `${S}/shop/${path}` });
    const dose: [string, string] = ["how much vitamin d per day", "vitamin D supplements"];
    const best: [string, string] = ["best vitamin d supplements for adults", "vitamin D supplements"];
    const general = ["Ashwagandha", "Zinc", "Iron", "Selenium", "Ginseng", "Maca", "Spirulina", "Biotin"];
    const site = (supplements: string[], d: string[]) => shop(plus({ "/shop/supplements": ["Supplements", supplements], "/shop/vitamin-d": ["Vitamin D", d] })).read();
    // Some of what it shows is on the page of supplements too.
    const drops = eight("Vitamin D drops");
    for (const q of [dose, best]) expect(await ask(await site([...general, ...drops.slice(0, 3)], drops), ...q)).toEqual(at("vitamin-d"));
    expect(await ask(await site([...general, "Sun drops amber"], ["Sun drops amber"]), ...dose)).toEqual(at("vitamin-d"));
    // Nothing says so, and the general page has none.
    for (const q of [dose, best]) expect(await ask(await site(general, drops), ...q)).toEqual({ state: "unknown" });
    // Its page is empty, whatever the general one has.
    expect(await ask(await site(general, []), ...dose)).toEqual({ state: "empty", url: `${S}/shop/vitamin-d` });
    // It is on the general one after all.
    expect(await ask(await site([...general, "Vitamin D forte"], []), ...dose)).toEqual(at("supplements"));
    // A shop without any does not have them because it has others.
    expect(await ask(await site(general, drops), "is creatine safe", "creatine supplements")).toEqual({ state: "unknown" });
    // Empty for the search that asks for the supplements too, when they have no page.
    const alone = await shop(plus({ "/shop/vitamin-d": ["Vitamin D", []] })).read();
    expect(await ask(alone, ...best)).toEqual({ state: "empty", url: `${S}/shop/vitamin-d` });
    // One product on both does not make the carpets cleaners.
    const cleaners = await shop(plus({ "/shop/carpets": ["Carpets", [...eight("Wool carpet"), "Foam spray"]], "/shop/cleaners": ["Cleaners", [...eight("Wood soap"), "Foam spray"]] })).read();
    expect(await ask(cleaners, "how to use a carpet cleaner", "carpet cleaners")).toEqual({ state: "unknown" });
    // "Herbal" is not where the tea is, for a search that says no more than tea.
    const herbal = await shop(plus({ "/shop/herbal": ["Herbal", []] }, without("/shop/teas"))).read();
    expect(await ask(herbal, "how to brew tea", "herbal tea")).toEqual({ state: "unknown" });
    // The lights have a page, whatever the one of the bicycles shows.
    const lights = await shop(plus({ "/shop/bikes": ["Bikes", []], "/shop/lights": ["Lights", eight("Front beam")] })).read();
    expect(await ask(lights, "how to choose lights for your bike", "bike lights")).toEqual({ state: "unknown" });
  });

  it("goes to one of the things on offer, not to what they are all for, unless that shows one", async () => {
    const site = { "/shop/carpets": ["Carpets", eight("Wool carpet")], "/shop/vacuum-cleaners": ["Vacuum cleaners", eight("Upright vacuum")] } satisfies Record<string, [string, string[]]>;
    const clean = ["how to clean a carpet", "vacuum cleaners and shampoos for carpets"] as const;
    expect(await ask(await shop(plus(site)).read(), ...clean)).toEqual({ state: "live", url: `${S}/shop/vacuum-cleaners` });
    expect(await ask(await shop(plus({ ...site, "/shop/carpets": ["Carpets", [...eight("Wool carpet"), "Oat shampoo"]] })).read(), ...clean)).toEqual({ state: "live", url: `${S}/shop/carpets` });
    // One thing on offer has a page of its own.
    const salts = eight("Magnesium salt");
    const sleep = await shop(plus({ "/shop/magnesium": ["Magnesium", salts], "/shop/sleep": ["Sleep", [...salts.slice(0, 2), ...eight("Night balm")]] })).read();
    expect(await ask(sleep, "how to sleep better", "magnesium for sleep")).toEqual({ state: "live", url: `${S}/shop/magnesium` });
  });

  it("does not say that a shop lacks what it may only spell another way", async () => {
    const jewelry = ["how to clean silver jewelry", "silver jewelry"] as const;
    expect(await ask(await shop(SITE).read(), ...jewelry)).toEqual({ state: "missing" });
    // On a page of its own, on one that no listing links to, or in what a listing says.
    const post = { url: `${S}/blog/jewellery-care`, title: null, h1: null };
    const said = { ...SITE, "/shop/teas": page("Teas", TEAS, "<p>Our jewellery is on show in the studio.</p>") };
    for (const s of [shop(plus({ "/shop/jewellery": ["Jewellery", eight("Ring")] })), shop(SITE, { pages: [...KNOWN, post] }), shop(said)]) {
      expect(await ask(await s.read(), ...jewelry)).toEqual({ state: "unknown" });
    }
  });

  it("tells two short words with another ending apart, and a vitamin by its letter", async () => {
    const hats = await shop(plus({ "/shop/gorras": ["Gorras", eight("Gorra")], "/shop/gorros": ["Gorros", eight("Gorro")] }), { language: "es" }).read();
    expect(await ask(hats, "cómo lavar un gorro de lana", "gorros")).toEqual({ state: "live", url: `${S}/shop/gorros` });
    const none = await shop(plus({ "/shop/gorras": ["Gorras", eight("Gorra")], "/shop/gorros": ["Gorros", []] }), { language: "es" }).read();
    expect((await ask(none, "cómo lavar un gorro de lana", "gorros"))?.state).toBe("empty");
    const vitamins = await shop(plus({ "/shop/vitamin-c": ["Vitamin C", eight("Vitamin C tablets")], "/shop/vitamin-e": ["Vitamin E", eight("Vitamin E capsules")] })).read();
    expect(await ask(vitamins, "is vitamin e good for skin", "vitamin E capsules")).toEqual({ state: "live", url: `${S}/shop/vitamin-e` });
    // Of two forms, the one it is written with: "zapatas" are footings.
    const shoes = await shop(plus({ "/shop/zapatas": ["Zapatas", eight("Zapata")], "/shop/zapatos": ["Zapatos", eight("Zapato")] }), { language: "es" }).read();
    expect(await ask(shoes, "cómo limpiar unos zapatos de ante", "zapatos")).toEqual({ state: "live", url: `${S}/shop/zapatos` });
  });

  it("does not guess whether the offering ends with what a thing is for or with another thing", async () => {
    const hair = ["how often to use conditioner", "shampoo for dry hair, conditioner and hair masks"] as const;
    const site = (conditioners: string[]) => shop(plus({ "/shop/shampoo": ["Shampoo", eight("Oat shampoo")], "/shop/conditioner": ["Conditioner", conditioners] })).read();
    expect(await ask(await site(eight("Oat conditioner")), ...hair)).toEqual({ state: "live", url: `${S}/shop/conditioner` });
    expect(await ask(await site([]), ...hair)).toEqual({ state: "unknown" });
  });

  it("knows the groups of a shop that keeps them where others keep a product", async () => {
    const under = (name: string) => link(`/products/${name.toLowerCase().replace(/ /g, "-")}`, name.split("/").at(-1)!);
    const goods = (group: string, names: string[]) => names.map((name) => `${under(`${group}/${name}`)}<p>€5</p>`).join("");
    const menu = nav(link("/products", "Products"), under("Teas"), under("Diffusers"), under("Candles"), under("Diffusers/Reed"), under("Diffusers/Electric"));
    const html = (title: string, main: string) => `<html><head><title>${title}</title></head><body>${menu}<main><h1>${title}</h1>${main}</main></body></html>`;
    const site = {
      "/": html("Teas and candles", goods("teas", TEAS.slice(0, 2)) + goods("candles", CANDLES.slice(0, 2))),
      "/products": html("Products", goods("teas", TEAS.slice(0, 3)) + goods("candles", CANDLES.slice(0, 3))),
      "/products/teas": html("Teas", goods("teas", TEAS)),
      "/products/candles": html("Candles", goods("candles", CANDLES)),
      "/products/diffusers": html("Diffusers", ""),
    };
    const stock = await shop(site, { pages: [] }).read();
    expect(await ask(stock, "how to store loose leaf tea", "teas")).toEqual({ state: "live", url: `${S}/products/teas` });
    // Two kinds of them in the menu, neither with a page behind it: gone when asked for, and what is left has nothing on it.
    expect(await ask(stock, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/products/diffusers` });
    // On the page of everything, without a price: a group again, and no product.
    const lone = { ...site, "/products": site["/products"].replace("</main>", `${under("Lamps")}</main>`), "/products/lamps": html("Lamps", "<p>No products found</p>") };
    expect(await ask(await shop(lone, { pages: [] }).read(), "how to clean a lamp", "lamps")).toEqual({ state: "unknown" });
    // Groups and goods side by side: a group is what shows several of them.
    const flat = Object.fromEntries(Object.entries({ ...site, "/": html("Teas and candles", goods("teas", TEAS)), "/products": html("Products", goods("teas", TEAS)) }).map(([path, page]) => [path, page.replace(/\/products\/(?:teas|candles)\//g, "/products/")]));
    expect(await ask(await shop(flat, { pages: [] }).read(), "how to trim a candle wick", "candles")).toEqual({ state: "live", url: `${S}/products/candles` });
  });

  it("does not call a small shop's page empty for showing what its others show", async () => {
    const small = (listings: Record<string, string[]>) => {
      const menu = nav(...Object.keys(listings).map((path) => link(path, path.split("/").at(-1)!)));
      return shop(Object.fromEntries(Object.entries({ "/": [], ...listings }).map(([path, products]) => [path, page(path.split("/").at(-1)!, products).replace(MENU, menu).replace(FAVOURITES, "")])), { business: null, pages: [] }).read();
    };
    // One category, with three of the eight things on the page of everything.
    expect(await ask(await small({ "/shop": TEAS, "/shop/herbal-teas": TEAS.slice(2, 5) }), "are herbal teas good at night", "herbal teas")).toEqual({ state: "live", url: `${S}/shop/herbal-teas` });
    // The same four on every one.
    const same = Object.fromEntries(["loose-leaf", "herbal-teas", "gifts"].map((c) => [`/shop/${c}`, TEAS.slice(0, 4)]));
    expect(await ask(await small(same), "are herbal teas good at night", "herbal teas")).toEqual({ state: "live", url: `${S}/shop/herbal-teas` });
  });

  it("does not call a page empty for what a shop sorted by its best sellers has first everywhere, nor for its tiles", async () => {
    const [fig, salt, cedar, ...rest] = ["Amber fig", "Sea salt", "Cedar rain", "Neroli", "Vetiver", "Basil", "Tonka", "Iris", "Myrrh", "Clove"];
    const listings: Record<string, string[]> = { "/shop/candles": [fig, salt, cedar], "/shop/bestsellers": [fig, salt, cedar, ...rest.slice(0, 5)], "/shop/gifts": [fig, salt, cedar, ...rest.slice(2)], "/shop": [fig, salt, cedar, ...rest] };
    const menu = nav(...Object.keys(listings).map((path) => link(path, path.split("/").at(-1)!)));
    const small = Object.fromEntries(Object.entries({ "/": [], ...listings }).map(([path, products]) => [path, page(path.split("/").at(-1)!, products).replace(MENU, menu).replace(FAVOURITES, "")]));
    expect(await ask(await shop(small, { business: null, pages: [] }).read(), "how to trim a candle wick", "candles")).toEqual({ state: "unknown" });
    // Its only product is a favourite of every page's too, and there twice.
    expect(await ask(await shop(plus({ "/shop/mugs": ["Mugs", ["Tin mug"]] })).read(), "how to clean a mug", "mugs")).toEqual({ state: "live", url: `${S}/shop/mugs` });
    // It leads to the smaller listings, which are in the menu as well.
    const tiles = plus({ "/shop/skincare": ["Skincare", []], "/shop/cleansers": ["Cleansers", eight("Oat wash")], "/shop/serums": ["Serums", eight("Night drops")] });
    const landing = { ...tiles, "/shop/skincare": tiles["/shop/skincare"].replace("</main>", `${link("/shop/cleansers", "Cleansers")}${link("/shop/serums", "Serums")}</main>`) };
    const order = ["what order to apply skincare", "skincare"] as const;
    expect(await ask(await shop(tiles).read(), ...order)).toEqual({ state: "empty", url: `${S}/shop/skincare` });
    expect(await ask(await shop(landing).read(), ...order)).toEqual({ state: "unknown" });
  });

  it("knows a shop that asks for its language in every link", async () => {
    const asked = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replace(/href="([^"]+)"/g, 'href="$1?lang=en"')]));
    expect(await ask(await shop(asked, { pages: [] }).read(), "how to store loose leaf tea", "teas")).toEqual({ state: "live", url: `${S}/shop/teas` });
  });

  it("does not say what a shop lacks when only its homepage shows products", async () => {
    // Its listings are drawn in the browser.
    const drawn = Object.fromEntries(["scarves", "gloves", "hats", "belts", "socks", "aprons", "towels"].map((c) => [`/collections/${c}`, `<html><body>${nav(link("/collections/scarves", "Scarves"))}<main><h1>${c}</h1><div id="grid"></div></main></body></html>`]));
    const site = { "/": page("A shop for slow evenings", TEAS).replace(MENU, nav(...Object.keys(drawn).map((path) => link(path, path.slice(13))))), ...drawn };
    const stock = await shop(site, { business: null, pages: [] }).read();
    expect(await ask(stock, "how to wash a wool blanket", "wool blankets")).toEqual({ state: "unknown" });
    expect(await ask(stock, "how to wash a scarf", "scarves")).toEqual({ state: "unknown" });
  });

  it("does not open a page for every subject of its blog, nor wait for them", async () => {
    const subjects = ["news", "recipes", "stories", "people", "events", "press", "travel", "music", "books"].map((s) => `/category/${s}`);
    const post = `<html><body>${MENU}<main><h1>News</h1>${link("/blog/how-we-pack", "How we pack")}</main></body></html>`;
    const blog = shop({ ...SITE, "/": page("A shop for slow evenings", []), ...Object.fromEntries(subjects.map((s) => [s, post])) }, { pages: [...subjects.map((s) => ({ url: S + s })), ...KNOWN] });
    const stock = await blog.read();
    expect(await ask(stock, "how to wash a wool blanket", "wool blankets")).toEqual({ state: "missing" });
    expect(blog.open.mock.calls.filter(([url]) => url.includes("/category/")).length).toBeLessThanOrEqual(4);
    // Each filled by a script, so not known to be empty: after the listings with products, however many there are.
    const many = Array.from("abcdefghijklmnopqrst", (c) => `/category/subject-${c}`);
    const busy = shop({ ...SITE, ...Object.fromEntries(many.map((s) => [s, post.replace("</main>", `<script src="/js${s}.js"></script></main>`)])) }, { business: null, pages: many.map((s) => ({ url: S + s })) });
    expect(await ask(await busy.read(), "does magnesium help", "magnesium")).toEqual({ state: "live", url: `${S}/shop/wellness` });
  });

  it("follows a category that moved, and drops one that now leads to everything", async () => {
    const moved = (to: string) => {
      const { open } = shop({ ...SITE, "/shop/home-scents": page("Home scents", eight("Reed bottle")) });
      return shop(SITE, { open: async (url, ms) => { const read = await open(url === `${S}/shop/diffusers` ? S + to : url, ms); return read; } }).read();
    };
    expect(await ask(await moved("/shop"), "how to clean a diffuser", "diffusers")).toEqual({ state: "missing" });
    // To the category above it: live only for what that shows.
    expect(await ask(await moved("/shop/home-scents"), "how to clean a diffuser", "diffusers")).toEqual({ state: "unknown" });
    expect(await ask(await moved("/shop/home-scents"), "how to trim a reed", "reeds")).toEqual({ state: "live", url: `${S}/shop/home-scents` });
    // Called that by its title alone, before and after.
    const { open } = shop({ ...without("/shop/diffusers"), "/shop/c-12": page("Diffusers", eight("Reed bottle")) });
    const renumbered = shop(without("/shop/diffusers"), { pages: [{ url: `${S}/shop/c-7`, title: "Diffusers" }], open: (url, ms) => open(url === `${S}/shop/c-7` ? `${S}/shop/c-12` : url, ms) });
    expect(await ask(await renumbered.read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "live", url: `${S}/shop/c-12` });
  });

  it("is nothing for a site that is not a shop", async () => {
    const html = (main: string) => `<html><body><nav>${link("/about", "About")}</nav><main>${main}</main></body></html>`;
    const office = shop({ "/": html(link("/services/audit", "Audits")) }, { business: null, pages: [{ url: `${S}/services/audit` }] });
    expect(await office.read()).toBeNull();
    expect(office.open.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/"]);
    // A blog, by subject: a few say it.
    const subjects = ["news", "recipes", "people", "travel", "music", "books", "events", "press"].map((s) => `/category/${s}`);
    const blog = shop(Object.fromEntries(["/", ...subjects].map((path) => [path, html(subjects.map((s) => link(s, s.slice(10))).join(""))])), { business: null, pages: [] });
    expect(await blog.read()).toBeNull();
    expect(blog.open.mock.calls.length).toBeLessThanOrEqual(4);
    // Software, with a page for each thing it does and one of prices.
    const features = ["analytics", "alerts", "reports", "logs"].map((f) => link(`/product/${f}`, f)).join("");
    const software = shop({ "/": html(features), "/product": html(features), "/pricing": html("$9 $29 $99") }, { business: { name: "Pulse", offerings: ["analytics"], conversionUrl: `${S}/product` }, pages: [] });
    expect(await software.read()).toBeNull();
    // Its prices on the same page as its features.
    const plans = shop({ "/": html(`${features}<p>$0 $29 $99</p>`) }, { business: null, pages: [] });
    expect(await plans.read()).toBeNull();
    const numbered = shop({ "/": html(["facturacion", "nominas", "inventario", "contabilidad"].map((f, i) => `${i + 1}.- ${link(`/productos/${f}`, f)}`).join("")) }, { business: null, pages: [] });
    expect(await numbered.read()).toBeNull();
  });

  it("knows a shop whose first categories have a product each", async () => {
    const thin = Object.fromEntries(["scarves", "gloves", "hats", "belts"].map((c) => [`/shop/${c}`, page(c, []).replace(FAVOURITES, card(`Red ${c}`))]));
    const menu = nav(...Object.keys(thin).map((path) => link(path, path.slice(6))));
    const site = Object.fromEntries(Object.entries({ "/": page("Knitwear", []).replace(FAVOURITES, ""), ...thin }).map(([path, html]) => [path, html.replace(MENU, menu)]));
    expect(await ask(await shop(site, { business: null, pages: [] }).read(), "how to wash a scarf", "scarves")).toEqual({ state: "live", url: `${S}/shop/scarves` });
  });

  it("gives its listings twelve seconds and its topics six, and a page no more than what is left", async () => {
    vi.useFakeTimers();
    try {
      const { open } = shop(SITE);
      // More of them than there is time for.
      const pages = [...KNOWN, ...["hats", "scarves", "gloves", "socks", "belts"].map((c) => ({ url: `${S}/shop/${c}` }))];
      const slow = vi.fn(async (url: string, timeoutMs: number): Promise<SiteUrlCheck> => {
        await new Promise((done) => setTimeout(done, Math.min(5_000, timeoutMs)));
        return timeoutMs < 5_000 ? { state: "unverified", url, status: null, reason: "timed out" } : open(url, timeoutMs);
      });
      const time = async <T>(work: Promise<T>) => {
        const from = Date.now();
        const done = work.then((out) => ({ out, ms: Date.now() - from }));
        await vi.advanceTimersByTimeAsync(60_000);
        return done;
      };
      const listings = await time(shop(SITE, { open: slow, pages }).read());
      expect(listings.ms).toBe(12_000);
      // The homepage and the page of everything, the first categories, three more with two seconds left, and no other.
      expect(slow.mock.calls.map(([, ms]) => ms)).toEqual([6_000, 6_000, 6_000, 6_000, 6_000, 2_000, 2_000, 2_000]);
      slow.mockImplementation(async (url, timeoutMs) => {
        await new Promise((done) => setTimeout(done, timeoutMs));
        return { state: "unverified", url, status: null, reason: "timed out" };
      });
      const topics = await time(listings.out!.has([{ query: "how to iron a linen apron", offering: "linen aprons" }]));
      expect(topics.ms).toBe(6_000);
      expect(topics.out.get("how to iron a linen apron")).toEqual({ state: "unknown" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops at a dozen listings on a large one, and at eight pages for its topics", async () => {
    const many = shop(SITE, { pages: [...KNOWN, ...Array.from({ length: 60 }, (_, i) => ({ url: `${S}/shop/range-${String.fromCharCode(97 + (i % 26))}${i}` }))] });
    const stock = await many.read();
    expect(many.open.mock.calls.length).toBeLessThanOrEqual(12);
    await stock!.has(Array.from({ length: 30 }, (_, i) => ({ query: `about range ${String.fromCharCode(97 + (i % 26))}${i}`, offering: `${String.fromCharCode(97 + (i % 26))}${i}` })));
    expect(many.open.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it("opens the two pages closest to a topic, once each", async () => {
    const more = [...Array.from({ length: 20 }, (_, i) => `/shop/range-${i}`), "/shop/lamps", "/shop/oak-lamps", "/shop/floor-lamps-in-oak"];
    const large = shop({ ...SITE, ...Object.fromEntries(more.map((path) => [path, page(path, TEAS)])) }, { pages: [...KNOWN, ...more.map((path) => ({ url: S + path }))] });
    const stock = await large.read();
    const before = large.open.mock.calls.length;
    await stock!.has([{ query: "a gift for a new home", offering: "lamps" }]);
    expect(large.open.mock.calls.slice(before).map(([url]) => url.slice(S.length))).toEqual(["/shop/lamps", "/shop/oak-lamps"]);
  });

  it("opens twenty pages in all, however often it is asked, and none twice, nor a page's further ones", async () => {
    const more = ["scarves", "gloves", "hats", "belts", "socks", "aprons", "towels", "throws", "rugs", "vases", "bowls", "plates", "mugs", "jugs", "trays", "spoons", "baskets", "lamps", "clocks", "frames", "mirrors", "stools", "cushions", "curtains", "soaps", "brushes", "combs", "purses", "wallets", "umbrellas"].map((name) => `/shop/${name}`);
    const views = link("/shop/page/2/", "2") + link("/shop?filter_color=green", "Green") + link("/shop/teas?page=3", "3");
    const large = shop({ ...SITE, "/shop": page("Shop all", TEAS, views), ...Object.fromEntries(more.map((path) => [path, page(path, TEAS)])) }, { pages: [...KNOWN, ...more.map((path) => ({ url: S + path }))] });
    const stock = await large.read();
    // The first are open already: their places go to others.
    const topics = [...["teas", "candles", "diffusers"], ...more.slice(-3).map((path) => path.slice(6))].map((name) => ({ query: `about ${name}`, offering: name }));
    await stock!.has(topics);
    await stock!.has([{ query: "is creatine safe", offering: "creatine" }]);
    const opened = large.open.mock.calls.map(([url]) => url.slice(S.length));
    expect(opened).toHaveLength(20);
    expect(new Set(opened).size).toBe(20);
    expect(opened).toEqual(expect.arrayContaining(more.slice(-3)));
    expect(opened.filter((path) => /page|filter/.test(path))).toEqual([]);
  });

  it("stops at the first refusal, and tells the rest of setup when it is about how often we ask", async () => {
    const refuses = (status: number) => {
      const { open } = shop(SITE);
      let turn = 0;
      return vi.fn(async (url: string, ms: number): Promise<SiteUrlCheck> => (++turn < 3 ? open(url, ms) : { state: "unverified", url, status, reason: `HTTP ${status}` }));
    };
    const limited = refuses(429);
    const stock = await shop(SITE, { open: limited }).read();
    // The three side by side, and no other.
    expect(limited.mock.calls.length).toBeLessThanOrEqual(5);
    expect(await ask(stock, "how to iron a linen apron", "linen aprons")).toEqual({ state: "unknown" });
    expect(limited.mock.calls.length).toBeLessThanOrEqual(5);
    expect(refusing(`${S}/`)).toBe(true);
    resetHostCircuit();
    // May be about one page: we stop, and the others go on.
    await shop(SITE, { open: refuses(403) }).read();
    expect(refusing(`${S}/`)).toBe(false);
  });

  it("opens the listings of what the shop says it offers before its others", async () => {
    const others = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/shop/range-${String.fromCharCode(97 + i)}`, page(`Range ${String.fromCharCode(97 + i)}`, TEAS)]));
    // Its bed socks are on a page no topic's words lead to.
    const site = { ...without("/shop/wellness"), "/": page("Teas and more", []), ...others, "/shop/warmth": page("Warmth", ["Bed socks grey", "Bed socks blue", "Hot water bottle"]) };
    const pages = [...Object.keys(others), "/shop/warmth"].map((p) => ({ url: S + p }));
    const read = (offerings: string[]) => shop(site, { business: { name: "Fern & Finch", offerings, conversionUrl: null }, pages }).read();
    expect(await ask(await read(["Warmth for the home"]), "how to wash bed socks", "bed socks")).toEqual({ state: "live", url: `${S}/shop/warmth` });
    expect((await ask(await read(["Teas"]), "how to wash bed socks", "bed socks"))?.state).not.toBe("live");
  });

  it("goes on when a page throws", async () => {
    const { open } = shop(SITE);
    const stock = await shop(SITE, { open: async (url, ms) => { if (url.endsWith("/shop/candles")) throw new Error("reset"); return open(url, ms); } }).read();
    expect(await ask(stock, "how to store loose leaf tea", "teas")).toEqual({ state: "live", url: `${S}/shop/teas` });
    // Its own listing threw; some of them are on the page of everything.
    expect(await ask(stock, "how to trim a candle wick", "candles")).toEqual({ state: "live", url: `${S}/shop` });
    expect(await ask(stock, "how long does a fig candle burn", "fig candles")).toEqual({ state: "live", url: `${S}/product/soy-candle-fig` });
    expect(await ask(stock, "how long do tealight candles burn", "tealight candles")).toEqual({ state: "unknown" });
  });
});
