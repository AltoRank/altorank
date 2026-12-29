import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticlePrompt } from "@/lib/ai/types";
import type { ArticleResearch } from "@/lib/seo/research";
import { countWords, extractArticleMeta } from "@/lib/ai/utils";

// The whole generation path on the draft a shop's first article came back as,
// in a language the locale contract does not describe: the shop never named,
// two links promising a catalogue of the article's subject that open the page
// of everything it sells, and illnesses it helps with and how much to take,
// without a source. Every paid call is mocked; the shop, its pages and the
// article are invented.

const DOMAIN = "loja-verde.example";
const S = `https://${DOMAIN}`;
const KEYWORD = "chá verde benefícios";
const OFFERING = "Catálogo de chá verde com aconselhamento personalizado";

vi.mock("@/lib/billing/quota", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/quota")>()),
  getQuota: async () => ({ limit: null, used: 0, remaining: null, reason: "plan", plan: "agency" }),
}));
vi.mock("@/lib/billing/spend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/spend")>()),
  recordSpend: async () => undefined,
}));
vi.mock("@/lib/billing/default-spend", () => ({ spendClient: () => null }));

const RESEARCH: ArticleResearch = {
  keyword: KEYWORD, language: "Portuguese", intent: { intent: "info", confidence: "high", signals: [], lexicon: false },
  competitors: [], peopleAlsoAsk: ["O chá verde cura a gripe?", "Como se guarda o chá verde?"], aiOverview: null, relatedKeywords: [], existingPerformance: null, adjacentQueries: [],
  recommendedWordCount: 900, wordCountBasis: "test", layers: [], sourceFigures: [],
  sourceReview: { ownDomain: DOMAIN, rivals: ["outra-loja.example"], classes: [{ host: "armazem.example", class: "supplier_retailer", by: "model" }], model: "ok", heldBack: [] },
};
vi.mock("@/lib/seo/research", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/seo/research")>()),
  gatherArticleResearch: async () => structuredClone(RESEARCH),
}));
vi.mock("@/lib/ai/article-questions", () => ({
  selectArticleQuestions: async (q: string[]) => ({ status: "qualified", kept: q, decisions: [] }),
}));
// The plan's brief: the page is the profile's, the offering the model's words.
vi.mock("@/lib/keyword-research/opportunity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/keyword-research/opportunity")>()),
  assertAutonomousTopic: async () => ({
    status: "qualified", audience: "Quem começa a beber chá", buyingJob: "Escolher um chá verde", offering: OFFERING,
    angle: "Chá verde: benefícios e como escolher", format: "article", conversionPath: `${S}/catalogo`, reason: "Procuram-no",
  }),
}));

// The shop as it answers: everything on one page, no green tea on it, and in
// the menu a page for that, one for its coffees and one for its mugs.
const listing = `<html><head><title>Catálogo de bebidas | Loja Verde</title></head><body>
  <nav><a href="/catalogo/cha-verde">Chá verde</a><a href="/catalogo/cafes">Cafés</a><a href="/catalogo/canecas">Canecas</a></nav><main><h1><span class="visually-hidden">Coleção: </span>Catálogo de bebidas</h1>
  <a href="/produto/cafe-moido">Café moído</a><a href="/produto/cafe-em-grao">Café em grão</a><a href="/produto/caneca-azul">Caneca azul</a></main></body></html>`;
vi.mock("@/lib/public-tools/safe-fetch", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/public-tools/safe-fetch")>();
  return {
    ...real,
    safeFetch: async (url: string) => {
      if (url !== `${S}/catalogo`) throw new real.FetchFailedError("the domain does not resolve", url);
      return { requestedUrl: url, url, status: 200, headers: {}, body: listing, bodyBuffer: Buffer.from(listing), bytes: listing.length, truncated: false, redirects: [], tlsUnverified: false, timeMs: 1 };
    },
  };
});
vi.mock("@/lib/seo/link-resolver", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/seo/link-resolver")>()),
  fetchLinkTargets: async () => [],
}));
vi.mock("@/lib/linking/targets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/linking/targets")>()),
  fetchKnownPages: async () => [{ url: `${S}/blog/guardar-cha` }],
}));
const GONE = "https://revista.example/estudo";
vi.mock("@/lib/seo/link-check", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/seo/link-check")>();
  return {
    ...real,
    verifyOutboundLinks: async (html: string) => ({ html: real.unwrapLinks(html, DOMAIN, new Set([GONE])), checks: [{ url: GONE, status: 404, ok: false, verdict: "dead", removed: true, checkedAt: "" }] }),
  };
});
const video = { title: "" };
const CURES = "O chá verde cura a insónia";
vi.mock("@/lib/youtube/search", () => ({ searchYouTubeVideos: async () => [{ videoId: "v1", title: video.title, channelTitle: "Canal" }] }));

