// ---------------------------------------------------------------------------
// What the site already answers, for the first look's choice of topic
// ---------------------------------------------------------------------------
//
// The first look proposed and planned searches the owner's own site already
// answers (2026-12-11): a clinic's first article was the search its service
// page targets, and the writer then refused it as a duplicate, so the run
// ended with nothing written; a plumber's was the first question on its own
// FAQ page; a shop's was a subject it had fifteen posts on. Two causes. The
// topic prompt was shown page titles only, forty at most, from the pages the
// crawl had read - a FAQ's questions are in no title, and a site whose crawl
// was skipped looked like a site with one page. And nothing compared a
// proposed search with what the site owns before choosing it; only the
// writer did, after the plan.
//
// So everything already known about the site's own pages is gathered here,
// with no request of its own: the crawled pages (`site_pages`: title,
// address, the H2/H3 the crawl kept) and the link pool (`link_targets`: every
// address the sitemap and feeds list, read before planning). It is shown to
// the model, and it is compared with each proposed search by the one answer
// to "is this the same search" (lib/keyword-research/intent.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import type { IntentLeader } from "@/lib/keyword-research/intent-leaders";
import type { OwnPage } from "@/lib/content/own-page-names";

export interface OwnPages {
  /** Pages with a title, for the prompt's list. */
  titled: Array<{ title: string; path: string }>;
  /** Every other address, as its last segment's words ("best sleep masks"). */
  slugs: string[];
  /** Headings that ask a question, as written: a FAQ's entries. */
  questions: string[];
  /** The searches those pages own, to compare a proposed search with. */
  owned: IntentLeader[];
  /** Every page, by address: what a shop is known to have (./shop-stock.ts). */
  pages: OwnPage[];
}

export const EMPTY_OWN_PAGES: OwnPages = { titled: [], slugs: [], questions: [], owned: [], pages: [] };

type SitePageRow = { url: string; path?: string | null; title?: string | null; h1?: string | null; keyword?: string | null; extract?: unknown };
type LinkTargetRow = { url: string; path?: string | null; title?: string | null };

const MAX_SLUGS = 400;
const MAX_QUESTIONS = 120;

/** An address's last segment as words; empty for the root and for ids. */
export function slugWords(url: string): string {
  try {
    const path = /^https?:\/\//i.test(url) ? new URL(url).pathname : url;
    const last = path.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(last).replace(/\.[a-z]{2,5}$/i, "").replace(/[-_+]+/g, " ").replace(/\b\d{4,}\b/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  } catch {
    return "";
  }
}

/** A title without the site's name after it: "How to Wear a Sleep Mask | Brand" is "how to wear a sleep mask". */
function titleHead(title: string): string {
  return title.split(/\s+[|·•–—-]\s+|\s*:\s+/)[0].replace(/\s+/g, " ").trim().toLowerCase();
}

const words = (s: string) => s.split(" ").filter(Boolean).length;
const pathKey = (row: { url: string; path?: string | null }) => {
  const raw = row.path || row.url;
  try {
    return (/^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw).replace(/\/+$/, "").toLowerCase() || "/";
  } catch {
    return raw.toLowerCase();
  }
};

/** Pure: what the site answers, from rows already read. */
export function ownPagesFrom(sitePages: readonly SitePageRow[], linkTargets: readonly LinkTargetRow[] = []): OwnPages {
  const titled: OwnPages["titled"] = [];
  const slugs: string[] = [];
  const questions: string[] = [];
  const owned: IntentLeader[] = [];
  const pages: OwnPage[] = [];
  const seenPath = new Set<string>();
  const seenSlug = new Set<string>();
  const seenQuestion = new Set<string>();
  const seenTerm = new Set<string>();
  const own = (term: string, url: string) => {
    // One word is a subject, not a search: "boilers" owns nothing.
    if (words(term) < 2 || seenTerm.has(term)) return;
    seenTerm.add(term);
    owned.push({ kind: "page", keywordId: null, url, term, organicUrls: null, stage: "live" });
  };

  for (const row of [...sitePages, ...linkTargets] as Array<SitePageRow & LinkTargetRow>) {
    if (!row?.url) continue;
    const key = pathKey(row);
    const first = !seenPath.has(key);
    seenPath.add(key);
    const title = (row.title || row.h1 || "").trim();
    const slug = slugWords(row.path || row.url);
    if (first) {
      pages.push({ url: row.url, title: row.title ?? null, h1: row.h1 ?? null });
      if (title) {
        titled.push({ title, path: row.path ?? row.url });
        own(titleHead(title), row.url);
      } else if (words(slug) >= 2 && !seenSlug.has(slug) && slugs.length < MAX_SLUGS) {
        slugs.push(slug);
      }
      if (slug) seenSlug.add(slug);
      own(slug, row.url);
    }
    // The search the crawl found the page targets, when it found one.
    if (typeof row.keyword === "string" && row.keyword.trim()) own(row.keyword.replace(/\s+/g, " ").trim().toLowerCase(), row.url);
    const headings = (row.extract as { headings?: unknown } | null | undefined)?.headings;
    if (!Array.isArray(headings)) continue;
    for (const h of headings) {
      if (typeof h !== "string") continue;
      const q = h.replace(/\s+/g, " ").trim();
      // A question, in the scripts that mark one: Latin, Arabic (؟), full-width (？).
      if (!/[?؟？]$/.test(q) || q.length > 140 || words(q) < 3) continue;
      const k = q.toLowerCase();
      if (seenQuestion.has(k)) continue;
      seenQuestion.add(k);
      if (questions.length < MAX_QUESTIONS) questions.push(q);
      own(k.replace(/[?؟？]+$/, "").trim(), row.url);
    }
  }
  return { titled, slugs, questions, owned, pages };
}

/**
 * The site's own pages as the first look reads them. Never throws: without
 * them the plan is chosen as it was before, and the writer's own duplicate
 * check still stands behind it.
 */
export async function readOwnPages(supabase: SupabaseClient, workspaceId: string): Promise<OwnPages> {
  try {
    const [pages, links] = await Promise.all([
      supabase.from("site_pages").select("url, path, title, h1, keyword, extract").eq("workspace_id", workspaceId).limit(500),
      supabase.from("link_targets").select("url, path, title").eq("workspace_id", workspaceId).eq("enabled", true).limit(1000),
    ]);
    return ownPagesFrom((pages.data ?? []) as SitePageRow[], links.error ? [] : ((links.data ?? []) as LinkTargetRow[]));
  } catch (err) {
    console.warn(`[first look] the site's own pages could not be read: ${err instanceof Error ? err.message : err}`);
    return EMPTY_OWN_PAGES;
  }
}
