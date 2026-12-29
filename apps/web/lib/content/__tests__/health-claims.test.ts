import { describe, expect, it, vi } from "vitest";
import {
  healthClaimsNote, healthClaimsPrompt, leaveOutHealthClaims, parseHealthReading, readHealthClaims,
  type HealthClaimKind, type HealthDraft,
} from "../health-claims";
import { namesHealth } from "@/lib/i18n/health-words";

// A shop's first article matched its products to illnesses and told the reader
// how to use them in a bath, with no source. Every line here is invented. The
// model's part is played by the test, which answers with the numbers the
// prompt gave the lines; what is tested is what the code does with an answer.

const SOURCE = "https://health-agency.example/lavender";
const SHOP = "https://green-shop.example";
const isSource = (href: string) => /^https?:/.test(href) && !href.startsWith(SHOP);
/** Enough plain text for what is left to be an article. */
const REST = `<h2>How it is made</h2><p>${"The flowers are cut in summer and distilled with steam the same day. ".repeat(36).trim()}</p>`;

const draft = (body: string, over: Partial<HealthDraft> = {}): HealthDraft => ({ html: body + REST, title: "Essential oils: a list", metaDescription: "What they are.", ...over });

type Answer = Partial<Record<HealthClaimKind | "harm" | "refers" | "depends", string[]>> & { sources?: Array<[string, string]>; treatsPeople?: boolean; subject?: string };

/** The number the prompt gives the line that starts with `text`. */
function numberOf(prompt: string, text: string): number {
  const line = prompt.split("\n").find((l) => l.replace(/^\d+\.(?: \[(?:title|description|heading|table row|table header|list item)\])? /, "").startsWith(text) && /^\d+\./.test(l));
  if (!line) throw new Error(`no line starts with ${text}`);
  return Number(line.match(/^\d+/)![0]);
}

function answer(d: HealthDraft, a: Answer): string {
  const prompt = healthClaimsPrompt(d, { keyword: "essential oils" });
  const ids = (list: string[] = []) => list.map((t) => numberOf(prompt, t));
  return JSON.stringify({
    treatsPeople: a.treatsPeople ?? false, subject: a.subject ?? "", illness: ids(a.illness), harm: ids(a.harm), use: ids(a.use), warning: ids(a.warning), refers: ids(a.refers), depends: ids(a.depends),
    sources: (a.sources ?? []).map(([line, link]) => ({ line: numberOf(prompt, line), link: numberOf(prompt, link) })),
  });
}

const cut = (d: HealthDraft, a: Answer, language = "en", isHealth = true) => leaveOutHealthClaims(d, parseHealthReading(answer(d, a), d)!, { isSource, language, isHealth });
/** The part of the body the test wrote. */
const body = (r: HealthDraft) => {
  expect(r.html.endsWith(REST)).toBe(true);
  return r.html.slice(0, -REST.length);
};

describe("a line that claims something without a source", () => {
  it("is taken out, and the rest of its paragraph stays", () => {
    const d = draft("<p>Lavender smells of flowers. It is used for insomnia and burns. It comes from the flower.</p>");
    const r = cut(d, { illness: ["It is used for insomnia"] });
    expect(body(r)).toBe("<p>Lavender smells of flowers. It comes from the flower.</p>");
    expect(r.removed).toEqual([{ sentence: "It is used for insomnia and burns.", why: "illness" }]);
    expect(r.left).toEqual([]);
    expect(healthClaimsNote(r)).toBe(
      'Left out 1 line that named an illness or gave a health instruction without a source: "It is used for insomnia and burns.". To put one back, link the source in the same sentence.',
    );
  });

  it("stays when it links to its source, or when another line's link is given for it", () => {
    const own = draft(`<p>Lavender is used for insomnia, says the <a href="${SOURCE}">agency</a>.</p>`);
    // Whatever the model says: the note tells the reviewer a link in the sentence is enough.
    expect(cut(own, { illness: ["Lavender is used"] })).toMatchObject({ html: own.html, removed: [], left: [] });
    const list = draft(`<p>The <a href="${SOURCE}">agency</a> lists its traditional uses:</p><ul><li>Insomnia</li><li>Mild burns</li></ul>`);
    expect(cut(list, { illness: ["Insomnia", "Mild burns"], sources: [["Insomnia", "The agency"], ["Mild burns", "The agency"]] }).html).toBe(list.html);
  });

  it("goes when the link it is given for is the shop's own, or did not answer", () => {
    const d = draft(`<p>It relieves coughs. See the <a href="${SHOP}/catalogue">catalogue</a>.</p>`);
    expect(body(cut(d, { illness: ["It relieves"], sources: [["It relieves", "See the"]] }))).toBe(`<p>See the <a href="${SHOP}/catalogue">catalogue</a>.</p>`);
    const linked = draft(`<p>It relieves coughs, says the <a href="${SOURCE}">agency</a>. It smells fresh.</p>`);
    const reading = parseHealthReading(answer(linked, { illness: ["It relieves"], sources: [["It relieves", "It relieves"]] }), linked)!;
    expect(body(leaveOutHealthClaims(linked, reading, { isHealth: true, isSource: (href) => isSource(href) && href !== SOURCE }))).toBe("<p>It smells fresh.</p>");
    // One of two links given for it is enough; a link around nothing is none.
    const both = draft(`<p>It relieves coughs.</p><p>See the <a href="${SOURCE}">agency</a>.</p><p>Or the <a href="${SHOP}/oils">oils</a>.</p>`);
    expect(cut(both, { illness: ["It relieves"], sources: [["It relieves", "See the"], ["It relieves", "Or the"]] }).removed).toEqual([]);
    expect(body(cut(draft(`<p>It relieves coughs.</p><p><a href="${SOURCE}"></a></p>`), { illness: ["It relieves"] }))).not.toContain("coughs");
  });

  it("is that line alone: the same words elsewhere are another line", () => {
    const d = draft("<h2>Safe for babies?</h2><p>Yes. It smells of flowers.</p><h2>Can it be frozen?</h2><p>Yes. It keeps for a year.</p>");
    expect(body(cut(d, { use: ["Yes."] }))).toBe("<h2>Safe for babies?</h2><p>It smells of flowers.</p><h2>Can it be frozen?</h2><p>Yes. It keeps for a year.</p>");
  });

  it("changes nothing in a draft with no such line", () => {
    const d = draft("<h2>Store</h2><p>Keep it closed.  Away from light.</p><ul></ul><p></p>");
    expect(cut(d, {})).toEqual({ ...d, read: true, removed: [], left: [] });
    expect(healthClaimsNote(cut(d, {}))).toBeNull();
  });
});

