import { describe, expect, it } from "vitest";
import { addressNames, coversWords, identityWords, isListingView, namingWords, ownPageName, productWords, sameStem, shopPageAddress, shopPageKey, shopPageKind, withoutSiteName, type OwnPage } from "../own-page-names";

const S = "https://loja-verde.example";

describe("shopPageKind", () => {
  it.each([
    [`${S}/catalogo`, "catalogue"],
    [`${S}/loja/`, "catalogue"],
    [`${S}/en/shop`, "catalogue"],
    [`${S}/en/gb/shop`, "catalogue"],
    // Two letters are a language in front of a section, and a name behind one.
    [`${S}/it/categoria-prodotto/te`, "category"],
    [`${S}/category/tv`, "category"],
    [`${S}/collections/all`, "catalogue"],
    [`${S}/our-products.html`, "catalogue"],
    [`${S}/i-nostri-prodotti`, "catalogue"],
    [`${S}/os-nossos-produtos`, "catalogue"],
    [`${S}/boutique-en-ligne`, "catalogue"],
    [`${S}/shop-tv`, null],
    [`${S}/catalogo?utm_source=x`, "catalogue"],
    [`${S}/shop?orderby=price`, "catalogue"],
    [`${S}/catalogo/chas`, "category"],
    [`${S}/product-category/teas/green`, "category"],
    [`${S}/catalogo?categoria=chas`, "category"],
    [`${S}/teas/shop`, "category"],
    [`${S}/produto/cha-verde-100g`, "product"],
    [`${S}/collections/teas/products/green-tea`, "product"],
    [`${S}/product-page/green-tea`, "product"],
    // Behind the shop's own segment only: a post sits under these too.
    [`${S}/shop/p/green-tea`, "product"],
    [`${S}/store/item/green-tea`, "product"],
    [`${S}/`, null],
    // A file name is not a section: `/index.php/…` is every page of some sites.
    [`${S}/index.html`, null],
    [`${S}/index.php/blog/como-escolher-cha`, null],
    [`${S}/index.php/contacto`, null],
    [`${S}/index.php/shop/teas.html`, "category"],
    [`${S}/shop/index.html`, "catalogue"],
    [`${S}/blog/como-escolher-cha`, null],
    [`${S}/p/como-escolher-cha`, null],
    [`${S}/artikel/gruener-tee`, null],
    [`${S}/contacto`, null],
  ])("%s is %s", (url, kind) => {
    expect(shopPageKind(url)).toBe(kind);
  });
});

describe("sameStem", () => {
  it.each([["livro", "livros"], ["cha", "chas"], ["natural", "naturais"], ["vino", "vini"], ["candle", "candles"], ["creatina", "creatine"], ["physio", "physiotherapy"], ["knife", "knives"], ["loaf", "loaves"], ["tee", "gruntee"]])("%s and %s", (a, b) => {
    expect(sameStem(a, b)).toBe(true);
    expect(sameStem(b, a)).toBe(true);
  });
  it.each([["tea", "team"], ["shoe", "shop"], ["cha", "chave"], ["vitamin", "vitality"], ["cafe", "caves"], ["oil", "foil"]])("%s is not %s", (a, b) => {
    expect(sameStem(a, b)).toBe(false);
  });
});

describe("productWords", () => {
  it("is the part of the offering the reader also typed, from one thing in it", () => {
    expect(productWords("chá verde benefícios", "Catálogo de chá verde com aconselhamento personalizado")).toEqual(["cha", "verde"]);
    expect(productWords("how to choose a garden office", "Insulated garden offices, delivered")).toEqual(["garden", "offices"]);
    expect(productWords("tea for sleep", "Teas and infusions for sleep")).toEqual(["teas"]);
    expect(productWords("manteiga de cacau para cozinhar", "Manteiga de cacau biológica e farinhas")).toEqual(["manteiga", "cacau"]);
  });
  it("is empty when the search names nothing the offering does", () => {
    expect(productWords("como dormir melhor", "Chás e infusões")).toEqual([]);
    expect(productWords("shop online", "Online shop")).toEqual([]);
    expect(productWords("chá verde", null)).toEqual([]);
  });
});

