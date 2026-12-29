import { describe, expect, it } from "vitest";
import { describeGeneralLinks, generalLinkNote, type GeneralLinkOptions } from "../link-text";

// The shops are invented; the fault is a first article's: the plan's wording
// for the offering, on two links to the page of everything.

const D = "loja-verde.example";
const S = `https://${D}`;
const item = (...words: string[]) => ({ url: `${S}/produto/${words.join("-")}`, words });
const NO_TEA = [item("cafe", "moido"), item("cacau", "puro"), item("caneca", "azul")];
const page = (path: string, title: string, products = NO_TEA) => ({ url: `${S}${path}`, title, h1: null, products });

const shop = (query: string, offering: string, over: Partial<GeneralLinkOptions> = {}): GeneralLinkOptions => ({
  domain: D, business: "Loja Verde", topic: { query, offering }, pages: [page("/shop", "Shop")], ...over,
});
const pt = shop("chá verde benefícios", "Catálogo de chá verde com aconselhamento personalizado", { pages: [page("/catalogo", "Catálogo de bebidas")] });
const en = shop("best loose leaf teas", "Loose leaf teas with personal advice", { business: "Green Shop", pages: [page("/shop", "Shop all drinks")] });
const link = (path: string, text: string) => `<a href="${S}${path}">${text}</a>`;
/** A sentence with `[a link]` in it, as it reads afterwards: brackets on what is still a link. */
const after = (opts: GeneralLinkOptions, path: string, sentence: string) =>
  describeGeneralLinks(sentence.replace(/\[(.*)\]/, (_, text) => link(path, text)), opts).html.replace(/<a[^>]*>(.*?)<\/a>/g, "[$1]");