describe("a line that names an illness, passed over by the model", () => {
  const d = draft("<p>It clears a cough. It eases a migraine. It calms anxiety. Try two for sleep and insomnia at once. It smells of pine.</p><p>If you have asthma, ask your doctor first.</p>");
  const refers = ["If you have asthma"];
  const read = (illness: string[], language: string) => cut(d, { illness, refers }, language);

  it("is one more claim among several without a source, and none next to one or two", () => {
    const many = ["It clears", "It eases", "It calms"];
    expect(body(read(many, "en"))).toBe("<p>It smells of pine.</p><p>If you have asthma, ask your doctor first.</p>");
    expect(body(read(many.slice(1), "en"))).toBe("<p>It clears a cough. Try two for sleep and insomnia at once. It smells of pine.</p><p>If you have asthma, ask your doctor first.</p>");
    // No list of illnesses in this language.
    expect(body(read(many, "ar"))).toContain("Try two for sleep and insomnia at once.");
    // An article whose claims have their source may speak of its subject: the
    // source another line has, or a claim's own, whether or not the model says so.
    const link = `<a href="${SOURCE}">an agency says</a>`;
    const cited = (from: string, to: string) => draft(d.html.replace(REST, "").replace(from, to));
    const listed = cited("It smells of pine.", `All this ${link}.`);
    expect(cut(listed, { illness: many, refers, sources: many.map((line) => [line, "All this"]) }).removed).toEqual([]);
    expect(cut(cited("a cough.", `a cough, ${link}.`), { illness: many, refers }).removed.map((c) => c.sentence)).toEqual(["It eases a migraine.", "It calms anxiety."]);
    // A link to the shop's own product is no source, and the claim still one of the three.
    const own = cited("a migraine.", `a migraine: <a href="${SHOP}/product/pine">pine</a>.`);
    expect(body(cut(own, { illness: many, refers }))).toBe("<p>It smells of pine.</p><p>If you have asthma, ask your doctor first.</p>");
  });

  it("is not one with a source, or over one, and what stands over one is none of the three", () => {
    const says = `<a href="${SOURCE}">an agency says</a>`;
    const three = "<p>It clears a cough. It eases a migraine. It calms anxiety.</p>";
    const sourced = `<p>It helps with insomnia, ${says}.</p><h2>And a fever?</h2><p>Willow bark lowers one, ${says}.</p>`;
    const r = cut(draft(three + sourced), { illness: ["It clears", "It eases", "It calms", "Willow bark"] });
    expect([body(r), r.left]).toEqual([sourced, []]);
    const list = `<p>For a cough, choose one of these:</p><ul><li>Thyme, ${says}</li><li>Pine</li></ul><p>It suits people with asthma.</p>`;
    expect(body(cut(draft(`<p>It eases a migraine. It calms anxiety.</p>${list}`), { illness: ["For a cough", "Thyme", "It eases", "It calms"] }))).toBe(list);
  });

  it("takes the rest of its item in a list with it", () => {
    const d = draft(`<p>At every change:</p><ol><li><p>Pat the skin dry. Damp undoes the point of it.</p></li><li>Put on a thick layer. Ask a pharmacist which one.</li><li>Close the jar. It dries out.</li></ol><p>Buy two. One is soon empty.</p>`);
    const a = { use: ["Pat the", "Put on", "Buy two"], refers: ["Ask a"] };
    expect(body(cut(d, a))).toBe("<p>At every change:</p><ol><li>Ask a pharmacist which one.</li><li>Close the jar. It dries out.</li></ol><p>One is soon empty.</p>");
    // One with a source of its own stays.
    const oil = draft(`<ul><li>Clove eases toothache. It is burnt as incense, <a href="${SOURCE}">says the agency</a>. It is brown.</li><li>Pine</li></ul>`);
    expect(body(cut(oil, { illness: ["Clove eases"] }))).toBe(`<ul><li>It is burnt as incense, <a href="${SOURCE}">says the agency</a>.</li><li>Pine</li></ul>`);
  });

  it("is not one that names only what the article is about", () => {
    const d = draft("<p>Eczema dries the skin. Oats calm eczema. Honey calms it too. So does shea butter. Soap with lye makes psoriasis flare.</p>", { title: "What is eczema?" });
    const r = cut(d, { illness: ["Oats calm", "Honey calms", "So does"] });
    expect(body(r)).toBe("<p>Eczema dries the skin.</p>");
    expect(r.left).toEqual([]);
    expect(r.removed.at(-1)).toEqual({ sentence: "Soap with lye makes psoriasis flare.", why: "illness" });
  });

  it("is told by the words of its own language", () => {
    const fr = draft("<p>Il calme la toux. Il apaise la migraine. Il soigne le rhume. Son goût reste léger après trois infusions. Il convient à l'asthme.</p>");
    expect(body(cut(fr, { illness: ["Il calme", "Il apaise", "Il soigne"] }, "fr"))).toBe("<p>Son goût reste léger après trois infusions.</p>");
  });
});

