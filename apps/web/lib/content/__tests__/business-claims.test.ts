import { describe, it, expect } from "vitest";
import {
  businessEvidence,
  businessClaimsNote,
  namesBusiness,
  removeUnsupportedBusinessClaims,
  unnamedBusinessNote,
  unsupportedClaim,
} from "@/lib/content/business-claims";
import { addCallToAction } from "@/lib/content/enrich/cta";
import type { SiteFacts } from "@/lib/ai/types";

const facts: SiteFacts = {
  pagesRead: 6,
  offerings: [{ name: "Boiler servicing", url: "https://acme-heating.example/boilers/" }],
  work: [],
  headings: [{ page: "Home", url: "https://acme-heating.example/", items: ["Gas Safe registered engineers", "Free quotes"] }],
  stated: [
    { kind: "founded", text: "Family run since 2004", source: "https://acme-heating.example/about/" },
    { kind: "location", text: "Based in Northampton", source: "https://acme-heating.example/contact/" },
  ],
  about: { text: "Hello, my name is Sam Reed and I have fitted boilers across Northamptonshire for twenty years with my brother.", source: "https://acme-heating.example/about/" },
  people: [{ name: "Sam Reed", role: "Director", source: "https://acme-heating.example/about/" }],
  pages: [{ role: "contact", name: "Contact", url: "https://acme-heating.example/contact/" }],
  conversion: { url: "https://acme-heating.example/contact/", check: "200" },
  notes: [],
};

const ev = businessEvidence({
  domain: "acme-heating.example",
  profile: { name: "Acme Heating", description: "Boiler servicing and repairs. Call 01604 555 010.", differentiators: ["5-year guarantee on installs"] },
  facts,
});

describe("unsupportedClaim", () => {
  it("keeps what the business's own pages and profile say", () => {
    expect(unsupportedClaim("Acme Heating has been family run since 2004.", ev)).toBeNull();
    expect(unsupportedClaim("Acme Heating is based in Northampton.", ev)).toBeNull();
    expect(unsupportedClaim("Call Acme Heating on 01604 555010 to book.", ev)).toBeNull();
    expect(unsupportedClaim("Our engineers are Gas Safe registered.", ev)).toBeNull();
    expect(unsupportedClaim("We give a 5 year guarantee on every install.", ev)).toBeNull();
    expect(unsupportedClaim("Ask us for a free quote.", ev)).toBeNull();
  });

  it("leaves advice alone: a sentence not about the business makes no claim about it", () => {
    expect(unsupportedClaim("A boiler should be serviced every 12 months by a registered engineer.", ev)).toBeNull();
    expect(unsupportedClaim("An unserviced boiler can put your warranty at risk.", ev)).toBeNull();
    expect(unsupportedClaim("Most boilers last 10 to 15 years.", ev)).toBeNull();
  });

  it("catches each kind of claim the business never made", () => {
    expect(unsupportedClaim("Call Acme Heating on 01632 960 123.", ev)?.kind).toBe("phone");
    expect(unsupportedClaim("Email jobs@acme-mail.example for a quote.", ev)?.kind).toBe("email");
    expect(unsupportedClaim("Acme Heating is at 14 Mill Lane, Bedford MK40 1AA.", ev)?.kind).toBe("address");
    expect(unsupportedClaim("Acme Heating has over 30 years of experience.", ev)?.kind).toBe("years");
    expect(unsupportedClaim("Acme Heating was founded in 1987.", ev)?.kind).toBe("years");
    expect(unsupportedClaim("We have completed more than 4,300 installations.", ev)?.kind).toBe("count");
    expect(unsupportedClaim("Acme Heating is headquartered in Leicester.", ev)?.kind).toBe("place");
    expect(unsupportedClaim("We offer a lifetime guarantee on all work.", ev)?.kind).toBe("offer");
    expect(unsupportedClaim("Our engineers are NICEIC approved.", ev)?.kind).toBe("accreditation");
  });

  it("does not take one figure for another: 20 years is not supported by 20 reviews", () => {
    const reviews = businessEvidence({ domain: "acme-heating.example", profile: { name: "Acme Heating", description: "Rated 4.9 from 20 reviews." }, facts: null });
    expect(unsupportedClaim("Acme Heating has 20 years of experience.", reviews)?.kind).toBe("years");
  });

  it("catches a pasted first-person bio and invented initials", () => {
    expect(unsupportedClaim("Hello, my name is Sam Reed, and I fit boilers.", ev)?.kind).toBe("bio");
    const initials = businessEvidence({ domain: "bta.example", profile: { name: "BTA Impianti" }, facts: null });
    expect(unsupportedClaim("BTA (Bergamo Tecnologie Avanzate) installa impianti dal 2010.", initials)?.kind).toBe("initials");
  });

  it("reads Italian claims", () => {
    const it = businessEvidence({ domain: "rossi.example", profile: { name: "Rossi Serramenti", description: "Serramenti in alluminio a Brescia dal 1995." }, facts: null });
    expect(unsupportedClaim("Rossi Serramenti lavora a Brescia dal 1995.", it)).toBeNull();
    expect(unsupportedClaim("Rossi Serramenti ha oltre 40 anni di esperienza nel settore.", it)?.kind).toBe("years");
    expect(unsupportedClaim("Rossi Serramenti ha sede a Verona.", it)?.kind).toBe("place");
    expect(unsupportedClaim("Offriamo una garanzia a vita su ogni finestra.", it)?.kind).toBe("offer");
  });
});

