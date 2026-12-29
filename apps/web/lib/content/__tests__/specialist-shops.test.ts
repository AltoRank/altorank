import { describe, expect, it } from "vitest";
import { buildSiteFactsSection } from "@/lib/ai/prompts";
import { fakeFetch } from "@/lib/public-tools/__tests__/fake-fetch";
import { describeGeneralLinks } from "../link-text";
import { loadSiteFacts } from "../site-facts";

// The page of everything a shop sells, from the shop's own HTML to the links
// of the article. Where the shop sells one kind of thing it is the right page
// to send the reader to, and few such shops say on every product what it is:
// a rule that wanted the whole name there took the right link out of their
// articles, and told the writer that the page was not one of the subject.
// Every shop is invented.

const D = "corner-shop.example";
const S = `https://${D}`;
const SHOP = `${S}/shop`;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const product = (name: string) => `<li><a href="/product/${slug(name)}">${name}</a> <span>€18.00</span></li>`;
const menu = (...groups: string[]) => groups.map((name) => `<a href="/product-category/${slug(name)}">${name}</a>`).join("");
const page = (products: string[], groups = "", text = "") =>
  `<html><head><title>Shop</title></head><body><nav><a href="/shop">Shop</a>${groups}</nav><main><h1>Shop</h1><p>${text}</p><ul>${products.map(product).join("")}</ul></main></body></html>`;

/** What becomes of an article whose plan sends the reader to that page, for `offering`. */
async function article(query: string, offering: string, html: string) {
  const db = { from: () => ({ select: () => ({ eq() { return this; }, or() { return this; }, limit: async () => ({ data: [], error: null }) }) }) } as never;
  const { facts, generalPages } = await loadSiteFacts(db, "ws", D, { name: "Corner Shop", conversionUrl: SHOP }, {
    fetch: fakeFetch({ [SHOP]: { body: html } }), brief: { conversionPath: SHOP, offering }, keyword: query,
  });
  const linked = (text: string, url = SHOP) =>
    describeGeneralLinks(`<a href="${url}">${text}</a>`, { domain: D, business: "Corner Shop", topic: { query, offering }, pages: generalPages ?? [] });
  return { page: facts.briefPage, told: buildSiteFactsSection(facts), linked };
}