describe("a warning", () => {
  it("goes without a source, like the instruction it belongs to", () => {
    const r = cut(draft("<p>It smells of pine. Rub ten drops on the chest. Never swallow it.</p>"), { use: ["Rub ten"], warning: ["Never swallow"] });
    expect(body(r)).toBe("<p>It smells of pine.</p>");
    expect(r.removed).toEqual([{ sentence: "Rub ten drops on the chest.", why: "use" }, { sentence: "Never swallow it.", why: "warning" }]);
    expect(healthClaimsNote(r)).toMatch(/^Left out 2 lines that named an illness or gave a health instruction without a source, 1 of them a warning: /);
  });

  it("stays beside the instruction whose source it shares: a dose is not left without its limits", () => {
    const text = `<p>Adults take 3 g a day, <a href="${SOURCE}">the agency says</a>. Stop after eight weeks.</p><p>Keep it from children.</p>`;
    const r = cut(draft(text), { use: ["Adults take"], warning: ["Stop after", "Keep it"] });
    expect(body(r)).toBe(`<p>Adults take 3 g a day, <a href="${SOURCE}">the agency says</a>. Stop after eight weeks.</p>`);
    expect(r.removed).toEqual([{ sentence: "Keep it from children.", why: "warning" }]);
  });
});

describe("an article that is not about health", () => {
  const pesto = draft("<p>Blend the basil with the oil. Garlic kept in oil can grow botulism. Boil the jars for ten minutes. Never taste one with a swollen lid.</p>", { title: "How to keep fresh pesto" });
  const a = { harm: ["Garlic kept"], use: ["Boil the jars"], warning: ["Never taste"] };

  it("keeps its instructions and warnings, and what it says can make someone ill", () => {
    // How much of something to take is on no list of health topics, so what
    // the model took for that is for a person to look at.
    expect(cut(pesto, a, "en", false)).toMatchObject({ html: pesto.html, removed: [], left: [{ sentence: "Boil the jars for ten minutes.", why: "use" }] });
    const powder = draft(`<p>Take two scoops a day.</p><p>Children take one, <a href="${SOURCE}">the agency says</a>.</p>`, { title: "Magnesium powder: how much a day" });
    expect(cut(powder, { use: ["Take two", "Children take"] }, "en", false)).toMatchObject({ html: powder.html, removed: [], left: [{ sentence: "Take two scoops a day." }] });
    // On a health topic, what causes an illness is a claim about one.
    const r = cut(pesto, a);
    expect(body(r)).toBe("<p>Blend the basil with the oil.</p>");
    expect(r.removed.map((c) => c.why)).toEqual(["illness", "use", "warning"]);
  });

  it("is about health when it says what something is good for, or its title names an illness, whatever its topic", () => {
    const tea = draft("<p>Ginger tea settles nausea. Drink three cups a day. It tastes sharp.</p>", { title: "How to make ginger tea" });
    expect(body(cut(tea, { illness: ["Ginger tea"], use: ["Drink three"] }, "en", false))).toBe("<p>It tastes sharp.</p>");
    const insoles = draft("<p>Wear them for an hour on the first day. They come in three lengths.</p>", { title: "Insoles for plantar fasciitis" });
    const use = { use: ["Wear them"] };
    expect(cut(insoles, use, "en", false).removed).toEqual([]);
    expect(body(cut(insoles, { ...use, subject: "plantar fasciitis" }, "en", false))).toBe("<p>They come in three lengths.</p>");
    // One line can say both, or what for and how much.
    const both = draft("<p>Ginger tea settles nausea and can bring on heartburn. Drink three cups a day.</p>", { title: "How to make ginger tea" });
    expect(cut(both, { illness: ["Ginger tea"], harm: ["Ginger tea"], use: ["Drink three"] }, "en", false).removed).toHaveLength(2);
    const thyme = draft("<p>It tastes green. For a cough, drink a cup every two hours.</p>", { title: "How to make thyme tea" });
    const r = cut(thyme, { illness: ["For a cough"], use: ["For a cough"], warning: ["For a cough"] }, "en", false);
    expect(body(r)).toBe("<p>It tastes green.</p>");
    expect(r.removed).toEqual([{ sentence: "For a cough, drink a cup every two hours.", why: "illness" }]);
    // No list of words could tell what a Dutch one is about.
    expect(cut(insoles, use, "nl", false).removed).toHaveLength(1);
  });

  it("is what the model is told too", () => {
    const asked = healthClaimsPrompt(pesto, { keyword: "keep fresh pesto" });
    expect(asked).toContain("Not listed: the danger of anything nobody takes or puts on the body, and how to stay clear of it");
    expect(asked).toContain("how to store, cook and throw out food, and what grows in it when that goes wrong");
  });
});

