import { describe, expect, it, vi } from "vitest";
import {
  healthClaimsNote, healthClaimsPrompt, leaveOutHealthClaims, parseHealthReading, readHealthClaims,
  type HealthClaimKind, type HealthDraft,
} from "../health-claims";
import { touchesHealth } from "@/lib/i18n/health-words";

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

type Answer = Partial<Record<HealthClaimKind | "refers" | "depends", string[]>> & { sources?: Array<[string, string]>; treatsPeople?: boolean };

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
    treatsPeople: a.treatsPeople ?? false, illness: ids(a.illness), use: ids(a.use), warning: ids(a.warning), refers: ids(a.refers), depends: ids(a.depends),
    sources: (a.sources ?? []).map(([line, link]) => ({ line: numberOf(prompt, line), link: numberOf(prompt, link) })),
  });
}

const cut = (d: HealthDraft, a: Answer, language = "en") => leaveOutHealthClaims(d, parseHealthReading(answer(d, a), d)!, { isSource, language });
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
    expect(body(leaveOutHealthClaims(linked, reading, { isSource: (href) => isSource(href) && href !== SOURCE }))).toBe("<p>It smells fresh.</p>");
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
    // A list before a table announces nothing.
    expect(body(cut(draft(`<ul><li>Pine</li></ul>${table(bad)}<p>A.</p>`), a))).toBe("<ul><li>Pine</li></ul><p>A.</p>");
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
    // One with a source under it announces that.
    const item = announced(`<li>Thyme, used for coughs, says the <a href="${SOURCE}">agency</a></li>`);
    expect(cut(item, { illness: ["For a cough", "Thyme"] })).toMatchObject({ html: item.html, left: [] });
  });

  it("is the section under a heading, unless something in it is sourced", () => {
    const section = (inner: string) => `<h2>Origin</h2><p>From plants.</p><h3>Which oil for bronchitis?</h3>${inner}<h2>Choice</h2><p>Read the label.</p>`;
    const r = cut(draft(section("<p>Eucalyptus is fresh. It clears the chest.</p>")), { illness: ["Which oil for", "It clears"] });
    expect(body(r)).toBe("<h2>Origin</h2><p>From plants.</p><h2>Choice</h2><p>Read the label.</p>");
    expect(r.removed.map((c) => c.sentence)).toEqual(["Which oil for bronchitis?", "It clears the chest."]);
    const sourced = draft(section(`<p>For bronchitis the <a href="${SOURCE}">agency</a> names eucalyptus.</p>`));
    expect(cut(sourced, { illness: ["Which oil for", "For bronchitis"] }).html).toBe(sourced.html);
  });

  it("is not the description, nor the section under a heading, that names the article's own subject, once it has a source for something it says of it", () => {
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
    const bare = cut(about("the agency"), a);
    expect(body(bare)).toBe("");
    expect(bare.left).toEqual([{ sentence: "Creams for eczema", why: "illness" }]);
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
    for (const raw of [null, "", "I cannot help with that.", '{"illness":[1]}', '{"illness":3,"use":[]}', '{"illness":[],"use":[{"line":3}]}', '{"illness":[99],"use":[]}']) {
      expect(parseHealthReading(raw, d), String(raw)).toBeNull();
    }
    const odd = parseHealthReading('```json\n{"illness":[0,99,"1",1.5,null,3],"use":[],"sources":[null,{"line":3},{"line":"3","link":"1"}]}\n```', d)!;
    expect([...odd.lines]).toEqual([[1, { why: "illness", sources: [] }], [3, { why: "illness", sources: [1] }]]);
    expect(odd.treatsPeople).toBe(false);
  });

  it("is asked once, and no answer is not an empty one", async () => {
    const d = draft("<p>Pine is fresh.</p>");
    const ask = vi.fn(async () => answer(d, {}));
    expect(await readHealthClaims(d, { keyword: "oils" }, { ask })).toEqual({ treatsPeople: false, lines: new Map() });
    expect(ask).toHaveBeenCalledExactlyOnceWith("content/health-claims", healthClaimsPrompt(d, { keyword: "oils" }), expect.objectContaining({ maxTokens: 2000 }));
    expect(await readHealthClaims(d, { keyword: "oils" }, { ask: async () => null })).toBeNull();
  });
});

describe("a draft nobody could read", () => {
  it("needs a person when it names an illness, something people take or the field, in each language with a list", () => {
    const cases: Array<[string, string]> = [
      ["en", "Eucalyptus is used for bronchitis."], ["en", "It is safe in pregnancy."], ["it", "Contro il mal di testa."], ["it", "Sicuro in gravidanza."], ["es", "Alivia la tos."],
      ["fr", "Une huile essentielle de pin."], ["de", "Es hilft bei Migräne."], ["tr", "Uykusuzluk için kullanılır."], ["pt", "Alivia a bronquite."], ["pt", "Good for anxiety."],
    ];
    for (const [language, text] of cases) expect(touchesHealth(text, language), text).toBe(true);
  });

  it("does not when it is about something else, and does in a language with no list", () => {
    expect(touchesHealth("How to choose a CRM for a small team.", "en")).toBe(false);
    expect(touchesHealth("Como escolher uma mesa de jantar.", "pt")).toBe(false);
    expect(touchesHealth("Hoe kies je een tafel.", "nl")).toBe(true);
  });
});
