import { describe, it, expect } from "vitest";
import { resolveLocale, localeLabels, marketName, researchMarket, MARKET_OPTIONS, LANGUAGE_OPTIONS, GLOBAL_MARKET } from "../locale";
import { LOCALES } from "@/lib/seo/locales";

describe("resolveLocale", () => {
  it("maps the wizard's default labels to en / US", () => {
    expect(resolveLocale("English", GLOBAL_MARKET)).toEqual({ language: "en", locationCode: 2840 });
  });
  it("lets the market decide the location when it is a known country", () => {
    expect(resolveLocale("Italian", "Italy")).toEqual({ language: "it", locationCode: 2380 });
    expect(resolveLocale("English", "United Kingdom")).toEqual({ language: "en", locationCode: 2826 });
  });
  it("tolerates codes and casing", () => {
    expect(resolveLocale("it", "italy").language).toBe("it");
    expect(resolveLocale("ENGLISH", "").locationCode).toBe(2840);
  });
  it("never writes a label into the code column", () => {
    const r = resolveLocale("Klingon", "Qo'noS");
    expect(r.language).toBe("en");
    expect(typeof r.locationCode).toBe("number");
  });
  it("round-trips through localeLabels", () => {
    const r = resolveLocale("German", "Germany");
    expect(localeLabels(r.language, r.locationCode)).toEqual({ language: "German", country: "Germany" });
    expect(localeLabels("en", 2840).country).toBe(GLOBAL_MARKET);
  });
  it("offers Global first and every language once", () => {
    expect(MARKET_OPTIONS[0].label).toBe(GLOBAL_MARKET);
    expect(new Set(LANGUAGE_OPTIONS.map((o) => o.code)).size).toBe(LANGUAGE_OPTIONS.length);
    // India has two languages (Hindi, English) and is one market.
    const labels = MARKET_OPTIONS.map((m) => m.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(MARKET_OPTIONS.find((m) => m.label === "India")?.locationCode).toBe(2356);
    expect(MARKET_OPTIONS.find((m) => m.label === "Pakistan")?.locationCode).toBe(2586);
  });
  it("reopens a Pakistan or India workspace on its market, not Global", () => {
    expect(localeLabels("en", 2586)).toEqual({ language: "English", country: "Pakistan" });
    expect(localeLabels("en-in", 2356)).toEqual({ language: "English (IN)", country: "India" });
  });
  it("keeps every locale key inside the workspaces.language constraint (migration 049)", () => {
    for (const o of LANGUAGE_OPTIONS) expect(o.code).toMatch(/^[a-z]{2}(-[a-z]{2})?$/);
  });
});

// 2026-12-11: the screen said "Croatian · Croatia" and "Spanish · Colombia"
// over research run on the United States' and Spain's results.
describe("the markets a site can name", () => {
  it("researches a site in its own country, in its own language", () => {
    expect(resolveLocale("Croatian", "Croatia")).toEqual({ language: "hr", locationCode: 2191 });
    expect(resolveLocale("Spanish", "Colombia")).toEqual({ language: "es", locationCode: 2170 });
    expect(resolveLocale("German", "Switzerland")).toEqual({ language: "de", locationCode: 2756 });
    expect(resolveLocale("French", "Belgium")).toEqual({ language: "fr", locationCode: 2056 });
    expect(resolveLocale("English", "Ireland")).toEqual({ language: "en", locationCode: 2372 });
  });

  it("leaves a language's plain label on the entry it always resolved to", () => {
    expect(resolveLocale("Spanish", "")).toEqual({ language: "es", locationCode: 2724 });
    expect(resolveLocale("German", "")).toEqual({ language: "de", locationCode: 2276 });
    expect(resolveLocale("French", "")).toEqual({ language: "fr", locationCode: 2250 });
    expect(resolveLocale("Dutch", "")).toEqual({ language: "nl", locationCode: 2528 });
    expect(resolveLocale("English", "")).toEqual({ language: "en", locationCode: 2840 });
  });

  it("lists each country once, however many languages it has", () => {
    const labels = MARKET_OPTIONS.map((m) => m.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.filter((l) => l === "Switzerland")).toHaveLength(1);
    expect(new Set(Object.values(LOCALES).map((e) => e.label)).size).toBe(Object.keys(LOCALES).length);
  });
});

describe("researchMarket", () => {
  it("says what the profile says when we have both", () => {
    expect(researchMarket("Croatian", "Croatia")).toEqual({ language: "Croatian", country: "Croatia", exact: true, note: null });
    expect(researchMarket("English", "United States")).toMatchObject({ country: "United States", exact: true });
    expect(researchMarket("English", GLOBAL_MARKET)).toMatchObject({ language: "English", country: GLOBAL_MARKET, exact: true });
    expect(researchMarket("", "")).toMatchObject({ language: "English", country: GLOBAL_MARKET, exact: true });
  });

  it("names the country research would use when we have none for the one named", () => {
    const m = researchMarket("Spanish", "Ecuador");
    expect(m).toMatchObject({ language: "Spanish", country: "Spain", exact: false });
    expect(m.note).toBe("We have no search data for Ecuador yet, so research would use search data for Spain. Pick the closest language and market before we start.");
  });

  it("names the language the articles would be in when we do not write the one named", () => {
    const m = researchMarket("Bengali", "Bangladesh");
    expect(m).toMatchObject({ language: "English", country: GLOBAL_MARKET, exact: false });
    expect(m.note).toContain("Bengali is not a language we write in yet, so your articles would be in English.");
    expect(m.note).toContain("We have no search data for Bangladesh yet, so research would use United States search data.");
  });

  it("shows exactly what the save writes", () => {
    for (const [language, country] of [["Bengali", "Bangladesh"], ["Spanish", "Ecuador"], ["Croatian", "Croatia"], ["German", "Austria"]]) {
      const saved = resolveLocale(language, country);
      const shown = researchMarket(language, country);
      expect(resolveLocale(shown.language, shown.country), `${language} / ${country}`).toEqual(saved);
    }
  });
});

describe("marketName", () => {
  it("names the country a count was measured in, as it reads after 'in'", () => {
    expect(marketName(2840)).toBe("the United States");
    expect(marketName(null)).toBe("the United States");
    expect(marketName(2724)).toBe("Spain");
    expect(marketName(2191)).toBe("Croatia");
    expect(marketName(2826)).toBe("the United Kingdom");
    expect(marketName(9999)).toBeNull();
  });
});
