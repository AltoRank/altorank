import { describe, expect, it } from "vitest";
import { guessLocale, htmlLangOf } from "../locale-guess";
import { LANGUAGE_OPTIONS, MARKET_OPTIONS, resolveLocale } from "../locale";

// A failed site read used to start the wizard on English / Global. The page's
// own `lang` and its country domain say better (UX audit 2026-10-12, #15).
describe("guessing language and market when the site read fails", () => {
  it("reads the lang off the html tag, whatever the quoting", () => {
    expect(htmlLangOf('<!doctype html><html lang="it-IT" class="x"><head>')).toBe("it-IT");
    expect(htmlLangOf("<html class='a' lang='tr'>")).toBe("tr");
    expect(htmlLangOf("<HTML LANG=de_DE>")).toBe("de-DE");
    expect(htmlLangOf("<html><body lang=\"fr\">")).toBeNull();
    expect(htmlLangOf("")).toBeNull();
    expect(htmlLangOf(null)).toBeNull();
  });

  it("takes the market from the country domain and the language from the page", () => {
    expect(guessLocale({ domain: "acme-clinic.example.it" })).toEqual({ language: "Italian", country: "Italy" });
    expect(guessLocale({ domain: "acme.com.tr" })).toEqual({ language: "Turkish", country: "Turkey" });
    expect(guessLocale({ domain: "https://www.acme.de/" })).toEqual({ language: "German", country: "Germany" });
    expect(guessLocale({ domain: "acme.fr" })).toEqual({ language: "French", country: "France" });
    expect(guessLocale({ domain: "acme.es" })).toEqual({ language: "Spanish", country: "Spain" });
    expect(guessLocale({ domain: "acme.co.uk" })).toEqual({ language: "English (UK)", country: "United Kingdom" });
    // An English page on an Italian domain: written in English, sold in Italy.
    expect(guessLocale({ htmlLang: "en", domain: "acme.it" })).toEqual({ language: "English", country: "Italy" });
  });

  it("uses the page's region, or the language's own country, on a .com", () => {
    expect(guessLocale({ htmlLang: "de-DE", domain: "acme.com" })).toEqual({ language: "German", country: "Germany" });
    expect(guessLocale({ htmlLang: "it", domain: "acme.com" })).toEqual({ language: "Italian", country: "Italy" });
    expect(guessLocale({ htmlLang: "pt-BR", domain: "acme.com" })).toEqual({ language: "Portuguese", country: "Brazil" });
    expect(guessLocale({ htmlLang: "en-GB", domain: "acme.com" })).toEqual({ language: "English (UK)", country: "United Kingdom" });
  });

  it("guesses nothing when the defaults are already the honest answer", () => {
    expect(guessLocale({ domain: "acme.com" })).toBeNull();
    expect(guessLocale({ htmlLang: "en", domain: "acme.com" })).toBeNull();
    expect(guessLocale({ htmlLang: "xx-ZZ", domain: "acme.io" })).toBeNull();
    // A page that names its region is taken at its word.
    expect(guessLocale({ htmlLang: "en-US", domain: "acme.io" })).toEqual({ language: "English", country: "United States" });
    expect(guessLocale({ htmlLang: "xx", domain: "acme.example" })).toBeNull();
  });

  // Two real .pk signups (2026-11) were saved on US
  // search data: .pk had no market, so the guess fell to English / Global.
  it("puts an English site on a .pk or .in domain in Pakistan or India, in English", () => {
    expect(guessLocale({ htmlLang: "en", domain: "agency.com.pk" })).toEqual({ language: "English", country: "Pakistan" });
    expect(guessLocale({ htmlLang: "en-US", domain: "acme.com.pk" })).toEqual({ language: "English", country: "Pakistan" });
    expect(guessLocale({ domain: "acme.pk" })).toEqual({ language: "English (PK)", country: "Pakistan" });
    expect(guessLocale({ htmlLang: "en-PK", domain: "acme.com" })).toEqual({ language: "English (PK)", country: "Pakistan" });
    // India: English unless the page says Hindi, never Hindi by default.
    expect(guessLocale({ htmlLang: "en", domain: "acme.co.in" })).toEqual({ language: "English", country: "India" });
    expect(guessLocale({ domain: "acme.in" })).toEqual({ language: "English (IN)", country: "India" });
    expect(guessLocale({ htmlLang: "en-IN", domain: "acme.com" })).toEqual({ language: "English (IN)", country: "India" });
    expect(guessLocale({ htmlLang: "hi", domain: "acme.in" })).toEqual({ language: "Hindi", country: "India" });

    expect(resolveLocale("English", "Pakistan")).toEqual({ language: "en", locationCode: 2586 });
    expect(resolveLocale("English (PK)", "Pakistan")).toEqual({ language: "en-pk", locationCode: 2586 });
    expect(resolveLocale("English", "India")).toEqual({ language: "en", locationCode: 2356 });
    expect(resolveLocale("English (IN)", "India")).toEqual({ language: "en-in", locationCode: 2356 });
  });

  it("only ever returns labels the wizard's selects hold, which save to the right codes", () => {
    for (const domain of ["a.it", "a.tr", "a.de", "a.fr", "a.es", "a.nl", "a.pl", "a.se", "a.pt", "a.br", "a.mx", "a.jp", "a.ua", "a.il", "a.com.pk", "a.co.in"]) {
      const g = guessLocale({ domain });
      expect(g, domain).not.toBeNull();
      expect(LANGUAGE_OPTIONS.map((o) => o.label), domain).toContain(g!.language);
      expect(MARKET_OPTIONS.map((o) => o.label), domain).toContain(g!.country);
    }
    expect(resolveLocale("Italian", "Italy")).toEqual({ language: "it", locationCode: 2380 });
    expect(resolveLocale("Turkish", "Turkey")).toEqual({ language: "tr", locationCode: 2792 });
  });

  it("sends a site on a country's own ending to that country, in the page's language", () => {
    expect(guessLocale({ domain: "acme.hr" })).toEqual({ language: "Croatian", country: "Croatia" });
    expect(guessLocale({ htmlLang: "de", domain: "acme.ch" })).toEqual({ language: "German", country: "Switzerland" });
    expect(guessLocale({ htmlLang: "fr", domain: "acme.ch" })).toEqual({ language: "French", country: "Switzerland" });
    expect(guessLocale({ htmlLang: "fr", domain: "acme.be" })).toEqual({ language: "French", country: "Belgium" });
    expect(guessLocale({ htmlLang: "de-AT", domain: "acme.com" })).toEqual({ language: "German (AT)", country: "Austria" });
    expect(guessLocale({ htmlLang: "es-CO", domain: "acme.com" })).toEqual({ language: "Spanish (CO)", country: "Colombia" });
    expect(guessLocale({ domain: "acme.ie" })).toEqual({ language: "English (IE)", country: "Ireland" });
    // .co is sold as a general ending: it says nothing about Colombia.
    expect(guessLocale({ htmlLang: "en", domain: "acme.co" })).toBeNull();

    expect(resolveLocale("German", "Switzerland")).toEqual({ language: "de", locationCode: 2756 });
    expect(resolveLocale("Spanish (CO)", "Colombia")).toEqual({ language: "es-co", locationCode: 2170 });
    expect(resolveLocale("German (AT)", "Austria")).toEqual({ language: "de-at", locationCode: 2040 });
  });
});