describe("the site's own text is evidence", () => {
  it("keeps a guarantee and a certification the site's pages state", () => {
    const bare = businessEvidence({ domain: "fresco-clima.example", profile: { name: "Fresco Clima" }, facts: null });
    const withText = businessEvidence({ domain: "fresco-clima.example", profile: { name: "Fresco Clima" }, facts: null, siteText: "Rilasciamo un rapporto certificato al termine di ogni intervento, con garanzia sia sul prodotto sia sull'installazione." });
    const sentence = "Fresco Clima lavora con personale certificato e offre garanzia su prodotto e installazione.";
    expect(unsupportedClaim(sentence, bare)).not.toBeNull();
    expect(unsupportedClaim(sentence, withText)).toBeNull();
  });
});

describe("the name of the page a reader is sent to is evidence", () => {
  // Joined by dots, a closing section's links read as one sentence about the
  // business: one word the check did not know, and all of them went.
  it("keeps the closing section's links when that page is called after an offer", () => {
    const shop = { domain: "groene-winkel.example", businessName: "Groene Winkel", language: "nl" };
    for (const name of ["Webshop met gratis verzending", "Catálogo com envio gratuito"]) {
      const conversion = { url: "https://groene-winkel.example/shop", check: "200", name };
      const { html } = addCallToAction("<p>Groene thee trekt kort.</p>", { ...shop, conversion: conversion.url, conversionName: name });
      expect(html).toContain(`">${name}</a> · <a href="https://groene-winkel.example">`);
      const evidence = (more: Partial<SiteFacts>) =>
        businessEvidence({ domain: shop.domain, profile: { name: shop.businessName }, facts: { ...facts, headings: [], conversion: null, ...more } });
      expect(removeUnsupportedBusinessClaims(html, evidence({ conversion }))).toEqual({ html, removed: [] });
      // The plan may send the reader to a page of its own, which the text links by name.
      expect(removeUnsupportedBusinessClaims(html, evidence({ briefPage: { ...conversion, offering: null } }))).toEqual({ html, removed: [] });
      expect(removeUnsupportedBusinessClaims(html, evidence({})).removed).toHaveLength(1);
    }
  });
});

describe("removeUnsupportedBusinessClaims", () => {
  it("takes out only the sentence, keeps the rest, drops a block left empty", () => {
    const html = [
      "<h2>Who services boilers near you?</h2>",
      "<p>Book a service once a year. Acme Heating has over 30 years of experience. It covers Northampton.</p>",
      "<p>Call Acme Heating on 01632 960 123.</p>",
      '<p>Read <a href="https://acme-heating.example/boilers/">our boiler page</a> for details.</p>',
    ].join("");
    const out = removeUnsupportedBusinessClaims(html, ev);
    expect(out.removed.map((r) => r.kind)).toEqual(["years", "phone"]);
    expect(out.html).toContain("<p>Book a service once a year. It covers Northampton.</p>");
    expect(out.html).not.toContain("01632");
    expect(out.html).toContain("<h2>Who services boilers near you?</h2>");
    expect(out.html).toContain('href="https://acme-heating.example/boilers/"');
  });

  it("changes nothing in a draft with no unsupported claim", () => {
    const html = "<p>Acme Heating has been family run since 2004.</p><ul><li>Gas Safe registered engineers.</li></ul>";
    expect(removeUnsupportedBusinessClaims(html, ev)).toEqual({ html, removed: [] });
  });

  it("tells the reviewer what was removed", () => {
    expect(businessClaimsNote([])).toBeNull();
    expect(businessClaimsNote([{ kind: "phone", claim: "01632 960 123", sentence: "Call us on 01632 960 123." }])).toMatch(/Removed 1 sentence .*"01632 960 123"/);
  });
});