/** What the reader of health claims is asked, and the lines it lists, by the words they start with. Null: it gives no answer. */
const read: string[] = [];
const LISTED = {
  illness: ["Ajuda na", "Alivia a bronquite", "Alivia a gripe", "Acalma a tosse", "Baixa a febre", "Pode aliviar", "Trava a azia", "Afasta a gastrite"],
  use: ["Tome 3 g", "Aplique o óleo"], warning: ["Não dê", "Nunca misture"], refers: ["Se está grávida"],
};
let lists: Partial<typeof LISTED> | null = LISTED;
vi.mock("@/lib/keyword-research/buyer-model", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/keyword-research/buyer-model")>()),
  askStructured: async (operation: string, prompt: string) => {
    if (operation !== "content/health-claims") return null;
    read.push(prompt);
    const ids = (starts: string[] = []) => starts.flatMap((t) => prompt.match(new RegExp(`^(\\d+)\\.(?: \\[[^\\]]+\\])? ${t}`, "m"))?.[1] ?? []);
    return lists && JSON.stringify({ treatsPeople: false, subject: "", illness: ids(lists.illness), use: ids(lists.use), warning: ids(lists.warning), refers: ids(lists.refers), depends: [], sources: [] });
  },
}));

const MODEL_HTML =
  "<h1>Chá verde: benefícios e como escolher</h1>" +
  "<p>O chá verde é uma infusão de folhas não oxidadas, com sabor fresco e menos amargo do que o preto.</p>" +
  "<h2>De onde vem?</h2><p>A planta é a mesma do chá preto e do branco: muda a forma de tratar a folha depois da colheita. No Japão, a folha é aquecida a vapor logo a seguir; na China, numa chapa quente. Em ambos os casos, o calor trava a oxidação e a folha guarda a cor.</p>" +
  "<p>A altura da colheita também conta. As folhas da primavera são mais doces e mais caras, as do verão mais fortes. Num bom rótulo encontra o país, a região e o ano, e é por aí que se comparam dois chás com o mesmo nome e preços diferentes.</p>" +
  `<h2>Como se escolhe?</h2><p>Compare os tipos no <a href="${S}/catalogo">catálogo de chá verde</a> antes de decidir.</p>` +
  `<h2>Como se guarda?</h2><p>Num frasco fechado, como em <a href="${S}/blog/guardar-cha">guardar o aroma</a>. Veja o <a href="${S}/catalogo">catálogo de chá verde com aconselhamento personalizado</a>.</p>` +
  "<h2>Para que serve?</h2><p>Tem um sabor fresco. Ajuda na insónia e nas enxaquecas. Tome 3 g por dia, antes de deitar.</p>" +
  "<ul><li>Alivia a bronquite</li><li>Serve contra a asma</li></ul><p>Não dê a crianças. Se está grávida, fale com o seu médico.</p>" +
  "<h2>O que dizem os estudos?</h2>" +
  `<p>Acalma a tosse, segundo uma <a href="https://outra-loja.example/cha">loja</a>. Baixa a febre, segundo um <a href="https://armazem.example/cha">armazém</a>. Trava a azia, dizem os <a href="https://mercado.example/dp/cha">compradores</a>. Afasta a gastrite (<a href="${GONE}">Silva et al. 2019</a>). Pode aliviar o enjoo, segundo a <a href="https://agencia.example/cha">agência</a>.</p>` +
  "<h2>Como se prepara?</h2><p>A água não deve ferver.</p><ol><li>Aqueça-a a setenta graus</li><li>Junte as folhas</li><li>Espere dois minutos</li></ol><p> Mais tempo ou mais calor tiram-lhe a doçura e deixam-no amargo. As mesmas folhas dão para uma segunda chávena, mais leve, e para uma terceira se o chá for bom. Um bule pequeno ajuda, porque a água arrefece depressa e a infusão fica igual da primeira à última chávena.</p>" +
  "<p>Também a água conta. Uma água muito calcária deixa uma película à superfície e apaga os aromas mais finos; uma água leve deixa-os ouvir. Quem compara dois chás deve fazê-lo com a mesma água, a mesma quantidade de folhas e o mesmo tempo, ou está a comparar o modo de preparar e não o chá.</p>" +
  `<h2>Folha solta ou saqueta?</h2><p>A folha solta abre-se na água e dá mais do que uma infusão. A saqueta é mais prática, e costuma levar folha partida, que tinge a água num instante e se esgota à primeira. Para um copo no trabalho, a saqueta chega; para uma tarde em casa, a folha compensa. Há também <a href="${GONE}">saquetas grandes</a>, de pano, com folha inteira: custam mais, e ficam entre uma coisa e outra.</p>` +
  "<p>O preço por grama engana. Uma lata de cem gramas que dá três infusões por colher sai mais barata do que uma caixa de vinte saquetas, mesmo quando custa o dobro. Vale a pena fazer a conta por chávena, e começar por uma embalagem pequena até saber de que perfil se gosta.</p>" +
  "<p>As cores também contam uma história. Uma infusão muito escura foi feita com água demasiado quente ou com folha velha; uma verde pálida, com pouca folha ou pouco tempo. Entre as duas há um amarelo claro que é o sinal de que tudo correu bem. As folhas abertas no fundo do bule dizem o resto: inteiras, macias e de um verde vivo num chá bem tratado, partidas e baças num chá que esperou demais na prateleira.</p>" +
  "<p>Quem gosta de chá frio pode deixar as folhas em água do frigorífico durante uma noite. Sai uma bebida leve, doce e sem amargor, que aguenta dois dias numa garrafa fechada.</p>" +
  "<meta-description>Benefícios do chá verde e como escolher. Alivia a gripe.</meta-description>";

