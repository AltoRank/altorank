"use server";

import { revalidatePath } from "next/cache";
import { removeTitleHeading } from "@/lib/content/on-page";
import { createClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/require-auth";
import { discoverKeywords, storedCpc } from "@/lib/seo/keywords";
import { checkRankings } from "@/lib/seo/serp";
import { syncBacklinks } from "@/lib/seo/backlinks";
import { scoreArticle } from "@/lib/seo/scoring";
import { fetchKnownPages } from "@/lib/linking/targets";
import type { Workspace, Keyword, Article } from "@/lib/types";
import { buildRankingRows } from "@/lib/seo/rankings";
import { canSpend } from "@/lib/billing/spend-gate";
import { takePlanUse } from "@/lib/billing/plan-uses";
import { articleBodyForSession } from "@/lib/billing/body-lock";
import { readWorkspaceLanguage } from "@/lib/i18n/workspace-language";
import type { BillingOutcome } from "@/lib/billing/failure";

// Every export below buys DataForSEO data, and none of them was gated: a free
// account whose drafts were spent could re-run discovery, re-check every
// keyword's position and re-pull backlinks as often as it liked.
//
// The refusal is returned, not thrown. Next.js replaces a thrown server-action
// message with an opaque digest in production (lib/billing/failure.ts), and
// "your account is out of free drafts" arriving as a hex string is the one
// thing a paywall must not do. `BillingOutcome` is the shape the billing
// actions already settled on for exactly this.

// ---------------------------------------------------------------------------
// runKeywordResearch
// ---------------------------------------------------------------------------

export async function runKeywordResearch(
  workspaceId: string,
): Promise<BillingOutcome<{ discovered: number }>> {
  const { accountId, user } = await requireAuth(undefined, { workspaceId });
  const supabase = await createClient();

  const gate = await canSpend(supabase, accountId, {
    userEmail: user.email ?? undefined,
    workspaceId,
    action: "keyword-research",
  });
  if (!gate.allowed) return { ok: false, error: gate.message };

  // Fetch workspace to get domain
  const { data: workspace, error: wsError } = await supabase
    .from("workspaces")
    .select("*")
    .eq("id", workspaceId)
    .single();

  if (wsError || !workspace) {
    throw new Error("Workspace not found");
  }

  const ws = workspace as Workspace;
  if (!ws.domain) {
    throw new Error("Workspace has no domain configured");
  }

  const use = await takePlanUse("research", gate.quota, { accountId, workspaceId });
  if (!use.ok) return { ok: false, error: use.error };

  // Call DataForSEO with workspace locale
  // withDifficulty matches what cron/analyze already requests. This path ran
  // without it, which is why a fresh onboarding produced 1,000 keywords with
  // 1,000 null difficulties while the cron's discoveries had numbers: two
  // callers of one function, drifted by a flag.
  const keywords = await discoverKeywords(ws.domain, {
    languageCode: ws.language ?? "en",
    locationCode: ws.location_code ?? 2840,
    withDifficulty: true,
  }).catch(async (err) => {
    await use.giveBack();
    throw err;
  });

  // Upsert into keywords table. Provenance is stamped on new rows only: a
  // re-run refreshes volume and difficulty on rows that exist but must not
  // relabel a competitor's keyword as an ads one.
  const { data: known } = await supabase
    .from("keywords")
    .select("term")
    .eq("workspace_id", workspaceId);
  const knownTerms = new Set((known ?? []).map((k) => (k.term as string).toLowerCase()));
  const rows = keywords.map((kw) => ({
    workspace_id: workspaceId,
    term: kw.keyword,
    volume: kw.volume,
    difficulty: kw.difficulty,
    // The one field that prices the traffic later. Fetched on every call
    // since day one and dropped here until migration 060.
    cpc: storedCpc(kw.cpc),
    intent: kw.intent,
    status: "new" as const,
    // keywords_for_site is the ads endpoint; say so, so the rollup can.
    ...(knownTerms.has(kw.keyword.toLowerCase()) ? {} : { source_type: "ads" as const }),
  }));

  if (rows.length > 0) {
    const { error: upsertError } = await supabase
      .from("keywords")
      .upsert(rows, { onConflict: "workspace_id,term", ignoreDuplicates: false });

    if (upsertError) {
      throw new Error(`Failed to upsert keywords: ${upsertError.message}`);
    }
  }

  revalidatePath("/keywords");

  return { ok: true, discovered: keywords.length };
}

// ---------------------------------------------------------------------------
// checkSerpPositions
// ---------------------------------------------------------------------------

export async function checkSerpPositions(
  workspaceId: string,
): Promise<BillingOutcome<{ checked: number }>> {
  const { accountId, user } = await requireAuth(undefined, { workspaceId });
  const supabase = await createClient();

  // One paid SERP call per keyword row in the workspace, uncapped: the single
  // most expensive button an unpaid account could press.
  const gate = await canSpend(supabase, accountId, {
    userEmail: user.email ?? undefined,
    workspaceId,
    action: "serp-lookup",
  });
  if (!gate.allowed) return { ok: false, error: gate.message };

  // Fetch workspace domain
  const { data: workspace, error: wsError } = await supabase
    .from("workspaces")
    .select("*")
    .eq("id", workspaceId)
    .single();

  if (wsError || !workspace) {
    throw new Error("Workspace not found");
  }

  const ws = workspace as Workspace;
  if (!ws.domain) {
    throw new Error("Workspace has no domain configured");
  }

  // Fetch all keywords for workspace
  const { data: keywordsData, error: kwError } = await supabase
    .from("keywords")
    .select("*")
    .eq("workspace_id", workspaceId);

  if (kwError) {
    throw new Error(`Failed to fetch keywords: ${kwError.message}`);
  }

  const keywords = (keywordsData ?? []) as Keyword[];
  if (keywords.length === 0) return { ok: true, checked: 0 };

  const terms = keywords.map((k) => k.term);

  // Call DataForSEO SERP check with workspace locale
  const rankings = await checkRankings(terms, ws.domain, {
    languageCode: ws.language ?? "en",
    locationCode: ws.location_code ?? 2840,
  });

  // Build a map of term -> keyword id
  const termToId = new Map(keywords.map((k) => [k.term, k.id]));

  // Insert ranking records
  const rankingRows = buildRankingRows(rankings, termToId);

  if (rankingRows.length > 0) {
    const { error: insertError } = await supabase
      .from("keyword_rankings")
      .insert(rankingRows);

    if (insertError) {
      throw new Error(`Failed to insert rankings: ${insertError.message}`);
    }
  }

  revalidatePath("/keywords");

  return { ok: true, checked: rankingRows.length };
}

// ---------------------------------------------------------------------------
// fetchBacklinks
// ---------------------------------------------------------------------------

export async function fetchBacklinks(
  workspaceId: string,
): Promise<BillingOutcome<Awaited<ReturnType<typeof syncBacklinks>>>> {
  const { accountId, user } = await requireAuth(undefined, { workspaceId });
  const supabase = await createClient();

  const gate = await canSpend(supabase, accountId, {
    userEmail: user.email ?? undefined,
    workspaceId,
    action: "backlink-lookup",
  });
  if (!gate.allowed) return { ok: false, error: gate.message };

  const { data: workspace, error: wsError } = await supabase
    .from("workspaces")
    .select("id, domain")
    .eq("id", workspaceId)
    .single();
  if (wsError || !workspace) throw new Error("Workspace not found");
  if (!workspace.domain) throw new Error("Workspace has no domain configured");

  const result = await syncBacklinks(supabase, workspaceId, workspace.domain as string);
  revalidatePath("/backlinks");
  return { ok: true, ...result };
}

// ---------------------------------------------------------------------------
// scoreArticleSeo
// ---------------------------------------------------------------------------

export async function scoreArticleSeo(articleId: string) {
  await requireAuth();
  const supabase = await createClient();

  // The article with its text, read on the server once the caller's client
  // has shown it can see the row and the trial gate is open for its account
  // (lib/billing/body-lock.ts). The score's notes quote the text, so an
  // account before its trial is refused rather than scored. Throws "Article
  // not found" for a row the caller cannot see, as this did before.
  const article = await articleBodyForSession<Article>(articleId);

  // The site's domain, so the internal-link check can tell the site's own
  // pages from the ones it cites. Best effort: a missing domain scores the
  // way it always did, it does not stop the score.
  const { data: ws } = await supabase
    .from("workspaces")
    .select("domain")
    .eq("id", article.workspace_id)
    .single();
  // Not best effort: an unreadable language is "not checked", never English.
  const language = await readWorkspaceLanguage(supabase, article.workspace_id, "seo.score");

  // Convert Tiptap JSON content to HTML string for scoring.
  // If content is stored as Tiptap JSON, we serialise it simply;
  // if it's already a string, use it directly.
  let htmlContent: string;
  if (typeof article.content === "string") {
    htmlContent = article.content;
  } else if (article.content && typeof article.content === "object") {
    // Basic Tiptap JSON -> text extraction
    htmlContent = tiptapToHtml(article.content);
  } else {
    htmlContent = "";
  }

  if (!article.keyword) {
    throw new Error("Article has no target keyword set");
  }

  // The pages this article may link to, so a same-domain link to a page not
  // in the pool is not counted as an internal link. Same list the generator
  // and the editor read.
  const knownPages = await fetchKnownPages(supabase, article.workspace_id, articleId);

  // Run the scoring, on the body as it will publish: the publisher takes the
  // title's <h1> out, and the title is the page's H1 (lib/content/on-page.ts).
  const result = scoreArticle(removeTitleHeading(htmlContent, article.title).html, article.keyword, {
    metaDescription: article.meta_description,
    siteDomain: ws?.domain ?? null,
    knownPages,
    targetWordCount: article.research?.recommendedWordCount ?? null,
    title: article.title,
    language,
    titleIsPageH1: true,
  });

  // Insert the audit record
  const { error: auditError } = await supabase.from("seo_audits").insert({
    article_id: articleId,
    score: result.score,
    checks: result.checks,
  });

  if (auditError) {
    throw new Error(`Failed to insert SEO audit: ${auditError.message}`);
  }

  // Update the article's seo_score
  const { error: updateError } = await supabase
    .from("articles")
    // Persist the per-check breakdown, not just the aggregate. scoreArticle
    // already returns checks[] with a name, a pass/fail and a note for each of
    // the 11 checks; storing only result.score threw that away and left the
    // reviewer with an unexplained number.
    .update({
      seo_score: result.score,
      seo_checks: result.checks,
      updated_at: new Date().toISOString(),
    })
    .eq("id", articleId);

  if (updateError) {
    throw new Error(`Failed to update article score: ${updateError.message}`);
  }

  revalidatePath("/articles");
  revalidatePath(`/content/${articleId}`);

  return result;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Minimal Tiptap JSON to HTML converter.
 * Handles the common node types; enough for SEO scoring purposes.
 */
function tiptapToHtml(doc: Record<string, unknown>): string {
  if (!doc || !Array.isArray((doc as { content?: unknown[] }).content)) return "";

  const nodes = (doc as { content: TiptapNode[] }).content;
  return nodes.map(nodeToHtml).join("");
}

type TiptapNode = {
  type: string;
  content?: TiptapNode[];
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
};

function nodeToHtml(node: TiptapNode): string {
  if (node.type === "text") {
    let text = node.text ?? "";
    if (node.marks) {
      for (const mark of node.marks) {
        if (mark.type === "bold") text = `<strong>${text}</strong>`;
        if (mark.type === "italic") text = `<em>${text}</em>`;
        if (mark.type === "link") {
          const href = (mark.attrs?.href as string) ?? "#";
          text = `<a href="${href}">${text}</a>`;
        }
      }
    }
    return text;
  }

  const children = (node.content ?? []).map(nodeToHtml).join("");

  switch (node.type) {
    case "heading": {
      const level = (node.attrs?.level as number) ?? 2;
      return `<h${level}>${children}</h${level}>`;
    }
    case "paragraph":
      return `<p>${children}</p>`;
    case "bulletList":
      return `<ul>${children}</ul>`;
    case "orderedList":
      return `<ol>${children}</ol>`;
    case "listItem":
      return `<li>${children}</li>`;
    case "blockquote":
      return `<blockquote>${children}</blockquote>`;
    case "codeBlock":
      return `<pre><code>${children}</code></pre>`;
    case "horizontalRule":
      return "<hr />";
    case "hardBreak":
      return "<br />";
    default:
      return children;
  }
}