describe("the shop page of a shop that sells one kind of thing", () => {
  const BEANS = "best coffee beans for espresso";
  it.each<[query: string, offering: string, products: string[], text?: string]>([
    ["best yoga mat for beginners", "yoga mats", ["Cork Mat 4mm", "Travel Mat", "Pro Mat 6mm"]],
    ["how to choose an engagement ring", "engagement rings", ["Solitaire Ring", "Halo Ring", "Oval Diamond Ring"]],
    ["best mechanical keyboard for typing", "mechanical keyboards", ["K2 Keyboard", "K8 Pro Keyboard", "Q1 Keyboard"]],
    ["how to clean leather bags", "handmade leather bags", ["Milo Leather Tote", "Ada Crossbody", "Leather Backpack", "Nora Clutch"]],
    ["best scented candles for bedroom", "hand-poured scented candles", ["Fig & Cedar Candle", "Amber Night Candle", "Sea Salt Candle", "Rose Candle"]],
    ["running shoes for flat feet", "running shoes", ["Runner One Shoe", "Tempo Shoe", "Trail Pro Shoe"]],
    ["olio extravergine di oliva benefici", "olio extravergine di oliva", ["Olio EVO 500ml", "Olio Coratina 750ml", "Olio Bio 3L"]],
    [BEANS, "freshly roasted coffee beans", ["Guji Coffee 250g", "Huila Coffee 250g", "Kenya AA Coffee 250g"]],
    // Called after where they grew: the page's text says what they are, by the whole name or part of it.
    [BEANS, "coffee beans", ["Guji", "Huila", "Kenya AA", "Sidamo", "Coffee Beans Sampler"], "Our coffee beans are roasted weekly."],
    [BEANS, "coffee beans", ["Guji", "Huila", "Kenya AA", "Sidamo"], "Freshly roasted coffee."],
  ])("is where to send who searched %s, for %s", async (query, offering, products, text) => {
    // With no other page to its shop, and with one for each group of things.
    for (const groups of ["", menu(offering, "Gift sets")]) {
      const { page: sent, told, linked } = await article(query, offering, page(products, groups, text));
      expect(sent).toMatchObject({ url: SHOP, offering });
      expect(sent).not.toHaveProperty("general");
      expect(told).not.toContain("not one of this article's subject");
      expect(told).toContain(`link that name, the first\n  time, to ${SHOP} exactly as written.`);
      for (const link of [offering, `our ${offering}`, `range of ${offering}`, `${offering} collection`]) {
        expect(linked(link)).toEqual({ html: `<a href="${SHOP}">${link}</a>`, miscalled: [] });
      }
    }
  });

  it("is left alone where it also sells a gift card, or has a page for each place or line", async () => {
    const coffees = ["Kenya AA", "Kenya Peaberry", "Huila Supremo", "Huila Decaf", "Guji Natural", "Travel Tin"];
    for (const groups of [menu("Coffee beans", "Gift cards"), menu("Coffee beans", "Kenya", "Huila", "Travel", "Gift cards")]) {
      const { page: sent, told, linked } = await article("best coffee beans for espresso", "coffee beans", page([...coffees, "Gift Card"], groups));
      expect(sent, groups).toMatchObject({ offering: "coffee beans" });
      expect(told, groups).not.toContain("not one of this article's subject");
      expect(linked("our range of coffee beans"), groups).toEqual({ html: `<a href="${SHOP}">our range of coffee beans</a>`, miscalled: [] });
    }
  });

  it("is left alone where nothing says what it sells, whatever else the shop has pages for", async () => {
    // The white one is no proof of other goods: "White wine" is one more kind of wine.
    const wines = ["Barolo 2019", "Chianti Classico", "Montepulciano", "Soave White"];
    for (const groups of ["", menu("Red wine"), menu("White wine", "Gift sets"), menu("Red wine", "White wine", "Gift sets", "Glasses")]) {
      const { page: sent, linked } = await article("red wine for steak", "red wine", page(wines, groups));
      expect(sent, groups).toMatchObject({ offering: "red wine" });
      expect(sent, groups).not.toHaveProperty("general");
      expect(linked("range of red wines").miscalled, groups).toEqual([]);
    }
  });
});

describe("the shop page of a shop that sells many", () => {
  const GOODS = ["Blue Mug", "White Mug", "Glass Pot", "Steel Spoon", "Linen Apron"];

  it("is not called a page of one of them, by the writer or by a link", async () => {
    const { page: sent, told, linked } = await article("herbal tea for sleep", "herbal teas with personal advice", page(GOODS, menu("Herbal teas", "Mugs", "Pots and spoons")));
    expect(sent).toMatchObject({ url: SHOP, offering: null, general: true });
    expect(told).toContain("It is the page of everything the shop sells, not one of this article's subject.");
    expect(told).not.toContain("personal advice");
    expect(linked("herbal tea range with personal advice").html).toBe(`herbal tea <a href="${SHOP}">range</a> with personal advice`);
    // Its bare name may be right: the link stays, and the reviewer is told.
    expect(linked("herbal teas")).toEqual({ html: `<a href="${SHOP}">herbal teas</a>`, miscalled: [{ url: SHOP, said: "herbal teas", kept: null }] });
  });

  it("is the same where its groups have a number for a name, and the links to those are right", async () => {
    const numbered = page(GOODS, `<a href="/shop?cat=12">Herbal teas</a><a href="/shop?cat=13">Mugs</a><a href="/shop?cat=14">Pots and spoons</a>`);
    const { page: sent, linked } = await article("herbal tea for sleep", "herbal teas", numbered);
    expect(sent).toMatchObject({ general: true });
    expect(linked("herbal tea range", `${SHOP}?cat=12`)).toEqual({ html: `<a href="${SHOP}?cat=12">herbal tea range</a>`, miscalled: [] });
  });
});
