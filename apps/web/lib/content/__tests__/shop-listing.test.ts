import { describe, expect, it } from "vitest";
import { listedProducts, mayShow, pageIsFor, readPage, readShelf, shopLinks } from "../shop-listing";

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

  it("reads a link's address, not a script's", () => {
    const html = `<a class="card" :href="'/collections/' + card.id" data-href="/shop/later">Teas</a><a class="card"href="/shop/teas">Teas</a>`;
    expect(shopLinks(html, `${S}/shop`, D).map((l) => l.url)).toEqual([`${S}/shop/teas`]);
  });

  it("does not take a theme's own element for the page's header", () => {
    const html = `<header-menu><a href="/shop">Shop</a></header-menu><main>${card("cha-verde", "Chá verde")}</main>`;
    expect(listedProducts(html, `${S}/shop`, D)).toHaveLength(1);
  });
});

describe("readShelf", () => {
  const shelf = (main: string, path = "/catalogo/chas", h1 = "Chás") => readShelf(shell(h1, h1, main), `${S}${path}`, D);
  const priced = (main: string) => shelf(main).priced.map((key) => key.split("/").at(-1));

  it("is priced for each product with an amount beside it", () => {
    const amounts = ["12,90 €", "€8", "<b>249</b> <i>TL</i>", "Rs. 499", "R 129.00", "S/ 45", "kr. 129", "1,200円", "129,-"];
    expect(priced(amounts.map((a, i) => `${card(`cha-${"abcdefghi"[i]}`, "Chá")}<p>${a}</p>`).join(""))).toHaveLength(amounts.length);
    expect(priced(card("cha-verde", "Chá verde") + card("cha-preto", "Chá preto"))).toEqual([]);
    expect(priced(`${card("cha-verde", "Chá verde")}<p>1.-3. May</p>`)).toEqual([]);
    expect(priced(`${card("cha-verde", "Chá verde")}<p>129.–</p>`)).toHaveLength(1);
    // A list with numbers.
    expect(priced(["Facturación", "Nóminas", "Inventario"].map((f, i) => `${i + 1}.- ${card(f, f)}`).join("") + "4.- Presupuestos")).toEqual([]);
  });

  it("does not take a software maker's prices, or its figures, for its features'", () => {
    const features = ["analytics", "alerts", "reports", "logs"];
    expect(priced(`${features.map((f) => card(f, f)).join("")}<p>$0 $29 $99</p>`)).toEqual(["logs"]);
    expect(priced(features.map((f) => `${card(f, f)}<p>$1.2M saved, $300k recovered</p>`).join(""))).toEqual([]);
  });

  it("knows a product's own page by its price, or by how it is marked up", () => {
    const more = `${card("cha-preto", "Chá preto")}<p>€8</p>`;
    expect(shelf(`<p>€12</p>${more}`, "/produto/cha-verde").isProduct).toBe(true);
    // The price is another product's, and the one above the heading is of the delivery.
    expect(shelf(more, "/produto/cha-verde").isProduct).toBe(false);
    expect(readShelf(`<p>Free delivery over €50</p><h1>Teas</h1>${more}`, `${S}/produto/chas`, D).isProduct).toBe(false);
    expect(readShelf(`<script type="application/ld+json">{"@type": "Product"}</script><h1>Chá</h1>`, `${S}/produto/cha-verde`, D).isProduct).toBe(true);
  });

  it("counts how often it says that it has none", () => {
    for (const none of [
      "No products were found matching your selection.", "Sorry, there are no products in this collection.", "We can’t find products matching the selection.", "0 products",
      "Non è stato trovato nessun prodotto che corrisponde alla tua selezione.", "Non ci sono prodotti in questa categoria", "No se han encontrado productos que se correspondan con tu selección.", "No hay productos disponibles todavía",
      "Aucun produit ne correspond à votre sélection.", "Il n'y a pas de produits dans cette catégorie", "Es wurden keine Produkte gefunden, die deiner Auswahl entsprechen.",
      "Nenhum produto foi encontrado que coincida com a sua selecção.", "Não existem produtos nesta categoria", "Geen producten gevonden die aan je zoekcriteria voldoen.", "Seçiminizle eşleşen ürün bulunamadı.",
      "This collection is empty.", "Questa categoria è al momento vuota", "Esta colección está vacía", "Cette collection est vide", "Diese Kategorie ist leider leer.", "Esta categoria está vazia", "Deze collectie is leeg", "Bu kategoride ürün bulunmamaktadır.",
      "No results found", "There are no matching products in this collection.", "No products have been added yet", "There are no products to list in this category.", "This collection is currently empty", "Nessun risultato trovato", "Keine Ergebnisse gefunden",
    ]) expect(shelf(`<p>${none}</p>`).none, none).toBe(1);
    for (const some of [
      "10 products", "1.200 products", "Aucun produit chimique", "No products tested on animals", "All our products", "Your basket is empty",
      // Of the products there are.
      "No products in this range contain palm oil.", "Aucun produit de cette gamme ne contient d'huile de palme.", "Nessun prodotto di questa linea contiene olio di palma.", "Ningún producto de esta línea contiene parafina.",
      "Keine Produkte aus Palmöl in dieser Linie.", "Nenhum produto desta linha contém parafina.", "Non ci sono prodotti chimici nei nostri saponi",
      "Nessun prodotto chimico presente nella formula.",
      // A range of things that are empty, or in Dutch of leather.
      "Browse our range of empty capsules for filling at home.", "Shop by category Empty bottles and jars", "Découvrez notre collection de vide-poches en cuir.", "La collection vide-poches", "Bekijk onze collectie riemen van echt leer.", "Deze collectie is echt leer.", "Onze collectie leer",
    ]) expect(shelf(`<p>${some}</p>`).none, some).toBe(0);
  });

  it("does not count what a filter has none of, nor what is not shown", () => {
    expect(shelf(`<label>Out of stock <span class="visually-hidden">Out of stock (0 products)</span></label><label>On offer <span>0 products</span></label>`).none).toBe(0);
    expect(shelf(`<div class="none" hidden><p>No products match your filters.</p></div><p style="color:red; display: none">No products found</p>`).none).toBe(0);
    expect(shelf(`<p class="was hidden">No products found</p><p>No products found`).none).toBe(2);
  });

  it("knows that it goes on, by a link in its menus or a button that loads more", () => {
    expect(shelf(`<nav><a href="?page=2">2</a></nav>`).more).toBe(true);
    expect(shelf(`<a href="/catalogo/chas/page/2/">Next</a>`).more).toBe(true);
    expect(shelf(`<button data-next-url="/catalogo/chas?page=2">Show more</button>`).more).toBe(true);
    expect(shelf(`<a href="/catalogo/chas?view=list">List</a><button data-url="/catalogo">All</button>`).more).toBe(false);
  });
});

