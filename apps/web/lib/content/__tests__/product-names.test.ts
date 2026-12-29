import { describe, expect, it } from "vitest";
import { distance, hints, mayName, nameWords, offered, pageNames, productAsked, sameWord, says, thingOf } from "../product-names";

// A shop has a product when a page of it is called that. Close is not that:
// the article would send its reader to the wrong shelf.

describe("sameWord", () => {
  it.each([
    ["tea", "teas"], ["box", "boxes"], ["berry", "berries"], ["knife", "knives"], ["loaf", "loaves"], ["cha", "chas"], ["natural", "naturais"], ["jardim", "jardins"],
    ["sabao", "saboes"], ["locao", "locoes"], ["infusao", "infusoes"], ["biologico", "biologicas"], ["vino", "vini"], ["candela", "candele"], ["olio", "oli"], ["fungo", "funghi"],
    ["flor", "flores"], ["lapiz", "lapices"], ["cadeau", "cadeaux"], ["animal", "animaux"], ["kerze", "kerzen"], ["bett", "betten"], ["schuh", "schuhe"], ["cay", "caylar"], ["kaars", "kaarsen"], ["ol", "ole"], ["pan", "pannen"], ["mes", "messen"], ["vaas", "vazen"], ["duif", "duiven"], ["maan", "manen"], ["pao", "paes"], ["tv", "tvs"],
  ])("%s and %s", (a, b) => {
    expect(sameWord(a, b)).toBe(true);
    expect(sameWord(b, a)).toBe(true);
  });
  it.each([
    ["planters", "plants"], ["planter", "plant"], ["lampshades", "lamps"], ["candles", "candy"], ["kaffeemaschinen", "kaffee"], ["kerzenhalter", "kerzen"], ["hundefutter", "hunde"], ["borsette", "borse"],
    ["taps", "tapes"], ["caps", "capes"], ["tub", "tube"], ["car", "care"], ["tee", "gruntee"], ["wool", "woollen"], ["tea", "tee"], ["vitamin", "vitality"],
    // Caps and hats, sails and bicycles, cups and goblets: one letter makes another word of a short one.
    ["gorro", "gorra"], ["gorros", "gorras"], ["vela", "velo"], ["velas", "velos"], ["copos", "copas"],
  ])("%s is not %s", (a, b) => {
    expect(sameWord(a, b)).toBe(false);
    expect(sameWord(b, a)).toBe(false);
  });
});

describe("nameWords", () => {
  it("keeps the letter or the number that is part of a name", () => {
    expect(nameWords("Vitamin D drops")).toEqual(["vitamin", "d", "drops"]);
    expect(nameWords("vitamin-b12")).toEqual(["vitamin", "b", "12"]);
    expect(nameWords("Omega3 capsules")).toEqual(["omega", "3", "capsules"]);
    expect(nameWords("iphone-15-cases")).toEqual(["iphone", "15", "cases"]);
    expect(nameWords("vitamina E")).toEqual(["vitamina", "e"]);
    expect(nameWords("vitamin-e-capsules")).toEqual(["vitamin", "e", "capsules"]);
    expect(nameWords("Vitamin A cream")).toEqual(["vitamin", "a", "cream"]);
    expect(nameWords("TV stands")).toEqual(["tv", "stands"]);
    expect(nameWords("Cotton t-shirts")).toEqual(["cotton", "tshirts"]);
  });
  it("and not one that is not", () => {
    expect(nameWords("huile d'olive")).toEqual(["huile", "olive"]);
    expect(nameWords("vinho e azeite")).toEqual(["vinho", "azeite"]);
    expect(nameWords("vitamina e magnesio")).toEqual(["vitamina", "magnesio"]);
    expect(nameWords("Our 200 teas")).toEqual(["teas"]);
    expect(nameWords("Calendars 2026")).toEqual(["calendars"]);
    expect(nameWords("men's shoes, 100 g")).toEqual(["men", "shoes", "100"]);
    expect(nameWords("c-12")).toEqual([]);
    expect(nameWords("Shop all products")).toEqual([]);
  });
  it("and French tea, which is no article", () => {
    expect(says(nameWords("Nos thés"), nameWords("Thé"))).toBe(true);
    expect(nameWords("the vert")).toEqual(["vert"]);
  });
});

describe("says and hints", () => {
  it("tell the same name from one like it", () => {
    expect(says(nameWords("Vitamin C"), nameWords("vitamin D"))).toBe(false);
    expect(says(nameWords("Omega 6"), nameWords("omega 3"))).toBe(false);
    expect(says(nameWords("Vitamin D3 drops"), nameWords("vitamin D"))).toBe(true);
    expect(says(["teas"], [])).toBe(false);
    expect(hints(["plants"], ["planters"])).toBe(true);
    expect(hints(["gruntee"], ["tee"])).toBe(true);
    expect(hints(nameWords("Tè"), nameWords("tè sfuso"))).toBe(true);
    // A number is not a likeness.
    expect(hints(["omega", "3"], ["iphone", "3"])).toBe(false);
  });
  it("may be the same name spelled another way", () => {
    for (const [a, b] of [["jewellery", "jewelry"], ["moisturisers", "moisturizer"], ["colours", "color"], ["yoghurt", "yogurt"], ["ole", "ol"], ["teas", "tea"]]) {
      expect(mayName([a], ["silver", b]), a).toBe(true);
      expect(mayName([b], ["silver", a]), a).toBe(true);
    }
    for (const [a, b] of [["wood", "wool"], ["blankets", "baskets"], ["cushions", "curtains"], ["candles", "handles"], ["mug", "rug"]]) expect(mayName([a], [b]), a).toBe(false);
  });
});

