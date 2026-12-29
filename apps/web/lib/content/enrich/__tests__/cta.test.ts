import { describe, it, expect } from "vitest";
import { htmlToTiptapJson } from "@/lib/ai/tiptap";
import { tiptapToHtml } from "@/lib/cms/html";
import { addCallToAction, closingHeading } from "../cta";

describe("cta", () => {
  it("appends a section with a heading, one sentence and a link to the domain", () => {
    const { html, added } = addCallToAction("<p>Body.</p>", { domain: "https://www.Example.com/", businessName: "Example Ltd" });
    expect(added).toBe(true);
    expect(html).toContain('<section class="cta"><h2 id="learn-more-about-example-ltd">Learn more about Example Ltd</h2>');
    expect(html).toContain('This article is published by Example Ltd. Visit <a href="https://example.com">example.com</a>.');
    expect(html.indexOf("<section")).toBeGreaterThan(html.indexOf("Body."));
  });

  it("falls back to the host when no business name is known", () => {
    const { html } = addCallToAction("<p>x</p>", { domain: "example.com" });
    expect(html).toContain("Learn more about example.com");
  });

  it("does nothing when disabled, without a domain, or when a CTA exists", () => {
    expect(addCallToAction("<p>x</p>", { enabled: false, domain: "a.com" }).added).toBe(false);
    expect(addCallToAction("<p>x</p>", {}).added).toBe(false);
    const once = addCallToAction("<p>x</p>", { domain: "a.com" }).html;
    expect(addCallToAction(once, { domain: "a.com" }).added).toBe(false);
  });

  it("never states an offer or a price", () => {
    const { html } = addCallToAction("<p>x</p>", { domain: "a.com", businessName: "Acme" });
    expect(html).not.toMatch(/free|trial|demo|€|\$|discount|book/i);
  });

  // A shop's first article closed on nothing: the section was left out with
  // its sentences, and the shop's name went with it.
  describe("in a language the locale contract does not describe", () => {
    it("closes on the business's name and links, with no sentence", () => {
      const { html, added } = addCallToAction("<p>Corpo.</p>", {
        domain: "https://www.loja-verde.example/",
        businessName: "Loja Verde",
        language: "pt",
        service: { name: "Chás e infusões", url: "https://loja-verde.example/catalogo/chas" },
        conversion: "https://loja-verde.example/catalogo",
        conversionName: "Catálogo",
      });
      expect(added).toBe(true);
      expect(html).toBe(
        '<p>Corpo.</p>\n<section class="cta"><h2 id="loja-verde">Loja Verde</h2><p>' +
          '<a href="https://loja-verde.example/catalogo/chas">Chás e infusões</a> · ' +
          '<a href="https://loja-verde.example/catalogo">Catálogo</a> · ' +
          '<a href="https://loja-verde.example">loja-verde.example</a></p></section>\n',
      );
    });

    it("links each page once, and falls back to the address where a page has no name", () => {
      const { html } = addCallToAction("<p>x</p>", {
        domain: "loja-verde.example",
        businessName: "Loja Verde",
        language: "pt",
        service: { name: "Catálogo", url: "https://loja-verde.example/catalogo" },
        conversion: "https://www.loja-verde.example/catalogo/",
      });
      expect(html.match(/<a /g)).toHaveLength(2);
      expect(addCallToAction("<p>x</p>", { domain: "loja-verde.example", language: "pt", conversion: "tel:+351 210 000 000" }).html).toContain(
        '<h2 id="loja-verde-example">loja-verde.example</h2><p><a href="tel:+351 210 000 000">+351 210 000 000</a> · ',
      );
    });

    it("is still off when the owner turned it off", () => {
      expect(addCallToAction("<p>x</p>", { enabled: false, domain: "loja-verde.example", businessName: "Loja Verde", language: "pt" }).added).toBe(false);
    });
  });

  // The editor keeps the section's heading and links, and not the section.
  it("does not close a stored article a second time, in any language", () => {
    for (const language of ["en", "tr", "pt", "ja"]) {
      for (const conversion of [null, "tel:+351 210 000 000", "https://www.loja-verde.example/contacto", "https://booking.example/loja-verde"]) {
        const opts = { domain: "loja-verde.example", businessName: "Loja Verde", language, conversion };
        const stored = tiptapToHtml(htmlToTiptapJson(addCallToAction("<h2>Chá</h2><p>Corpo.</p>", opts).html));
        expect(stored, language).not.toContain("<section");
        expect(addCallToAction(stored, opts), `${language} ${conversion}`).toEqual({ html: stored, added: false });
      }
    }
  });

  it("closes an article that ends in a section about something else, or that sends no one to the site", () => {
    const opts = { domain: "loja-verde.example", businessName: "Loja Verde", language: "pt" };
    const link = '<a href="https://loja-verde.example">loja-verde.example</a>';
    expect(addCallToAction(`<h2>Loja Verde</h2><p>${link}</p><h2>Chá</h2><p>${link}</p>`, opts).added).toBe(true);
    expect(addCallToAction('<h2>Loja Verde</h2><p>Leia <a href="https://revista.example/cha">a revista</a>.</p>', opts).added).toBe(true);
    // A section of the owner's under the shop's name, that says where to call or write, closes it.
    for (const href of ["tel:+351210000000", "mailto:ola@loja-verde.example"]) expect(addCallToAction(`<h2>Loja Verde</h2><p><a href="${href}">Fale connosco</a></p>`, opts).added, href).toBe(false);
  });

  it("gives its heading an id no other has", () => {
    const { html } = addCallToAction('<h2 id="section">緑茶の選び方</h2><p>x</p><h2 id="section-2">保存方法</h2><p>x</p>', { domain: "midori.example", businessName: "緑の店", language: "ja" });
    expect(html).toContain('<h2 id="section-3">緑の店</h2>');
  });

  it("writes the heading the outline was told, in every language", () => {
    for (const language of ["en", "it", "tr", "pt", "ja", null]) {
      const opts = { domain: "acme.example", businessName: " Acme &  Sons ", language };
      const heading = closingHeading(opts)!;
      expect(heading, String(language)).toContain("Acme & Sons");
      expect(addCallToAction("<p>x</p>", opts).html, String(language)).toContain(`>${heading.replace("&", "&amp;")}</h2>`);
    }
  });
});