describe("a shop page's address", () => {
  it("is one page however a link writes it, and a group asked for in the query is a page of its own", () => {
    expect(shopPageAddress(`${S}/produto/cha?ref=grid#fotos`)).toBe(`${S}/produto/cha`);
    expect(shopPageAddress(`${S}/catalogo/chas?sort=price`)).toBe(`${S}/catalogo/chas`);
    expect(shopPageAddress(`${S}/catalogo?categoria=chas#topo`)).toBe(`${S}/catalogo?categoria=chas`);
    const key = (path: string) => shopPageKey(`${S}${path}`, "loja-verde.example");
    expect(key("/catalogo?categoria=chas")).toBe(key("/catalogo/?utm_source=x&categoria=Chás"));
    expect(new Set(["/catalogo", "/catalogo?categoria=chas", "/catalogo?categoria=cafe"].map(key)).size).toBe(3);
    expect(key("/catalogo?orderby=price")).toBe(key("/catalogo"));
    // In another currency or language: on some sites, in every link.
    expect(key("/catalogo?currency=EUR")).toBe(key("/catalogo"));
    expect(key("/catalogo?locale=portuguese")).toBe(key("/catalogo"));
  });

  it("is not a page of its own on a listing's second page, nor for a filter or a search", () => {
    for (const path of ["/shop/page/2/", "/catalogo/chas/pagina/3", "/shop/teas?page=2", "/shop?paged=2", "/shop?filter_color=green", "/shop/?view=grid", "/shop?stock_status=instock", "/collections/teas?filter.v.price.gte=5", "/shop?s=tea&post_type=product"]) expect(isListingView(S + path), path).toBe(true);
    for (const path of ["/shop", "/catalogo/chas", "/shop?product_cat=green-tea", "/shop?filter=teas", "/shop/teas?lang=en", "/shop/pages", "/produto/pagina-em-branco"]) expect(isListingView(S + path), path).toBe(false);
  });

  it("is not a page of its own on a listing's second page, nor for a filter or a search", () => {
    for (const path of ["/shop/page/2/", "/catalogo/chas/pagina/3", "/shop/teas?page=2", "/shop?paged=2", "/shop?filter_color=green", "/shop/?view=grid", "/shop?stock_status=instock", "/collections/teas?filter.v.price.gte=5", "/shop?s=tea&post_type=product"]) expect(isListingView(S + path), path).toBe(true);
    for (const path of ["/shop", "/catalogo/chas", "/shop?product_cat=green-tea", "/shop?filter=teas", "/shop/teas?lang=en", "/shop/pages", "/produto/pagina-em-branco"]) expect(isListingView(S + path), path).toBe(false);
  });

  it("may ask for a group by its number, or by two letters", () => {
    for (const query of ["cat=12", "category_id=7", "product_cat=3", "categoria=9", "c=tv"]) expect(shopPageKind(`${S}/shop?${query}`), query).toBe("category");
    for (const query of ["page=2", "min_price=10", "add-to-cart=44", "cat=all"]) expect(shopPageKind(`${S}/shop?${query}`), query).toBe("catalogue");
    expect(new Set(["/shop", "/shop?cat=12", "/shop?cat=13"].map((path) => shopPageKey(S + path, "loja-verde.example"))).size).toBe(3);
    expect(addressNames(`${S}/shop?cat=tv`)).toEqual([["tv"]]);
  });

  it("names the page by its last part, and by the group", () => {
    expect(addressNames(`${S}/catalogo/bem-estar/chas-verdes`)).toEqual([["chas", "verdes"]]);
    expect(addressNames(`${S}/catalogo?categoria=chas-verdes`)).toEqual([["chas", "verdes"]]);
    expect(addressNames(`${S}/catalogo/c-12`)).toEqual([]);
  });
});

describe("ownPageName", () => {
  const site = { business: "Loja Verde", domain: "loja-verde.example" };
  const name = (page: OwnPage, others: OwnPage[] = []) => ownPageName(withoutSiteName(page, site), { domain: site.domain, others });

  it("is the page's heading, or its title without the shop's name", () => {
    expect(name({ url: `${S}/catalogo/chas`, title: "Comprar chá online | Loja Verde", h1: "Chás e infusões" })).toBe("Chás e infusões");
    expect(name({ url: `${S}/catalogo`, title: "Loja Verde | Catálogo", h1: null })).toBe("Catálogo");
    expect(name({ url: `${S}/catalogo`, title: "Loja Verde Lisboa - Catálogo", h1: null })).toBe("Catálogo");
    expect(name({ url: `${S}/catalogo`, title: "Teas &amp; mugs - loja-verde", h1: "Loja Verde" })).toBe("Teas & mugs");
  });

  it("does not take a heading every category page carries for one page's name", () => {
    const h1 = "Catálogo de produtos";
    const chas = { url: `${S}/catalogo/chas`, title: "Chás e infusões | Loja Verde", h1 };
    expect(name(chas, [chas, { url: `${S}/catalogo/canecas`, title: "Canecas | Loja Verde", h1 }])).toBe("Chás e infusões");
  });

  it("is null when the page only says whose it is", () => {
    expect(name({ url: `${S}/catalogo`, title: "Loja Verde", h1: "" })).toBeNull();
    expect(name({ url: `${S}/catalogo` })).toBeNull();
  });
});

describe("identityWords", () => {
  it("reads the title, the heading and the address, and a category in the query", () => {
    const words = identityWords({ url: `${S}/catalogo?categoria=chas-verdes&utm_source=mail`, title: "Catálogo", h1: null });
    expect(coversWords(words, namingWords("chá verde"))).toBe(true);
    expect(words).not.toContain("mail");
    // "Verde" is the shop's name here, not what the page is about.
    expect(identityWords(withoutSiteName({ url: `${S}/catalogo`, title: "Catálogo | Loja Verde" }, { business: "Loja Verde" }))).toEqual(["catalogo"]);
    expect(coversWords(words, [])).toBe(false);
  });
});