describe("pageIsFor", () => {
  const topic = { query: "chá verde benefícios", offering: "Chá verde a granel" };
  const page = (path: string, title: string, main = "") => readPage(`${S}${path}`, shell(title, title, main), D);

  it("is true when the page's own name says so", () => {
    expect(pageIsFor(page("/catalogo/cha-verde", "Chá verde"), topic)).toBe(true);
    expect(pageIsFor(page("/produto/sencha", "Sencha, chá verde do Japão"), topic)).toBe(true);
  });

  const others = card("cafe-moido", "Café moído") + card("cacau", "Cacau") + card("caneca", "Caneca");

  it("does not answer for a category that does not name the product: it may well have it", () => {
    expect(pageIsFor(page("/catalogo/bebidas-quentes", "Bebidas quentes", others), topic)).toBeNull();
  });

  it("is not true for the page of everything because one of its products matches", () => {
    const mixed = page("/catalogo", "Catálogo", card("cha-verde-100g", "Chá verde") + others);
    expect(pageIsFor(mixed, topic)).toBe(false);
    expect(mayShow(mixed, topic)).toBe(true);
    expect(mayShow(page("/catalogo", "Catálogo", others), topic)).toBe(false);
    // A shop that sells little else: its catalogue is a page of green teas.
    const teas = card("cha-verde-100g", "Chá verde") + card("cha-verde-lima", "Chá verde com lima") + card("caneca", "Caneca");
    expect(pageIsFor(page("/catalogo", "Catálogo", teas), topic)).toBe(true);
  });

  describe("when no product on the page of everything says it is one", () => {
    // Coffees by the names a roaster gives them.
    const coffees = card("guji", "Guji") + card("huila", "Huila") + card("casa", "Espresso da casa");
    const coffee = { query: "como escolher café em grão", offering: "Café em grão" };

    it("does not answer when the page does speak of them", () => {
      expect(pageIsFor(page("/shop", "Shop", `<p>O nosso café em grão é torrado à segunda-feira.</p>${coffees}`), coffee)).toBeNull();
    });

    it("is false when the shop has a page of their own for them, in the menu or on the page", () => {
      const filters = `<ul><li>Café em grão</li><li>Chás</li></ul>${coffees}`;
      expect(pageIsFor(page("/shop", "Shop", filters), coffee)).toBeNull();
      const menu = shell("Shop", "Shop", filters).replace("<nav>", `<nav><a href="/categoria/cafe-em-grao">Café em grão</a>`);
      expect(pageIsFor(readPage(`${S}/shop`, menu, D), coffee)).toBe(false);
      expect(pageIsFor(page("/shop", "Shop", `<a href="/categoria/c-7">Café em grão</a>${filters}`), coffee)).toBe(false);
    });

    it("does not take a page for something else with their name in it for a page of their own", () => {
      const spoken = `<p>O nosso café em grão é torrado à segunda-feira.</p>${coffees}`;
      const other = `<a href="/categoria/moinhos-de-cafe-em-grao">Moinhos de café em grão</a>`;
      expect(pageIsFor(page("/shop", "Shop", `${other}${spoken}`), coffee)).toBeNull();
      // One link to the page calls it more than its name, the next one does not.
      const own = `<a href="/categoria/c-7">Ver todo o café em grão</a><a href="/categoria/c-7">Café em grão</a>`;
      expect(pageIsFor(page("/shop", "Shop", `${own}${spoken}`), coffee)).toBe(false);
    });

    it("may show them when its text has part of their name and no other page is theirs", () => {
      const teas = card("sencha", "Sencha") + card("gyokuro", "Gyokuro") + card("bancha", "Bancha");
      const grower = `<p>Chá de pequenos produtores.</p>${teas}`;
      expect(pageIsFor(page("/shop", "Shop", grower), topic)).toBe(false);
      expect(mayShow(page("/shop", "Shop", grower), topic)).toBe(true);
      expect(mayShow(page("/shop", "Shop", `<a href="/categoria/cha-verde">Chá verde</a>${grower}`), topic)).toBe(false);
      expect(mayShow(page("/shop", "Shop", teas), topic)).toBe(false);
    });

    it("is false when nothing on it speaks of them, a link to an article aside", () => {
      expect(pageIsFor(page("/shop", "Shop", coffees), coffee)).toBe(false);
      expect(pageIsFor(page("/shop", "Shop", `${coffees}<a href="/blog/cafe">Como guardar café em grão</a>`), coffee)).toBe(false);
    });
  });

  it("is never false for a page of which only the first part arrived", () => {
    const html = shell("Catálogo", "Catálogo", others);
    expect(pageIsFor(readPage(`${S}/catalogo`, html, D), topic)).toBe(false);
    expect(pageIsFor(readPage(`${S}/catalogo`, html, D, true), topic)).toBeNull();
    // Cut inside its menu: what is in there is still the menu's.
    const menu = `<title>Catálogo</title><nav>${others}`;
    expect(readPage(`${S}/catalogo`, menu, D, true).products).toEqual([]);
  });

  it("reads the offering when the search names no product", () => {
    expect(pageIsFor(page("/catalogo/chas", "Chás"), { query: "como dormir melhor", offering: "Chás e infusões" })).toBe(true);
    expect(pageIsFor(page("/catalogo", "Catálogo", others), { query: "como dormir melhor", offering: "Chás e infusões" })).toBe(false);
  });

  it("does not answer for a page it cannot tell by", () => {
    // Nothing names the product, as on an article written with no plan.
    expect(pageIsFor(page("/catalogo", "Catálogo", others), { query: "chá verde", offering: null })).toBeNull();
    // Never opened, or opened and showing no products it knows for one.
    expect(pageIsFor({ url: `${S}/catalogo`, title: "Catálogo" }, topic)).toBeNull();
    expect(pageIsFor(page("/shop", "Shop", `<a href="/shop/soy-candle">Soy candle</a><a href="/shop/wax-melts">Wax melts</a><a href="/shop/wicks">Wicks</a>`), topic)).toBeNull();
    // Too few to go by, a page that lists nothing, and one product's own page.
    expect(pageIsFor(page("/catalogo", "Catálogo", card("cafe-moido", "Café")), topic)).toBeNull();
    expect(pageIsFor(page("/contacto", "Contacto", others), topic)).toBeNull();
    expect(pageIsFor(page("/produto/luna", "Luna", others), topic)).toBeNull();
  });
});
