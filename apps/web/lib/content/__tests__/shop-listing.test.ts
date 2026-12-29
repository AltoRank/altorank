import { describe, expect, it } from "vitest";
import { withoutSiteName } from "../own-page-names";
import { listedProducts, pageIsFor, readPage, shopLinks } from "../shop-listing";

const D = "loja-verde.example";
const S = `https://${D}`;
const card = (slug: string, name: string) => `<article><a href="/produto/${slug}"><img alt=""></a><h3><a href="${S}/produto/${slug}?ref=grid">${name}</a></h3></article>`;
const shell = (title: string, h1: string, main: string) =>
  `<html><head><title>${title} | Loja Verde</title></head><body><nav><a href="/produto/chaleira-de-ferro">Chaleira</a></nav><main><h1>${h1}</h1>${main}</main><footer><a href="/produto/caneca-azul">Caneca</a></footer></body></html>`;

describe("listedProducts", () => {
  it("is each product page the listing links to, once, without the menu's and the footer's", () => {
    const html = shell("Chás", "Chás", card("cha-verde-100g", "Chá verde biológico") + card("infusao-noite", "Infusão da noite") + `<a href="/blog/cha">Ler</a>`);
    const products = listedProducts(html, `${S}/catalogo/chas`, D);
    expect(products.map((p) => p.url)).toEqual([`${S}/produto/cha-verde-100g`, `${S}/produto/infusao-noite`]);
    // The address and the link's text both name it.
    expect(products[0].words).toEqual(expect.arrayContaining(["cha", "verde", "biologico"]));
  });

  it("reads what a product's picture shows, where that is all that says what it is", () => {
    const html = `<a href="/product/fig"><img src="f.jpg" alt="Fig scented candle"></a><h3>Fig</h3><a href="/product/rose"><img alt='Rose &amp; oud candle' data-alt="x"><b>Rose</b></a>`;
    expect(listedProducts(html, `${S}/shop`, D).map((p) => p.words)).toEqual([["product", "fig", "scented", "candle"], ["product", "rose", "oud", "candle"]]);
  });
});

describe("shopLinks", () => {
  it("is every page of the shop a page links to, with what the link calls it, and the menus' too when asked", () => {
    const html = shell("Início", "Início", `<a href="/catalogo/c-12">Chás e infusões</a><a href="/sobre">Sobre</a>`).replace("<nav>", `<nav><a href="/catalogo">Tudo</a>`);
    expect(shopLinks(html, `${S}/`, D)).toEqual([{ url: `${S}/catalogo/c-12`, kind: "category", words: expect.arrayContaining(["chas", "infusoes"]), names: [["chas", "infusoes"]] }]);
    expect(shopLinks(html, `${S}/`, D, { menus: true }).map((l) => `${l.kind} ${new URL(l.url).pathname}`)).toEqual([
      "catalogue /catalogo", "product /produto/chaleira-de-ferro", "category /catalogo/c-12", "product /produto/caneca-azul",
    ]);
  });

  it("keeps apart the groups a shop asks for in the query, and reads past a link that is not closed", () => {
    const filters = `<a href="/shop?product_cat=green-tea">Green tea</a><a href="/shop?product_cat=mugs">Mugs</a><a href="/shop?orderby=price">By price</a>`;
    expect(shopLinks(filters, `${S}/shop`, D).map((l) => [l.kind, l.url, l.names])).toEqual([
      ["category", `${S}/shop?product_cat=green-tea`, [["green", "tea"], ["green", "tea"]]],
      ["category", `${S}/shop?product_cat=mugs`, [["mugs"], ["mugs"]]],
      ["catalogue", `${S}/shop`, [["price"]]],
    ]);
    const broken = `<a href="/shop/p/fig" title="Candles > Fig"><img alt=""><a href="/shop/p/cedar" title="Candles > Cedar">Cedar</a>`;
    expect(listedProducts(broken, `${S}/shop`, D)).toEqual([{ url: `${S}/shop/p/cedar`, words: ["shop", "cedar"] }]);
  });

  it("does not take a theme's own element for the page's header", () => {
    const html = `<header-menu><a href="/shop">Shop</a></header-menu><main>${card("cha-verde", "Chá verde")}</main>`;
    expect(listedProducts(html, `${S}/shop`, D)).toHaveLength(1);
  });
});