describe("a line that only sends the reader to someone who knows", () => {
  it("stays, whatever goes around it", () => {
    const d = draft(
      "<p>Rub it on the chest. Read the label.</p>" +
      "<h2>Is it good for a cough?</h2><p>It clears one in a day. If you are pregnant, ask your doctor first.</p><ul><li>Take it warm</li><li>Ask a pharmacist</li></ul>",
    );
    const refers = ["Read the label", "If you are pregnant", "Ask a pharmacist"];
    const r = cut(d, { illness: ["Is it good", "It clears"], use: ["Rub it", "Take it"], refers });
    expect(body(r)).toBe("<p>Read the label.</p><p>If you are pregnant, ask your doctor first.</p><ul><li>Ask a pharmacist</li></ul>");
    expect([...r.removed, ...r.left].map((c) => c.sentence)).not.toEqual(expect.arrayContaining(["Read the label."]));
  });

  it("stays with the signs listed under it, however those were read", () => {
    const signs = "<ul><li>Red streaks around the wound</li><li>A fever</li></ul>";
    for (const over of ["<p>Clean it first. Call a doctor if you notice:</p>", "<h2>When should you see a doctor?</h2>"]) {
      const d = draft(over + signs);
      const refers = [over.startsWith("<h2>") ? "When should" : "Call a"];
      expect(cut(d, { harm: ["Red streaks"], warning: ["A fever"], refers }), over).toMatchObject({ html: d.html, removed: [], left: [] });
      // Passed over among claims, one is a sign still.
      const claims = ["Pine clears", "Mint clears", "Sage clears"];
      const passed = cut(draft(`${over}${signs}<p>${claims.map((c) => `${c} a cough.`).join(" ")}</p>`), { illness: claims, refers });
      expect(body(passed), over).toBe(over + signs);
      expect(passed.left, over).toEqual([]);
    }
    // They stay with it when the section they are in goes.
    const section = draft(`<h2>Pine for a cough</h2><p>It smells fresh. Call a doctor if you notice:</p>${signs}`);
    expect(body(cut(section, { illness: ["Pine for"], refers: ["Call a"] }))).toBe(`<p>Call a doctor if you notice:</p>${signs}`);
  });

  it("does not stand for what is listed under it when that is no sign", () => {
    const d = draft("<p>Ask your pharmacist before you try one of these:</p><ul><li>Sage, for a sore throat</li><li>Mint</li></ul>");
    expect(cut(d, { illness: ["Sage, for"], refers: ["Ask your"] })).toMatchObject({ html: d.html, removed: [], left: [{ sentence: "Sage, for a sore throat", why: "illness" }] });
    // An instruction there goes like any other, and the line that announced only such.
    const rows = "<table><tbody><tr><td>Lavender</td><td>15 drops</td></tr><tr><td>Pine</td><td>8 drops</td></tr></tbody></table>";
    const bath = draft(`<p>Fill the tub. Discuss these amounts with your doctor first:</p>${rows}`);
    const r = cut(bath, { use: ["Lavender · 15", "Pine · 8"], refers: ["Discuss these"] });
    expect(body(r)).toBe("<p>Fill the tub.</p>");
    expect(r.removed.map((c) => c.sentence)).toEqual(["Lavender · 15 drops", "Pine · 8 drops"]);
    // Not what is listed after a line that announces nothing.
    const oils = draft("<p>Clean it first. Ask your doctor.</p><ul><li>Lavender heals burns</li><li>Tea tree</li></ul>");
    expect(body(cut(oils, { illness: ["Lavender heals"], refers: ["Ask your"] }))).toBe("<p>Clean it first. Ask your doctor.</p><ul><li>Tea tree</li></ul>");
  });

  it("is all that stays of its section or its list, and what went is counted once", () => {
    const d = draft(
      "<h2>Which oil for a cough?</h2><p>Pine smells fresh. It clears the chest. If you are pregnant, ask your doctor first.</p>" +
      "<h2>Uses</h2><p>For a cold, try these:</p><ul><li>Pine is fresh. It clears the nose. Ask a pharmacist first.</li></ul>",
    );
    const r = cut(d, { illness: ["Which oil", "It clears the chest", "For a cold", "It clears the nose"], refers: ["If you are pregnant", "Ask a pharmacist"] });
    expect(body(r)).toBe("<p>If you are pregnant, ask your doctor first.</p><h2>Uses</h2><ul><li>Ask a pharmacist first.</li></ul>");
    expect(r.removed.map((c) => c.sentence)).toEqual(["Which oil for a cough?", "It clears the chest.", "For a cold, try these:", "It clears the nose."]);
  });

  it("stays before a table that goes, and so does a line with a source of its own", () => {
    const table = "<table><tbody><tr><td>Eucalyptus</td><td>Bronchitis</td></tr></tbody></table>";
    for (const line of ["Ask your doctor before you use any of them.", `Adults take 3 g a day, <a href="${SOURCE}">the agency says</a>.`]) {
      const refers = line.startsWith("Ask") ? ["Ask your doctor"] : [];
      expect(body(cut(draft(`<p>${line}</p>${table}`), { illness: ["Eucalyptus"], use: refers.length ? [] : ["Adults take"], refers })), line).toBe(`<p>${line}</p>`);
    }
  });

  it("wins over a warning and over leaning on the line before, and gives way to a claim in the same line", () => {
    const cough = draft("<p>It clears a cough in a day. If it lasts, see your doctor.</p>");
    expect(body(cut(cough, { illness: ["It clears"], depends: ["If it lasts"], refers: ["If it lasts"] }))).toBe("<p>If it lasts, see your doctor.</p>");
    const d = draft("<p>It smells of pine. Read the label.</p>");
    expect(body(cut(d, { warning: ["Read the label"], refers: ["Read the label"] }))).toBe("<p>It smells of pine. Read the label.</p>");
    expect(body(cut(d, { illness: ["Read the label"], refers: ["Read the label"] }))).toBe("<p>It smells of pine.</p>");
  });
});