describe("whether the article names the business", () => {
  const shop = businessEvidence({ domain: "a-loja-verde.example", profile: { name: "A Loja Verde" }, facts: null });

  it("reads the name through accents, case, grammar and the company form", () => {
    expect(namesBusiness("Na Loja Verde encontra as duas versões.", shop)).toBe(true);
    expect(namesBusiness("Peça ajuda à LOJA VERDE antes de comprar.", shop)).toBe(true);
    expect(namesBusiness("Acme Heating's engineers can check it.", { names: ["Acme Heating Ltd."] })).toBe(true);
    expect(namesBusiness("Bei Müller finden Sie beide.", { names: ["Muller GmbH"] })).toBe(true);
    expect(namesBusiness("緑の店では両方を扱っています。", { names: ["緑の店"] })).toBe(true);
    // No space before a name in Latin letters either.
    expect(namesBusiness("この記事ではAcmeの製品を紹介します。", { names: ["Acme"] })).toBe(true);
    expect(namesBusiness("您可以在Acme购买绿茶。", { names: ["Acme"] })).toBe(true);
    for (const form of ["GmbH & Co. KG", "e.K.", "S.n.c.", "S.r.l.", "S.L.U.", "N.V.", "Ltd. Şti.", "Oy", "Pty Ltd", "Pte. Ltd.", "Pvt Limited"]) {
      expect(namesBusiness("Bei Müller finden Sie beide.", { names: [`Müller ${form}`] }), form).toBe(true);
    }
  });

  it("does not take a word inside another, or \"we\", for the name", () => {
    expect(namesBusiness("Uma loja com chá verde.", shop)).toBe(false);
    expect(namesBusiness("We can help you choose.", { names: ["Acme"] })).toBe(false);
    expect(namesBusiness("The acmeist poets wrote plainly.", { names: ["Meist"] })).toBe(false);
  });

  it("drops only an article from the front of a name, and no part of a short one", () => {
    expect(namesBusiness("Keep tea in the house, away from light.", { names: ["Tea House"] })).toBe(false);
    expect(namesBusiness("Good food for a cat.", { names: ["Pet Food"] })).toBe(false);
    expect(namesBusiness("The best is the tea.", { names: ["The Spa"] })).toBe(false);
    expect(namesBusiness("Book a day at The Spa.", { names: ["The Spa"] })).toBe(true);
    expect(namesBusiness("Dal Forno Rosso esce caldo.", { names: ["Il Forno Rosso S.r.l."] })).toBe(true);
  });

  it("tells the reviewer that it did not find the name, which the closing section does not change", () => {
    const body = "<p>O chá escolhe-se pelo sabor.</p>";
    const closing = '<section class="cta"><h2>A Loja Verde</h2><p>a-loja-verde.example</p></section>';
    expect(unnamedBusinessNote(body + closing, shop)).toBe(
      `We did not find the business's name, "A Loja Verde", in the article's own text, before its closing section. Check that the text names the business where the reader decides what to do next.`,
    );
    expect(unnamedBusinessNote(body, shop)).toBe(
      `We did not find the business's name, "A Loja Verde", in the article's own text. Check that the text names the business where the reader decides what to do next.`,
    );
    // The name is there, as Polish declines it: the note may not say that it never is.
    expect(unnamedBusinessNote("<p>W Zielonym Sklepie znajdziesz obie.</p>", { names: ["Zielony Sklep"] })).not.toMatch(/never|does not name/);
    expect(unnamedBusinessNote(`<p>Na Loja Verde há dois tipos.</p>${closing}`, shop)).toBeNull();
    expect(unnamedBusinessNote(body, { names: [] })).toBeNull();
  });
});