/** Of a business that sells no such thing. */
const TABLES_HTML = `<h1>Mesas de jantar: como escolher</h1><p>${"Uma mesa redonda poupa espaço e deixa todos à conversa. ".repeat(30).trim()}</p><h2>Como se mede?</h2><p>Com uma fita. Aplique o óleo com um pano. Nunca misture lixívia com vinagre.</p><ol><li>Meça a sala</li><li>Conte as cadeiras</li><li>Deixe passagem</li></ol><meta-description>Como escolher uma mesa.</meta-description>`;

const prompts: ArticlePrompt[] = [];
vi.mock("@/lib/ai/provider", () => ({
  resolveProvider: () => ({
    async *streamArticle(prompt: ArticlePrompt) {
      prompts.push(prompt);
      const written = prompt.keyword === KEYWORD ? MODEL_HTML : TABLES_HTML;
      yield written;
      const meta = extractArticleMeta(written);
      return { html: meta.cleanHtml, title: meta.title, metaDescription: meta.metaDescription, wordCount: countWords(meta.cleanHtml), tokensUsed: 10, inputTokens: 5, outputTokens: 5 };
    },
  }),
}));

import { generateArticle } from "../generate";
import { buildSystemPrompt } from "@/lib/ai/prompts";

const saved: Record<string, unknown>[] = [];
const SHOP = { name: "Loja Verde", description: "Chás, plantas medicinais e suplementos alimentares.", conversionUrl: `${S}/catalogo` };
const ROWS: Record<string, Record<string, unknown>[]> = {
  workspaces: [{
    id: "ws1", account_id: "acc1", domain: DOMAIN, ai_provider: null, ai_model: null, language: "pt", brand_style: null,
    location_code: null, status: "active", paused_until: null, business_profile: SHOP,
  }],
  site_pages: [{ url: `${S}/catalogo`, title: "Catálogo de bebidas | Loja Verde", h1: "Catálogo de bebidas", page_type: "page", status: 200, extract: null }],
};