describe("a heading marked as an instruction or a warning", () => {
  const section = (heading: string) => `<h2>${heading}</h2><p>Nobody under eighteen. It is sold in tins. Ask your doctor first.</p>`;
  const a = (heading: string) => ({ warning: [heading, "Nobody under"], refers: ["Ask your doctor"] });

  it("tells nobody what to do when it asks: what is under it is judged on its own", () => {
    const r = cut(draft(section("Who should not take it?")), a("Who should not"));
    expect(body(r)).toBe("<h2>Who should not take it?</h2><p>It is sold in tins. Ask your doctor first.</p>");
    expect(r.removed.map((c) => c.sentence)).toEqual(["Nobody under eighteen."]);
    // Nor does a title, which would keep the article from being published.
    expect(cut(draft("<p>Pine is fresh.</p>", { title: "How much pine oil a day?" }), { use: ["How much"] }).left).toEqual([]);
    // Over nothing, it goes.
    expect(body(cut(draft("<h2>Who should not take it?</h2><p>Nobody under eighteen.</p>"), { warning: ["Nobody under"] }))).toBe("");
  });

  it("goes with its section when it says it", () => {
    expect(body(cut(draft(section("Never take it at night")), a("Never take it")))).toBe("<p>Ask your doctor first.</p>");
  });
});

