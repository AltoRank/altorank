import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticlePrompt } from "@/lib/ai/types";
import type { ArticleResearch } from "@/lib/seo/research";
import { extractArticleMeta } from "@/lib/ai/utils";

// The whole generation path on the draft a shop's first article came back as,
// in a language the locale contract does not describe: the shop never named,
// and two links promising a catalogue of the article's subject that open the
// page of everything it sells. Every paid call is mocked; the shop, its pages
// and the article are invented.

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
  competitors: [], peopleAlsoAsk: [], aiOverview: null, relatedKeywords: [], existingPerformance: null, adjacentQueries: [],
  recommendedWordCount: 900, wordCountBasis: "test", layers: [], sourceFigures: [],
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
vi.mock("@/lib/seo/link-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/seo/link-check")>()),
  verifyOutboundLinks: async (html: string) => ({ html, checks: [] }),
}));

const MODEL_HTML =
  "<h1>Chá verde: benefícios e como escolher</h1>" +
  "<p>O chá verde é uma infusão de folhas não oxidadas, com sabor fresco e menos amargo do que o preto.</p>" +
  `<h2>Como se escolhe?</h2><p>Compare os tipos no <a href="${S}/catalogo">catálogo de chá verde</a> antes de decidir.</p>` +
  `<h2>Como se guarda?</h2><p>Num frasco fechado, como em <a href="${S}/blog/guardar-cha">guardar o aroma</a>. Veja o <a href="${S}/catalogo">catálogo de chá verde com aconselhamento personalizado</a>.</p>` +
  "<meta-description>Benefícios do chá verde e como escolher.</meta-description>";

const prompts: ArticlePrompt[] = [];
vi.mock("@/lib/ai/provider", () => ({
  resolveProvider: () => ({
    async *streamArticle(prompt: ArticlePrompt) {
      prompts.push(prompt);
      yield MODEL_HTML;
      const meta = extractArticleMeta(MODEL_HTML);
      return { html: meta.cleanHtml, title: meta.title, metaDescription: meta.metaDescription, wordCount: 90, tokensUsed: 10, inputTokens: 5, outputTokens: 5 };
    },
  }),
}));

import { generateArticle } from "../generate";
import { buildSystemPrompt } from "@/lib/ai/prompts";

const saved: Record<string, unknown>[] = [];
const ROWS: Record<string, Record<string, unknown>[]> = {
  workspaces: [{
    id: "ws1", account_id: "acc1", domain: DOMAIN, ai_provider: null, ai_model: null, language: "pt", brand_style: null,
    location_code: null, status: "active", paused_until: null,
    business_profile: { name: "Loja Verde", description: "Chás, cafés e acessórios.", conversionUrl: `${S}/catalogo` },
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
});

describe("a shop's first article, through the whole generation path", () => {
  it("names the shop, and links its pages by what they are", async () => {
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
  }, 20_000);
});