describe("describeGeneralLinks", () => {
  it.each([
    ["[catálogo de chá verde]", "[catálogo] de chá verde"],
    ["Veja o [catálogo de chá verde com aconselhamento personalizado].", "Veja o [catálogo] de chá verde com aconselhamento personalizado."],
    ["[o nosso catálogo de chá verde da Loja Verde]", "o nosso [catálogo] de chá verde da Loja Verde"],
    ["[loja online de chá verde]", "[loja] online de chá verde"],
    ["[gama completa de chá verde]", "[gama] completa de chá verde"],
    ["[catálogo com aconselhamento personalizado]", "[catálogo] com aconselhamento personalizado"],
  ])("keeps the link on the listing it names: %s", (text, reads) => {
    expect(after(pt, "/catalogo", text)).toBe(reads);
  });

  it.each([
    ["[our loose leaf teas range]", "our loose leaf teas [range]"],
    ["[our range of loose leaf teas]", "our [range] of loose leaf teas"],
    ["Open [a loose leaf tea catalogue].", "Open a loose leaf tea [catalogue]."],
    ["[a selection of loose teas with personal advice]", "a [selection] of loose teas with personal advice"],
    ["[our <strong>loose&nbsp;teas shop</strong> online]", "our <strong>loose&nbsp;teas [shop]</strong> online"],
    ["[our loose tea online shop]", "our loose tea online [shop]"],
  ])("and %s, where the subject may come first", (text, reads) => {
    expect(after(en, "/shop", text)).toBe(reads);
  });

  // Each of these read wrong, or said something else, when the subject was
  // taken out of the link instead.
  it.each<[string, GeneralLinkOptions, string, string]>([
    ["a condition the sentence turns on", shop("nut free bread", "Nut-free bread"), "With a nut allergy, start with [our nut-free range].", "With a nut allergy, start with our nut-free [range]."],
    ["what to leave out", shop("tea without caffeine", "Products without caffeine"), "At night, choose [products without caffeine].", "At night, choose [products] without caffeine."],
    ["the first of its kind", shop("green tea", "Green tea"), "This is [the only green tea shop in Leeds].", "This is the only green tea [shop] in Leeds."],
    ["one word of a pair", shop("green tea", "Green tea"), "See [our black and green tea collection].", "See our black and green tea [collection]."],
    ["one word of a German pair", shop("grüner Tee", "Grüntee"), "[Unser Schwarz- und Grüntee-Sortiment]", "Unser Schwarz- und Grüntee-[Sortiment]"],
    ["words that go on after it", shop("olio extravergine", "Olio extravergine"), "La [gamma di olio extravergine] e di aceto", "La [gamma] di olio extravergine e di aceto"],
  ])("changes no word, for a sentence needs them: %s", (_, opts, text, reads) => {
    expect(after(opts, "/shop", text)).toBe(reads);
  });

  it.each([
    ["it", shop("olio d'oliva", "Olio d'oliva con consulenza"), "[catalogo dell'olio con consulenza personalizzata]", "[catalogo] dell'olio con consulenza personalizzata"],
    ["it", shop("tè verde", "Tè verde"), "[selezione di tè verdi]", "[selezione] di tè verdi"],
    ["es", shop("té verde", "Té verde"), "[selección de té verde]", "[selección] de té verde"],
    ["fr", shop("thé vert", "Thé vert"), "[notre sélection de thés verts]", "notre [sélection] de thés verts"],
    ["de", shop("grüner Tee", "Grüner Tee"), "[Auswahl an grünem Tee]", "[Auswahl] an grünem Tee"],
    ["tr", shop("yeşil çay", "Yeşil çay"), "[yeşil çay ürünleri]", "yeşil çay [ürünleri]"],
    ["tr", shop("yeşil çay", "Yeşil çay"), "[yeşil çay kataloğumuz]", "yeşil çay [kataloğumuz]"],
    ["pt", shop("chá verde", "Chá verde"), "[seleção de chás verdes]", "[seleção] de chás verdes"],
    ["nl", shop("groene thee", "Groene thee"), "[onze collectie van groene thee]", "onze [collectie] van groene thee"],
    // In Dutch the subject follows with no "of" before it.
    ["nl", shop("beste wandlampen", "Wandlampen"), "Bekijk [ons assortiment wandlampen].", "Bekijk ons [assortiment] wandlampen."],
    ["nl", shop("beste wandlampen", "Wandlampen"), "[onze collectie messing wandlampen]", "onze [collectie] messing wandlampen"],
    ["nl", shop("beste wandlampen", "Wandlampen"), "[bekijk ons hele assortiment]", "[bekijk ons hele assortiment]"],
  ])("knows what a listing is called in %s", (_, opts, text, reads) => {
    expect(after(opts, "/shop", text)).toBe(reads);
  });

  it("leaves the subject's bare name a link, for the reviewer to check", () => {
    for (const text of ["chá verde", "Chás <em>verdes</em>"]) {
      expect(describeGeneralLinks(link("/catalogo", text), pt)).toEqual({ html: link("/catalogo", text), miscalled: [{ url: `${S}/catalogo`, said: text.replace(/<\/?em>/g, " ").replace(/ +/g, " ").trim(), kept: null }] });
    }
    // More than the name is a sentence's own business, and no word at all is no name.
    for (const text of ["comprar chá verde", "→"]) expect(describeGeneralLinks(link("/catalogo", text), pt).miscalled, text).toEqual([]);
  });

  it.each([
    [shop("best soy candles", "Soy candles"), "our soy candles"],
    [shop("best soy candles", "Soy candles"), "all soy candles online"],
    [shop("babytragen test", "Babytragen"), "unsere Babytragen"],
    [shop("quel carnet choisir", "Carnets"), "nos carnets"],
    [shop("beste wandlampen", "Wandlampen"), "onze wandlampen"],
    [shop("vliesbehang", "Vliesbehang"), "ons vliesbehang"],
  ])("and the name with \"our\" before it: %#", (opts, text) => {
    expect(describeGeneralLinks(link("/shop", text), opts)).toEqual({ html: link("/shop", text), miscalled: [{ url: `${S}/shop`, said: text, kept: null }] });
  });

  it("leaves what is no name of it, and no more than \"our\"", () => {
    for (const text of ["shop soy candles", "our story", "our range", "browse all"]) {
      expect(describeGeneralLinks(link("/shop", text), shop("best soy candles", "Soy candles")), text).toEqual({ html: link("/shop", text), miscalled: [] });
    }
  });

  it.each([
    [pt, "/catalogo", "[o nosso catálogo completo]"],
    [pt, "/catalogo", "[bebidas]"],
    [pt, "/catalogo", "[Loja Verde]"],
    [pt, "/catalogo", "[comprar chá verde na nossa loja]"],
    [pt, "/catalogo", "[fale connosco para receber aconselhamento]"],
    [en, "/shop", "[buy loose leaf teas online]"],
    [en, "/shop", "[order loose leaf teas from our shop]"],
    [en, "/shop", "[our shop has loose leaf teas]"],
    [en, "/shop", "[the shop in Leeds]"],
    [en, "/shop", "[a shop and café]"],
  ])("leaves words that are true of a shop: %#", (opts, path, text) => {
    expect(after(opts, path, text)).toBe(text);
  });

  it("leaves the business's own name, whatever it says", () => {
    const candles = shop("soy candles", "Soy candles", { business: "The Candle Shop" });
    expect(after(candles, "/shop", "At [The Candle Shop]")).toBe("At [The Candle Shop]");
    expect(after(candles, "/shop", "[The Candle Shop's range of soy candles]")).toBe("The Candle Shop's [range] of soy candles");
    // Said without its company form, or its article.
    for (const business of ["The Candle Shop Ltd", "The Candle Shop, S.r.l."]) {
      expect(after({ ...candles, business }, "/shop", "[The Candle Shop's range]")).toBe("[The Candle Shop's range]");
      expect(after({ ...candles, business }, "/shop", "[our Candle Shop's story]")).toBe("[our Candle Shop's story]");
    }
    const coffee = shop("caffè in grani", "Caffè in grani", { business: "Il Negozio del Caffè" });
    expect(after(coffee, "/shop", "Da [Il Negozio del Caffè]")).toBe("Da [Il Negozio del Caffè]");
  });

  it("holds a link that is not closed, and one with a sign in its title, to itself", () => {
    const open = `<p><a href="${S}/catalogo">a nossa gama de chá verde</p><p>Leia <a href="${S}/blog/guardar">como guardar</a> primeiro, e veja o ${link("/catalogo", "catálogo de chá verde")}.</p>`;
    expect(describeGeneralLinks(open, pt).html).toBe(open.replace(link("/catalogo", "catálogo de chá verde"), `${link("/catalogo", "catálogo")} de chá verde`));
    const titled = `<a href="${S}/catalogo" title="Loja > Chá">catálogo de chá verde</a>`;
    expect(describeGeneralLinks(titled, pt)).toEqual({
      html: `<a href="${S}/catalogo" title="Loja > Chá">catálogo</a> de chá verde`,
      miscalled: [{ url: `${S}/catalogo`, said: "catálogo de chá verde", kept: "catálogo" }],
    });
    const spanned = `<a href="${S}/catalogo"><span title="Loja > catálogo de chá verde">catálogo de chá verde</span></a>`;
    expect(describeGeneralLinks(spanned, pt).html).toBe(`<span title="Loja > catálogo de chá verde"><a href="${S}/catalogo">catálogo</a> de chá verde</span>`);
  });

  it("leaves every page that is not one of the shop's general ones", () => {
    const html = `<p>${["/catalogo/cafe", "/catalogo?categoria=cafe", "/catalogo?cat=12", "/blog/catalogo-de-cha-verde", "/produto/cafe-moido", "/loja"].map((p) => link(p, "catálogo de chá verde")).join(" ")} <a href="https://estudo.example/catalogo">catálogo de chá verde</a></p>`;
    expect(describeGeneralLinks(html, pt)).toEqual({ html, miscalled: [] });
  });

  it("leaves the words the owner chose for the page", () => {
    const ownerAnchors = [{ url: `${S}/catalogo/`, anchors: ["Catálogo de chá verde da casa"] }];
    expect(after({ ...pt, ownerAnchors }, "/catalogo", "[catálogo de chá verde da casa]")).toBe("[catálogo de chá verde da casa]");
    expect(after({ ...pt, ownerAnchors }, "/catalogo", "[catálogo de chá verde]")).toBe("[catálogo] de chá verde");
  });

  it("does not count what the page's own name says", () => {
    const drinks = { ...pt, topic: { query: "bebidas quentes", offering: "Catálogo de bebidas quentes" } };
    expect(after(drinks, "/catalogo", "[catálogo de bebidas]")).toBe("[catálogo de bebidas]");
    expect(after(drinks, "/catalogo", "[catálogo de bebidas quentes]")).toBe("[catálogo] de bebidas quentes");
  });
});

describe("generalLinkNote", () => {
  it("tells the reviewer what each link said, what is left of it, and what to check", () => {
    expect(generalLinkNote([])).toBeNull();
    const { miscalled } = describeGeneralLinks(`${link("/catalogo", "catálogo de chá verde")} ${link("/catalogo", "chá verde")}`, pt);
    expect(generalLinkNote(miscalled.slice(0, 1))).toBe(
      `A link to the page of everything the shop sells (${S}/catalogo) called it a page of one thing: "catálogo de chá verde" is now a link on "catálogo" only. The words are unchanged: check that they are true of the shop.`,
    );
    expect(generalLinkNote(miscalled)).toBe(
      `2 links to the page of everything the shop sells (${S}/catalogo) called it a page of one thing: "catálogo de chá verde" is now a link on "catálogo" only; "chá verde" was left as it is. The words are unchanged: check that they are true of the shop.`,
    );
  });
});