describe("readPage", () => {
  const h1 = (html: string) => readPage(`${S}/loja`, html, D).h1;

  it("calls a page by its heading, and not by what only a screen reader is told", () => {
    expect(h1(shell("Produtos", `<span class="visually-hidden">Coleção: </span>Produtos`, ""))).toBe("Produtos");
    expect(readPage(`${S}/loja`, shell("Chás &amp; cafés", "", ""), D)).toMatchObject({ title: "Chás & cafés | Loja Verde", h1: null });
  });

  it("reads the main part's heading before the cart's, and the first there is where that part has none", () => {
    const cart = "<aside><h1>O seu carrinho</h1></aside>";
    expect(h1(`${cart}<main><h1>Produtos</h1></main>`)).toBe("Produtos");
    expect(h1(`${cart}<main><p>Produtos</p></main>`)).toBe("O seu carrinho");
    expect(h1("<h1>Produtos</h1>")).toBe("Produtos");
    // A theme's own element is not that part.
    expect(h1(`<h1>Produtos</h1><main-menu><h1>Menu</h1></main-menu>`)).toBe("Produtos");
  });
});

describe("pageIsFor", () => {
  const topic = { query: "chá verde benefícios", offering: "Chá verde a granel" };
  /** Read as a draft reads it: without the shop's own name in the title. */
  const read = (path: string, html: string, cut = false) => withoutSiteName(readPage(`${S}${path}`, html, D, cut), { business: "Loja Verde", domain: D });
  const page = (path: string, title: string, main = "") => read(path, shell(title, title, main));
  /** Teas by names that do not say so. */
  const TEAS = ["Sencha", "Gyokuro", "Bancha", "Tencha"];
  const cards = (...names: string[]) => names.map((n) => card(n.toLowerCase().replace(/ /g, "-"), n)).join("");
  const others = card("cafe-moido", "Café moído") + card("cafe-em-grao", "Café em grão") + card("caneca-azul", "Caneca azul");
  /** The shop's own pages for its teas, its coffees and its mugs, as a list of links beside the products. */
  const groups = `<ul><li><a href="/categoria/cha-verde">Chá verde</a></li><li><a href="/categoria/cafes">Cafés</a></li><li><a href="/categoria/canecas">Canecas</a></li></ul>`;

  it("is true when the page's own name says so", () => {
    expect(pageIsFor(page("/catalogo/cha-verde", "Chá verde"), topic)).toBe(true);
    expect(pageIsFor(page("/produto/sencha", "Sencha, chá verde do Japão"), topic)).toBe(true);
  });

  it("is false for the page of everything, in a shop with pages for the product and for something else", () => {
    expect(pageIsFor(page("/catalogo", "Catálogo", groups + others), topic)).toBe(false);
    // Those pages may be in the menu, and be named by the link alone.
    const menu = shell("Catálogo", "Catálogo", others).replace("<nav>", `<nav><a href="/categoria/c-7">Ver todo o chá verde</a><a href="/categoria/c-7"><img alt="Folhas secas">Chá verde</a><a href="/categoria/c-8">Cafés e canecas</a>`);
    expect(pageIsFor(read("/catalogo", menu), topic)).toBe(false);
    // The search may name no product: then what the shop offers does.
    expect(pageIsFor(page("/catalogo", "Catálogo", groups + others), { query: "como dormir melhor", offering: "Chá verde" })).toBe(false);
  });

  it("is false while fewer than half of its products may be one", () => {
    const some = groups + others + card("sencha", "Chá do Japão");
    expect(pageIsFor(page("/catalogo", "Catálogo", some), topic)).toBe(false);
    expect(pageIsFor(page("/catalogo", "Catálogo", some + card("bancha", "Chá tostado")), topic)).toBe(false);
    expect(pageIsFor(page("/catalogo", "Catálogo", some + card("bancha", "Chá tostado") + card("menta", "Chá de menta")), topic)).toBeNull();
  });

  it("does not answer without the shop's word for where the product is", () => {
    const answer = (links: string) => pageIsFor(page("/catalogo", "Catálogo", links + others), topic);
    expect(answer("")).toBeNull();
    // Only for something else, though its name has the product's in it.
    expect(answer(`<a href="/categoria/bules-de-cha-verde">Bules de chá verde</a><a href="/categoria/cafes">Cafés e canecas</a>`)).toBeNull();
    // Nor without products here of something else: their names may say no more than "Cacau" does.
    const its = `<a href="/categoria/cha-verde">Chá verde</a>`;
    expect(answer(`${its}<a href="/categoria/acessorios">Acessórios</a>`)).toBeNull();
    // A filter is no group of other things, and a mug for tea may be a tea.
    expect(answer(`${its}<a href="/catalogo?filter_tipo=cafes">Cafés</a><a href="/catalogo?filter_tipo=canecas">Canecas</a>`)).toBeNull();
    const mugs = `${its}<a href="/categoria/canecas">Canecas</a>` + cards(...TEAS, "Caneca de chá azul", "Caneca de chá branca", "Caneca de chá grande");
    expect(pageIsFor(page("/catalogo", "Catálogo", mugs), topic)).toBeNull();
    // Nor is a group with the product in its name one.
    const pots = `${its}<a href="/categoria/bules-de-cha">Bules de chá</a>` + cards(...TEAS, "Bule azul", "Bule branco", "Bule grande");
    expect(pageIsFor(page("/catalogo", "Catálogo", pots), topic)).toBeNull();
    // For the product and nothing else: the same page twice, the listing's second page and other views of it.
    expect(answer(`<a href="/categoria/cha-verde">Chá verde</a><a href="/categoria/cha-verde">Os favoritos</a><a href="/catalogo/page/2/">2</a><a href="/catalogo?view=grid">Grelha</a>`)).toBeNull();
  });

  it("does not answer for one gift card or two, nor for a series named after a group", () => {
    const answer = (links: string, ...names: string[]) => pageIsFor(page("/catalogo", "Catálogo", `<a href="/categoria/cha-verde">Chá verde</a>${links}${cards(...names)}`), topic);
    const gifts = `<a href="/categoria/cartoes">Cartões-presente</a>`;
    expect(answer(gifts, ...TEAS, "Cartão 25 euros", "Cartão 50 euros")).toBeNull();
    expect(answer(gifts, ...TEAS, "Cartão 25 euros", "Cartão 50 euros", "Cartão 100 euros")).toBe(false);
    // By the very word: from one place each, and all of them teas.
    expect(answer(`<a href="/categoria/uji">Uji</a><a href="/categoria/yame">Yame</a>`, "Uji 1", "Uji 2", "Yame 1", "Yame 2")).toBeNull();
  });

  it("is quick, however many products and groups a shop has", () => {
    const word = (kind: string, i: number) => `${kind}${[...String(i)].map((d) => "abcdefghij"[Number(d)]).join("")}zz`;
    const products = Array.from({ length: 50_000 }, (_, i) => ({ url: `${S}/produto/${i}`, words: [word("pro", i)] }));
    const shop = { url: `${S}/catalogo`, products, groups: [[["cha", "verde"]], ...Array.from({ length: 60_000 }, (_, i) => [[word("gru", i)]])] };
    const started = Date.now();
    expect(pageIsFor(shop, topic)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("does not answer when the page speaks of the product, by any of its name", () => {
    const answer = (text: string) => pageIsFor(page("/catalogo", "Catálogo", groups + text + others), topic);
    expect(answer("<p>Chá de pequenos produtores.</p>")).toBeNull();
    expect(answer("<p>O nosso <strong>chá verde</strong> chega à segunda-feira.</p>")).toBeNull();
    expect(answer("<h2>Chá verde</h2>")).toBeNull();
    expect(pageIsFor(read("/catalogo", shell("Chás e cafés", "Catálogo", groups + others)), topic)).toBeNull();
    // A link is another page's, the footer is on every page, and a filter says only that there is a group.
    expect(pageIsFor(read("/catalogo", shell("Catálogo", "Catálogo", groups + others).replace("</body>", "<footer><p>Chás e cafés desde 1990.</p></footer></body>")), topic)).toBe(false);
    expect(answer(`<p>Leia <a href="/blog/cha">como guardar chá verde</a>.</p>`)).toBe(false);
    expect(answer(`<label><input type="checkbox"><span>Chá verde</span> (12)</label>`)).toBe(false);
  });

  it("takes the name of a group for one of a filter, until it comes back on the products' cards", () => {
    // Once more than in the list of groups, and twice more.
    const answer = (label: string, times: number) => pageIsFor(page("/catalogo", "Catálogo", groups + others + label.repeat(times)), topic);
    for (const label of ["<p>Chá verde</p>", `<p><a href="/categoria/cha-verde">Chá verde</a></p>`]) {
      expect(answer(label, 1), label).toBe(false);
      expect(answer(label, 2), label).toBeNull();
    }
    // The heading in a group's tile is the link's, and has nothing under it.
    expect(answer(`<a href="/categoria/cha-verde"><img alt="Chá verde"><h2>Chá verde <b>(8)</b></h2></a>`, 1)).toBe(false);
  });

  it("does not take a page's cookies for its products, except where it sells some", () => {
    const shop = (query: string, name: string) => {
      const links = `<a href="/shop/${name.replace(/ /g, "-")}">${name}</a><a href="/shop/breads">Breads</a>`;
      const breads = ["Rye", "Oat", "Spelt"].map((flour) => card(flour.toLowerCase(), `${flour} bread`)).join("");
      return pageIsFor(page("/shop", "Shop", `${links}<p>Functional cookies remember your basket.</p>${breads}`), { query, offering: name });
    };
    expect(shop("what are functional mushrooms", "functional mushrooms")).toBe(false);
    expect(shop("best cookies for tea", "cookies")).toBeNull();
  });

  it("does not answer for a category that does not name the product: it may well have it", () => {
    expect(pageIsFor(page("/catalogo/bebidas-quentes", "Bebidas quentes", groups + others), topic)).toBeNull();
  });

  it("is never false for a page of which only the first part arrived", () => {
    const html = shell("Catálogo", "Catálogo", groups + others);
    expect(pageIsFor(read("/catalogo", html), topic)).toBe(false);
    expect(pageIsFor(read("/catalogo", html, true), topic)).toBeNull();
    // Cut inside its menu: what is in there is still the menu's.
    const menu = `<title>Catálogo</title><nav>${others}`;
    expect(read("/catalogo", menu, true).products).toEqual([]);
  });

  it("does not answer for a page it cannot tell by", () => {
    // Nothing names the product, as on an article written with no plan.
    expect(pageIsFor(page("/catalogo", "Catálogo", groups + others), { query: "chá verde", offering: null })).toBeNull();
    // Never opened, or opened and showing no products it knows for one.
    expect(pageIsFor({ url: `${S}/catalogo`, title: "Catálogo" }, topic)).toBeNull();
    expect(pageIsFor(page("/shop", "Shop", `${groups}<a href="/shop/soy-candle">Soy candle</a><a href="/shop/wax-melts">Wax melts</a><a href="/shop/wicks">Wicks</a>`), topic)).toBeNull();
    // Too few to go by, a page that lists nothing, and one product's own page.
    expect(pageIsFor(page("/catalogo", "Catálogo", groups + card("cafe-moido", "Café moído") + card("caneca-azul", "Caneca azul")), topic)).toBeNull();
    expect(pageIsFor(page("/contacto", "Contacto", groups + others), topic)).toBeNull();
    expect(pageIsFor(page("/produto/luna", "Luna", groups + others), topic)).toBeNull();
  });

  it("reads a page once, whatever in it is never closed", () => {
    const text = (html: string) => read("/shop", html).text;
    expect(text(`<p>For ages < 12, and > 3: chá.</p>`)).toEqual(["ages", "cha"]);
    const started = Date.now();
    for (const piece of ["a < b ", "<a ", "<h1 ", "<title ", "<!-- ", "<a href='/x'>word ", `<div data-x='{"a":"<b"}'>`]) text(piece.repeat(60_000));
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