describe("distance", () => {
  it("is none for the same words, and less for an ending added than for another one", () => {
    expect(distance(["oat", "soaps"], ["soaps"])).toBe(0);
    expect(distance(["soap"], ["soaps"])).toBe(1);
    expect(distance(["candele"], ["candela"])).toBe(2);
    // The closest of them, and nothing for a word that is not there.
    expect(distance(["soap", "soaps"], ["soaps", "oat"])).toBe(0);
  });
});

describe("thingOf", () => {
  it("is the word that says what the thing is, by language", () => {
    expect(thingOf(["carpet", "cleaner"], "en")).toBe("cleaner");
    expect(thingOf(["vitamin", "d"], "en-GB")).toBe("vitamin");
    expect(thingOf(["olio", "oliva"], "it")).toBe("olio");
    expect(thingOf(["carpet", "cleaner"], "ja")).toBeNull();
    expect(thingOf(["carpet", "cleaner"], null)).toBeNull();
    expect(thingOf(["3"], "en")).toBeNull();
  });
});

describe("pageNames", () => {
  it("is what a page says is on it, whole and each thing it joins, and not what those things are for", () => {
    expect(pageNames("Teas and candles")).toEqual([["teas", "candles"], ["teas"], ["candles"]]);
    expect(pageNames("chas-e-infusoes")).toEqual([["chas", "infusoes"], ["chas"], ["infusoes"]]);
    expect(pageNames("Our cups for tea")).toEqual([["cups", "tea"]]);
    // "En" joins in Dutch; in French and in Spanish it is what a thing is made of.
    expect(pageNames("Chaussettes en laine")).toEqual([["chaussettes", "laine"]]);
    expect(pageNames("Teas (12)")).toEqual([["teas"]]);
    expect(pageNames("Shop all")).toEqual([]);
  });
});

describe("offered", () => {
  it("is each thing an offering names, apart from what they are for or come with", () => {
    expect(offered("catálogo de farinhas biológicas, chás e infusões com aconselhamento")).toEqual({ items: [["farinhas", "biologicas"], ["chas"], ["infusoes"]], asides: [["aconselhamento"]], either: [] });
    expect(offered("Sleep supplements: magnesium, melatonin")).toEqual({ items: [["sleep", "supplements"], ["magnesium"], ["melatonin"]], asides: [], either: [] });
    expect(offered("uyku için magnezyum")).toEqual({ items: [["magnezyum"]], asides: [["uyku"]], either: [] });
    expect(offered("a range of teas")).toEqual({ items: [["teas"]], asides: [], either: [] });
    expect(offered("our online shop")).toEqual({ items: [], asides: [], either: [] });
    expect(offered(null)).toEqual({ items: [], asides: [], either: [] });
  });

  it("does not say whether what follows what a thing is for is that too, or the next thing", () => {
    expect(offered("Magnesium supplements for energy, focus and sleep")).toEqual({ items: [["magnesium", "supplements"]], asides: [["energy"]], either: [["focus"], ["sleep"]] });
    expect(offered("Shampoo for dry hair, conditioner; soaps")).toEqual({ items: [["shampoo"], ["soaps"]], asides: [["dry", "hair"]], either: [["conditioner"]] });
  });
});

describe("productAsked", () => {
  const asked = (query: string, offering: string) => productAsked(query, offered(offering).items);
  it("is the thing on offer the search names, with its whole name", () => {
    expect(asked("melhores óleos para dormir", "catálogo de óleos essenciais, com recomendação")).toEqual({ words: ["oleos"], name: ["oleos", "essenciais"] });
    expect(asked("how to choose a garden office", "Insulated garden offices, delivered")).toEqual({ words: ["garden", "offices"], name: ["insulated", "garden", "offices"] });
  });
  it("does not take what a product is for as the product", () => {
    expect(asked("how to sleep better naturally", "Magnesium supplements for sleep")).toBeNull();
    // Both share a word with the search: the one it names whole.
    expect(asked("magnesium for sleep", "Sleep supplements: magnesium, melatonin")).toEqual({ words: ["magnesium"], name: ["magnesium"] });
  });
  it("takes the narrower name of the search", () => {
    expect(asked("is vitamin d safe in summer", "vitamins")).toEqual({ words: ["vitamins", "d"], name: ["vitamins", "d"] });
    expect(asked("how to clean an iphone 15 case", "iPhone cases")).toEqual({ words: ["iphone", "cases", "15"], name: ["iphone", "cases", "15"] });
    expect(asked("best teas 2026", "teas")).toEqual({ words: ["teas"], name: ["teas"] });
  });
  it("is nothing when the search names nothing on offer", () => {
    expect(asked("como dormir melhor", "catálogo de óleos essenciais")).toBeNull();
    expect(asked("vitamin d", "")).toBeNull();
  });
});
