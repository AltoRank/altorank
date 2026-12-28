import { describe, expect, it, vi } from "vitest";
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
/** What the crawl and the sitemap know: products, and not the empty category. */
const KNOWN = ["/shop", "/shop/teas", "/product/green-tea-sencha", "/product/soy-candle-fig", "/product/linen-apron", "/blog/how-we-pack"].map((p) => ({ url: S + p, title: null, h1: null }));

function shop(site: Record<string, string>, over: Partial<ShopInput> = {}) {
  const open = vi.fn(async (url: string, _timeoutMs: number): Promise<SiteUrlCheck> => {
    const { pathname, search } = new URL(url);
    const html = site[pathname.replace(/(.)\/$/, "$1") + search];
    return html === undefined ? { state: "dead", url, status: 404, reason: "HTTP 404" } : { state: "verified", url, status: 200, html };
  });
  return { open, read: () => readShopStock({ domain: "fern-finch.example", business: { name: "Fern & Finch", offerings: ["Teas", "Candles", "Diffusers"], conversionUrl: `${S}/shop` }, pages: KNOWN, open, ...over }) };
}
const ask = async (stock: Awaited<ReturnType<typeof readShopStock>>, query: string, offering: string): Promise<OnSale | undefined> => (await stock!.has([{ query, offering }])).get(query);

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
    const there = shop({ ...SITE, "/product/linen-apron": page("Linen apron", []) });
    expect(await ask(await there.read(), apron.query, apron.offering)).toEqual({ state: "live", url: `${S}/product/linen-apron` });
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
    // Not there at all: a link to it is no page.
    expect(await ask(await shop(without("/shop/diffusers")).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "missing" });
  });

  it("does not take the shop's own name for a product", async () => {
    const named = Object.fromEntries(Object.entries(SITE).map(([path, html]) => [path, html.replaceAll("Fern & Finch", "Diffuser House")]));
    const business = { name: "Diffuser House", offerings: [], conversionUrl: null };
    expect(await ask(await shop(named, { business }).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
    // Nor from the title of something else it sells.
    delete named["/shop/diffusers"];
    const pages = [{ url: `${S}/product/green-tea-sencha`, title: "Green tea sencha | Diffuser House" }];
    expect(await ask(await shop(named, { business, pages }).read(), "how to clean a diffuser", "diffusers")).toEqual({ state: "missing" });
  });

  it("finds the shop from its homepage when only its posts are known", async () => {
    const stock = await shop(SITE, { business: null, pages: ["/blog/how-we-pack", "/blog/a-slow-evening"].map((p) => ({ url: S + p })) }).read();
    expect(await ask(stock, "how to clean a diffuser", "diffusers")).toEqual({ state: "empty", url: `${S}/shop/diffusers` });
  });

  it("is nothing for a site that is not a shop", async () => {
    const html = (main: string) => `<html><body><nav>${link("/about", "About")}</nav><main>${main}</main></body></html>`;
    const office = shop({ "/": html(link("/services/audit", "Audits")) }, { business: null, pages: [{ url: `${S}/services/audit` }] });
    expect(await office.read()).toBeNull();
    expect(office.open.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/"]);
    // Software, with a page for each thing it does and one of prices.
    const features = ["analytics", "alerts", "reports", "logs"].map((f) => link(`/product/${f}`, f)).join("");
    const software = shop({ "/": html(features), "/product": html(features), "/pricing": html("$9 $29 $99") }, { business: { name: "Pulse", offerings: ["analytics"], conversionUrl: `${S}/product` }, pages: [] });
    expect(await software.read()).toBeNull();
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