describe("what goes with a line", () => {
  it("is one that makes no sense without it, unless the line stays", () => {
    const text = (claim: string) => `<p>${claim} That is why it sells well. It smells fresh.</p>`;
    const d = draft(text("It relieves coughs."));
    expect(body(cut(d, { illness: ["It relieves"], depends: ["That is why"] }))).toBe("<p>It smells fresh.</p>");
    const sourced = draft(text(`It relieves coughs, says the <a href="${SOURCE}">agency</a>.`));
    expect(cut(sourced, { illness: ["It relieves"], depends: ["That is why"] }).html).toBe(sourced.html);
    const own = draft(`<p>It relieves coughs. That is what the <a href="${SOURCE}">agency</a> lists it for.</p>`);
    expect(body(cut(own, { illness: ["It relieves"], depends: ["That is what"] }))).toBe(`<p>That is what the <a href="${SOURCE}">agency</a> lists it for.</p>`);
    // Under the next heading it leans on that.
    const next = draft("<h2>Its smell</h2><p>It is fresh. It relieves coughs.</p><h2>Why is it popular?</h2><p>That is due to its price.</p>");
    expect(body(cut(next, { illness: ["It relieves"], depends: ["That is due"] }))).toBe("<h2>Its smell</h2><p>It is fresh.</p><h2>Why is it popular?</h2><p>That is due to its price.</p>");
  });

  it("is not the heading over a picture or a recipe that stays", () => {
    for (const kept of ['<figure><img src="flower.png" alt="The flower"></figure>', "<pre>1 part\n2 parts</pre>"]) {
      expect(body(cut(draft(`<h2>The flower</h2><p>It relieves coughs.</p>${kept}`), { illness: ["It relieves"] }))).toBe(`<h2>The flower</h2>${kept}`);
    }
  });

  it("is the answer to its question", () => {
    const d = draft("<p>Does it help with a cough? Yes, for most people. It smells of pine.</p>");
    expect(body(cut(d, { illness: ["Does it help"] }))).toBe("<p>It smells of pine.</p>");
  });

  it("is the row of a table, and the table when no row is left", () => {
    const table = (rows: string) => `<table><thead><tr><th>Oil</th><th>For</th></tr></thead><tbody>${rows}</tbody></table>`;
    const bad = "<tr><td>Eucalyptus</td><td>Bronchitis</td></tr>";
    const good = "<tr><td>Lemon</td><td>A fresh room</td></tr>";
    const pine = "<tr><td>Pine</td><td>A clean room</td></tr>";
    const a = { illness: ["Eucalyptus · Bronchitis"] };
    expect(body(cut(draft(table(bad + good + pine)), a))).toBe(table(good + pine));
    expect(body(cut(draft(`<p>Before.</p><p>They compare like this:</p>${table(bad)}`), a))).toBe("<p>Before.</p>");
    // What announces a table seldom ends in a colon. It stays with the rows that do.
    const figure = (rows: string) => `<p>All are distilled. This table sums them up.</p><figure>${table(rows)}</figure><p>After.</p>`;
    expect(body(cut(draft(figure(bad)), a))).toBe("<p>All are distilled.</p><p>After.</p>");
    expect(body(cut(draft(figure(bad + good)), a))).toBe(figure(good));
    // A line before it that does not point at it stays, where the words for that are known.
    const off = draft(`<p>All are distilled. Turn it off after an hour.</p>${table(bad)}<p>After.</p>`);
    expect(body(cut(off, a))).toBe("<p>All are distilled. Turn it off after an hour.</p><p>After.</p>");
    expect(body(cut(off, a, "nl"))).toBe("<p>All are distilled.</p><p>After.</p>");
    // A list before a table announces nothing.
    expect(body(cut(draft(`<ul><li>Pine</li></ul>${table(bad)}<p>A.</p>`), a))).toBe("<ul><li>Pine</li></ul><p>A.</p>");
  });

  it("is the caption of a table, and its row of titles, when no row is left", () => {
    const row = "<tr><td>Eucalyptus</td><td>Bronchitis</td></tr>";
    const caption = `<p>Before.</p><p>They compare like this:</p><table><caption>What we sell</caption><tbody>${row}</tbody></table>`;
    const bold = `<p>Before. Compare them:</p><table><tr><td><strong>Oil</strong></td><td><b>For</b></td></tr>${row}</table>`;
    for (const html of [caption, bold]) {
      expect(body(cut(draft(html), { illness: ["Eucalyptus · Bronchitis"] })), html).toBe("<p>Before.</p>");
      const pine = html.replace(row, `${row}<tr><td><strong>Pine</strong></td><td>A clean room</td></tr>`);
      expect(body(cut(draft(pine), { illness: ["Eucalyptus · Bronchitis"] })), pine).toBe(pine.replace(row, ""));
    }
    expect(healthClaimsPrompt(draft(caption + bold), { keyword: "oils" })).toMatch(/\[table header\] What we sell[\s\S]*\[table header\] Oil · For\n/);
  });

  it("is the table under a header that claims something, unless a row has a source", () => {
    const table = (cell: string) => `<table><thead><tr><th>Oil</th><th>Cures insomnia</th></tr></thead><tbody><tr><td>Lavender</td><td>${cell}</td></tr></tbody></table>`;
    const d = draft(`<p>Before. Compare them here.</p>${table("Yes")}`);
    expect(healthClaimsPrompt(d, { keyword: "oils" })).toContain("[table header] Oil · Cures insomnia");
    expect(body(cut(d, { illness: ["Oil · Cures"] }))).toBe("<p>Before.</p>");
    const sourced = draft(table(`Yes, says the <a href="${SOURCE}">agency</a>`));
    expect(cut(sourced, { illness: ["Oil · Cures", "Lavender"] })).toMatchObject({ html: sourced.html, left: [] });
  });

  it("is the line that announced a list, and the list a line announced", () => {
    const d = draft("<h2>Scents</h2><p>They are floral.</p><h2>Uses</h2><p>The most common are:</p><ul><li>Insomnia</li><li>Bronchitis</li></ul>");
    expect(body(cut(d, { illness: ["Insomnia", "Bronchitis"] }))).toBe("<h2>Scents</h2><p>They are floral.</p>");
    const announced = (last = "") => draft(`<p>They are fresh. For a cough, <strong>choose one of these:</strong></p>\n<ul><li>Eucalyptus</li><li>Pine<ul><li>Scots</li></ul></li>${last}</ul><p>They smell fresh.</p>`);
    expect(body(cut(announced(), { illness: ["For a cough"] }))).toBe("<p>They are fresh.</p>\n<p>They smell fresh.</p>");
    // The heading of a section with something left in it stays, whatever it points at.
    const below = draft("<h2>What each is for, in the table below</h2><table><tr><td>Pine</td><td>A cough</td></tr></table><p>They smell fresh.</p>");
    expect(body(cut(below, { illness: ["Pine · A cough"] }))).toBe("<h2>What each is for, in the table below</h2><p>They smell fresh.</p>");
    // Over nothing it goes, whoever it names.
    expect(body(cut(draft(`<p>The <a href="${SOURCE}">agency</a> lists its uses:</p><ul><li>Pine clears a cough</li></ul><p>They smell fresh.</p>`), { illness: ["Pine clears"] }))).toBe("<p>They smell fresh.</p>");
  });

  it("is not a line over a claim with a source: that line is a person's to look at, unless all under it has one", () => {
    const thyme = `Thyme, used for coughs, says the <a href="${SOURCE}">agency</a>`;
    const intro = "For coughs and asthma, choose one of these:";
    const list = (...items: string[]) => draft(`<p>${intro}</p><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`);
    // It says the same of pine, which nobody does.
    const a = { illness: ["For coughs", "Thyme"] };
    expect(cut(list(thyme, "Pine"), a)).toMatchObject({ html: list(thyme, "Pine").html, removed: [], left: [{ sentence: intro, why: "illness" }] });
    expect(cut(list(thyme, `${thyme}. It grows wild.`, "Ask a pharmacist"), { ...a, refers: ["Ask a"] })).toMatchObject({ removed: [], left: [] });

    const table = (...rows: string[]) => draft(`<table><thead><tr><th>Oil</th><th>For a cough</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r}</td><td>Yes</td></tr>`).join("")}</tbody></table>`);
    const row = `<a href="${SOURCE}">Thyme</a>`;
    expect(cut(table(row, "Pine"), { illness: ["Oil · For", "Thyme · Yes"] }).left.map((c) => c.sentence)).toEqual(["Oil · For a cough"]);
    expect(cut(table(row, row), { illness: ["Oil · For", "Thyme · Yes"] }).left).toEqual([]);

    // A dose has the source of a dose alone, not of what it is a dose of.
    const drops = (item: string) => draft(`<p>Pour ten drops of one of these into the bath:</p><ul><li>${item}</li><li>${item.replace("Thyme", "Sage")}</li></ul>`);
    const pressed = `Thyme, pressed from <a href="${SOURCE}">the leaves</a>`;
    expect(body(cut(drops(pressed), { use: ["Pour ten"] }))).toBe("");
    expect(cut(drops(thyme), { use: ["Pour ten"], illness: ["Thyme"] }).left.map((c) => c.why)).toEqual(["use"]);
    expect(cut(drops(`Thyme: ten at most, says the <a href="${SOURCE}">agency</a>`), { use: ["Pour ten", "Thyme", "Sage"] })).toMatchObject({ removed: [], left: [] });
    const dose = (why: "use" | "illness") => cut(draft(`<h2>Ten drops a day</h2><p>${thyme}.</p>`), { use: ["Ten drops"], [why]: why === "use" ? ["Ten drops", "Thyme, used"] : ["Thyme, used"] }).left.length;
    expect([dose("illness"), dose("use")]).toEqual([1, 0]);

    // A heading is not said of every line under it: of the claims there.
    const section = (last: string) => draft(`<h2>Which oil for a cough?</h2><p>${thyme}. It grows wild. ${last}</p>`);
    const says = ["Which oil", "Thyme, used"];
    expect(cut(section(""), { illness: says }).left).toEqual([]);
    const pine = cut(section("Pine clears it in a day."), { illness: [...says, "Pine clears"] });
    expect(body(pine)).toBe(`<h2>Which oil for a cough?</h2><p>${thyme}. It grows wild.</p>`);
    expect([pine.removed, pine.left].map((x) => x.map((c) => c.sentence))).toEqual([["Pine clears it in a day."], ["Which oil for a cough?"]]);
  });

  it("is the section under a heading, unless something in it is sourced", () => {
    const section = (inner: string) => `<h2>Origin</h2><p>From plants.</p><h3>Which oil for bronchitis?</h3>${inner}<h2>Choice</h2><p>Read the label.</p>`;
    const r = cut(draft(section("<p>Eucalyptus is fresh. It clears the chest.</p>")), { illness: ["Which oil for", "It clears"] });
    expect(body(r)).toBe("<h2>Origin</h2><p>From plants.</p><h2>Choice</h2><p>Read the label.</p>");
    expect(r.removed.map((c) => c.sentence)).toEqual(["Which oil for bronchitis?", "It clears the chest."]);
    const sourced = draft(section(`<p>For bronchitis the <a href="${SOURCE}">agency</a> names eucalyptus.</p>`));
    expect(cut(sourced, { illness: ["Which oil for", "For bronchitis"] }).html).toBe(sourced.html);
  });

  it("is not the description, nor the section under a heading, that names the article's own subject and no other", () => {
    const heading = "Our creams for eczema";
    const about = (source: string) => draft(
      `<p>Creams keep eczema from drying, says ${source}.</p><h2>${heading}</h2><p>We read every label. They heal it in a week.</p><h2>Tea tree cures eczema and asthma</h2><p>It is an oil.</p>`,
      { title: "Creams for eczema", metaDescription: "Which cream to buy for eczema. Rub it in twice." });
    const a = { illness: ["Creams for eczema", "Which cream", "Creams keep", "Our creams", "They heal", "Tea tree cures"], use: ["Rub it in"] };
    const sourced = cut(about(`<a href="${SOURCE}">the agency</a>`), a);
    // Another illness is no subject of it.
    expect(body(sourced)).toBe(`<p>Creams keep eczema from drying, says <a href="${SOURCE}">the agency</a>.</p><h2>${heading}</h2><p>We read every label.</p>`);
    expect(sourced.metaDescription).toBe("Which cream to buy for eczema.");
    expect(sourced.removed.map((c) => c.sentence)).toEqual(["Rub it in twice.", "They heal it in a week.", "Tea tree cures eczema and asthma"]);
    // What stays for that is a person's to look at.
    expect(sourced.left.map((c) => c.sentence)).toEqual(["Creams for eczema", "Which cream to buy for eczema.", heading]);
    // Nor when nothing it says of it has a source: the title says it as well.
    const bare = cut(about("the agency"), a);
    expect(body(bare)).toBe(`<h2>${heading}</h2><p>We read every label.</p>`);
    expect(bare.left).toEqual(sourced.left);
    // Whether or not the model lists the title.
    expect(body(cut(about("the agency"), { ...a, illness: a.illness.slice(1) }))).toBe(body(bare));
  });

  it("knows a subject no list has, from the model, when the title does name it", () => {
    const section = "<h2>Which insole should you buy for plantar fasciitis?</h2><p>Measure the shoe first.</p><h2>And for a bunion?</h2><p>A wide one.</p>";
    const insoles = draft(section, { title: "Insoles for Plantar Fasciitis: How to Choose a Pair" });
    const illness = ["Which insole", "And for a"];
    const kept = "<h2>Which insole should you buy for plantar fasciitis?</h2><p>Measure the shoe first.</p>";
    const r = cut(insoles, { illness, subject: "plantar fasciitis" });
    expect(body(r)).toBe(kept);
    expect(r.left.map((c) => c.sentence)).toEqual(["Which insole should you buy for plantar fasciitis?"]);
    for (const [title, subject] of [[insoles.title, ""], ["Insoles: how to choose a pair", "plantar fasciitis"]]) expect(body(cut({ ...insoles, title }, { illness, subject })), title).toBe("");
    // In a language with no list, too.
    const nl = draft("<h2>Hoe kies je een crème bij eczeem?</h2><p>Kijk eerst naar het etiket.</p>", { title: "Crème voor eczeem: waar let je op?" });
    expect(cut(nl, { illness: ["Hoe kies je"], subject: "eczeem" }, "nl")).toMatchObject({ html: nl.html, left: { length: 1 } });
  });

  it("is not half of a name with a full stop in it", () => {
    const d = draft("<p>Some take St. John's wort for a low mood. It has yellow flowers. Use ca. 5 drops, z. B. in water. It grows wild.</p>");
    expect(body(cut(d, { illness: ["Some take St."], use: ["Use ca."] }))).toBe("<p>It has yellow flowers. It grows wild.</p>");
  });

  it("is not half of a tag", () => {
    const d = draft("<p>It smells good. <strong>Note. It treats bronchitis.</strong></p>");
    expect(body(cut(d, { illness: ["Note. It treats"] }))).toBe("<p>It smells good.</p>");
  });

  it("is not the markup around a section", () => {
    const d = draft('<section><h2>Origin</h2><p>From plants.</p></section><section><h2>For a cough</h2><p>Pine.</p><img src="a.png"></section>');
    expect(body(cut(d, { illness: ["For a cough"] }))).toBe("<section><h2>Origin</h2><p>From plants.</p></section>");
  });
});

describe("a draft a person has to decide on", () => {
  it("is a practice's: what it says it treats is listed, not cut", () => {
    const d = draft("<p>Exercise helps with back pain. We see many runners.</p>");
    const says = { ...d, metaDescription: "We cure back pain." };
    expect(cut(says, { treatsPeople: true, illness: ["We cure", "Exercise helps"] }).left.map((c) => c.sentence)).toEqual(["We cure back pain.", "Exercise helps with back pain."]);
    const r = cut(d, { treatsPeople: true, illness: ["Exercise helps"] });
    expect(r).toMatchObject({ html: d.html, removed: [], left: [{ sentence: "Exercise helps with back pain.", why: "illness" }] });
    expect(healthClaimsNote(r)).toBe('Still in the article without a source: 1 line that names an illness or gives a health instruction: "Exercise helps with back pain.". Check or source it before publishing.');
  });

  it("is one that would be left with no article", () => {
    const d = { ...draft(""), html: `<p>It relieves coughs.</p><p>Take 5 drops a day.</p><p>${"Fresh. ".repeat(20)}</p>`, metaDescription: "Good for a cold." };
    const r = cut(d, { illness: ["Good for", "It relieves"], use: ["Take 5"] });
    expect(r).toMatchObject({ html: d.html, metaDescription: d.metaDescription, removed: [] });
    expect(r.left).toHaveLength(3);
  });

  it("is one whose title makes the claim", () => {
    const d = draft("<p>Pine is fresh.</p>", { title: "Oils for bronchitis" });
    expect(cut(d, { illness: ["Oils for bronchitis"] })).toMatchObject({ html: d.html, title: d.title, left: [{ sentence: "Oils for bronchitis", why: "illness" }] });
  });

  it("is one nobody read", () => {
    expect(healthClaimsNote({ read: false, removed: [], left: [] })).toMatch(/touches on health and was not checked for claims without a source/);
  });
});

describe("the description under it in search results", () => {
  it("loses its claim, or is written from the article when nothing is left of it", () => {
    const d = draft("<p>Pine is fresh.</p>", { metaDescription: "What they are. Which one relieves a cough." });
    expect(cut(d, { illness: ["Which one relieves"] }).metaDescription).toBe("What they are.");
    const linked = draft('<p>Pine is <a href="/pine">fresh</a>, and <b>green</b>.</p>', { metaDescription: "Relieves a cough." });
    expect(cut(linked, { illness: ["Relieves a cough"] }).metaDescription).toBe("Pine is fresh, and green.");
  });
});

describe("the question and the answer", () => {
  it("numbers every line, says what it is and where it links", () => {
    const d = draft(`<h2>Uses</h2><p>First. Second, says the <a href="https://www.agency.example/a">agency</a>.</p><ul><li>An item</li></ul><table><tr><td>A</td><td>B</td></tr></table>`);
    const prompt = healthClaimsPrompt(d, { keyword: "essential oils", business: { name: "Green Shop", description: "Sells oils." } });
    expect(prompt).toContain([
      "1. [title] Essential oils: a list", "", "2. [description] What they are.", "", "3. [heading] Uses", "", "4. First.",
      "5. Second, says the agency. [link: agency.example/a]", "", "6. [list item] An item", "", "7. [table row] A · B",
    ].join("\n"));
    expect(prompt).toContain("ARTICLE ABOUT: essential oils");
    expect(prompt).toContain("Name: Green Shop\nWhat it does: Sells oils.");
  });

  it("is no answer when a list is missing or names no line there is, and ignores one number that is none", () => {
    const d = draft("<p>Pine is fresh.</p>");
    for (const raw of [null, "", "I cannot help with that.", '{"illness":[1]}', '{"illness":3,"use":[]}', '{"illness":[],"use":[{"line":3}]}', '{"illness":[99],"use":[]}', '{"illness":[],"harm":[99],"use":[]}']) {
      expect(parseHealthReading(raw, d), String(raw)).toBeNull();
    }
    const odd = parseHealthReading('```json\n{"illness":[0,99,"1",1.5,null,3],"use":[],"sources":[null,{"line":3},{"line":"3","link":"1"}]}\n```', d)!;
    expect([...odd.lines]).toEqual([[1, { why: "illness", sources: [] }], [3, { why: "illness", sources: [1] }]]);
    expect(odd.treatsPeople).toBe(false);
    // A run of lines, as far as there are any.
    expect([...parseHealthReading('{"illness":["1-2","39 – 900","40-99999999999"],"use":[]}', d)!.lines.keys()]).toEqual([1, 2, 39, 40]);
  });

  it("is asked once, and no answer is not an empty one", async () => {
    const d = draft("<p>Pine is fresh.</p>");
    const ask = vi.fn(async () => answer(d, {}));
    expect(await readHealthClaims(d, { keyword: "oils" }, { ask })).toEqual({ treatsPeople: false, subject: [], lines: new Map() });
    expect(ask).toHaveBeenCalledExactlyOnceWith("content/health-claims", healthClaimsPrompt(d, { keyword: "oils" }), expect.objectContaining({ maxTokens: 2000 }));
    expect(await readHealthClaims(d, { keyword: "oils" }, { ask: async () => null })).toBeNull();
  });
});

describe("a draft nobody could read", () => {
  it("needs a person when it names an illness, something people take or a pregnancy, in each language with a list", () => {
    const cases: Array<[string, string]> = [
      ["en", "Eucalyptus is used for bronchitis."], ["en", "It is safe in pregnancy."], ["it", "Contro il mal di testa."], ["it", "Sicuro in gravidanza."], ["es", "Alivia la tos."],
      ["fr", "Une huile essentielle de pin."], ["de", "Es hilft bei Migräne."], ["tr", "Uykusuzluk için kullanılır."], ["pt", "Alivia a bronquite."], ["pt", "Good for anxiety."],
    ];
    for (const [language, text] of cases) expect(namesHealth(text, language), text).toBe(true);
  });

  it("does not for one word of the field, and does in a language with no list", () => {
    expect(namesHealth("Hoe kies je een tafel.", "nl")).toBe(true);
    for (const [language, text] of [
      ["en", "How to choose a CRM for a small team."], ["pt", "Como escolher uma mesa de jantar."],
      ["en", "We have built websites for restaurants, law firms and dental clinics."], ["en", "The most common injury on a roof."], ["it", "Siti per studi dentistici."],
      ["de", "Webseiten für Zahnärzte."], ["es", "Páginas para clínicas dentales."], ["pt", "Sites para clínicas dentárias."],
    ]) expect(namesHealth(text, language), text).toBe(false);
  });
});