/** Reads answer from ROWS; the article's saves are kept. */
function client() {
  const reading = (table: string) => {
    const rows = ROWS[table] ?? [];
    const one = async () => ({ data: rows[0] ?? null, error: null });
    const chain: Record<string, unknown> = { single: one, maybeSingle: one, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, count: rows.length, error: null }).then(ok) };
    for (const m of ["eq", "or", "in", "not", "is", "ilike", "neq", "gte", "gt", "lt", "order", "limit"]) chain[m] = () => chain;
    return chain;
  };
  const done = { eq: async () => ({ error: null }) };
  return {
    from: (table: string) => ({
      select: () => reading(table),
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: table === "articles" ? "a1" : "job1" }, error: null }) }) }),
      update: (row: Record<string, unknown>) => {
        if (table === "articles") saved.push(row);
        return done;
      },
      upsert: async () => ({ error: null }),
      delete: () => done,
    }),
  } as never;
}

beforeEach(() => {
  saved.length = 0;
  prompts.length = 0;
  read.length = 0;
  lists = LISTED;
  video.title = "Como preparar chá verde";
  ROWS.workspaces[0].business_profile = SHOP;
});

describe("a shop's first article, through the whole generation path", () => {
  it("names the shop, links its pages by what they are, and makes no health claim it cannot source", async () => {
    const result = await generateArticle({ supabase: client(), workspaceId: "ws1", keyword: KEYWORD, autonomous: true, callerEmail: null });
    const html = result.html;
    const notes = (result.research.reviewNotes ?? []).join("\n");

    // 1. The closing section is there, in no language but the shop's own names.
    expect(html).toContain(
      `<section class="cta"><h2 id="loja-verde">Loja Verde</h2><p><a href="${S}/catalogo">Catálogo de bebidas</a> · <a href="${S}">${DOMAIN}</a></p></section>`,
    );
    expect(html).not.toMatch(/Learn more|published by|Get in touch|Visit /);
    expect(notes).toContain(`We did not find the business's name, "Loja Verde", in the article's own text, before its closing section.`);

    // 2. Both links to the page of everything say no more than that, in the
    // sentences the writer wrote; the one to a post is left alone.
    expect(html).toContain(`no <a href="${S}/catalogo">catálogo</a> de chá verde antes de decidir.`);
    expect(html).toContain(`Veja o <a href="${S}/catalogo">catálogo</a> de chá verde com aconselhamento personalizado.`);
    expect(html).toContain(`<a href="${S}/blog/guardar-cha">guardar o aroma</a>`);
    expect(notes).toMatch(/2 links to the page of everything the shop sells .* called it a page of one thing: .* check that they are true of the shop/);

    // And the writer was told what that page is, and to name the shop.
    const asked = buildSystemPrompt(prompts[0]);
    expect(prompts[0].siteFacts?.briefPage).toMatchObject({ name: "Catálogo de bebidas", offering: null, general: true });
    expect(asked).toContain(`- Link ${S}/catalogo only by its own name, "Catálogo de bebidas".`);
    expect(asked).toContain("- Say the business's name, Loja Verde, in the article's own text at least once");
    expect(asked.match(/offering is a planning note/g)).toHaveLength(1);

    // 4. Read for health claims, in a language the contract does not describe:
    // no illness, dose or warning without a source, and the reader still sent to a doctor.
    // The reader passed over one, which the words of its language give away.
    expect(read).toHaveLength(1);
    expect(read[0]).toContain("Name: Loja Verde");
    expect(html).toContain("<p>Tem um sabor fresco.</p><p>Se está grávida, fale com o seu médico.</p>");
    expect(html).not.toMatch(/insónia|enxaqueca|bronquite|asma|3 g por dia|crianças/);
    // A shop is no source for one, a rival or not, nor one nobody classified,
    // and neither is a page that is gone; a health body is.
    expect(html).toMatch(/<p>Pode aliviar o enjoo, segundo a <a [^>]*href="https:\/\/agencia\.example\/cha"[^>]*>agência<\/a>\.<\/p>/);
    expect(html).not.toMatch(/tosse|febre|azia|gastrite|Silva/);
    // The link that is gone is so in the lines that stay, too.
    expect(html).toContain("Há também saquetas grandes, de pano,");
    expect(result.metaDescription).toBe("Benefícios do chá verde e como escolher.");
    expect(result.research.healthReview).toMatchObject({ read: true, removed: { length: 10 }, left: [] });
    expect(notes).toMatch(/Left out 10 lines that named an illness or gave a health instruction without a source, 1 of them a warning/);
    // The count saved is of what is left, and no video comes in with a title
    // nobody read, though this one names no illness.
    expect(result.wordCount).toBe(countWords(html.slice(0, html.indexOf('<section class="cta">'))));
    expect(html).not.toContain("video-embed");
    expect(asked).toMatch(/THIS IS A HEALTH TOPIC[\s\S]*Name an illness, a symptom or a complaint only in a sentence that links to the page saying it/);
    expect(prompts[0].research?.peopleAlsoAsk).toEqual(["Como se guarda o chá verde?"]);
  }, 20_000);

  it("goes by the topic when no line says that something helps", async () => {
    const { research } = await generateArticle({ supabase: client(), workspaceId: "ws1", keyword: "óleos essenciais", autonomous: true, callerEmail: null });
    expect(research.healthReview?.left.map((c) => c.why)).toEqual(["use", "warning"]);
  }, 20_000);

  it("leaves the claims of a page it rewrites to its owner", async () => {
    video.title = CURES;
    const { html, research } = await generateArticle({ supabase: client(), workspaceId: "ws1", keyword: KEYWORD, autonomous: true, callerEmail: null, refreshOf: { existingHtml: MODEL_HTML, brief: "Keep it." } });
    expect(html).toContain("Ajuda na insónia e nas enxaquecas.");
    expect(html).toContain("video-embed");
    expect(read).toEqual([]);
    expect(research.healthReview).toBeUndefined();
  }, 20_000);

  it("keeps the draft and says so when nobody could read it for health claims", async () => {
    lists = null;
    const { html, research } = await generateArticle({ supabase: client(), workspaceId: "ws1", keyword: KEYWORD, autonomous: true, callerEmail: null });
    expect(html).toContain("Ajuda na insónia e nas enxaquecas.");
    expect(research.healthReview).toEqual({ read: false, removed: [], left: [] });
    expect(research.reviewNotes?.join("\n")).toMatch(/touches on health and was not checked for claims without a source/);
  }, 20_000);

  it("reads an article about anything for them, and leaves it whole when it is about something else", async () => {
    ROWS.workspaces[0].business_profile = { ...SHOP, description: "Mesas e cadeiras." };
    video.title = "Como medir uma mesa";
    const write = () => generateArticle({ supabase: client(), workspaceId: "ws1", keyword: "mesas de jantar", autonomous: true, callerEmail: null });
    const { html, research } = await write();
    expect(read).toHaveLength(1);
    expect(buildSystemPrompt(prompts[0])).toContain("IF THIS SUBJECT TOUCHES HEALTH");
    // An instruction and a warning that have nothing to do with it stay,
    // whatever the reader says; the instruction is a person's to look at.
    expect(html).toContain("Aplique o óleo com um pano. Nunca misture lixívia com vinagre.");
    expect(research.healthReview).toEqual({ read: true, removed: [], left: [{ sentence: "Aplique o óleo com um pano.", why: "use" }] });
    // No stranger's video next to something of health, nor one that claims what the article may not.
    expect(html).not.toContain("video-embed");
    lists = { warning: LISTED.warning };
    expect((await write()).html).not.toContain("video-embed");
    lists = {};
    const quiet = await write();
    expect(quiet.research.healthReview).toEqual({ read: true, removed: [], left: [] });
    expect(quiet.html).toContain("video-embed");
    video.title = CURES;
    expect((await write()).html).not.toContain("video-embed");
    lists = null;
    const unread = await write();
    expect(unread.research.healthReview).toBeUndefined();
    expect(unread.research.reviewNotes?.join("\n") ?? "").not.toMatch(/health and was not checked/);
  }, 30_000);
});
