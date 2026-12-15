import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Article } from "@/lib/types";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { readArticlesWhole } from "@/lib/articles/body-read";
import { articleForSession, articlesForSession, sessionBodyLockedForWorkspace } from "@/lib/billing/body-lock";

// Every read here asks the caller's own client for ids only - RLS decides
// which rows, as it always did - and hands them to the trial gate's body lock,
// which reads the rows whole on the server and withholds the text from an
// account that has not started its trial (lib/billing/body-lock.ts). A client
// token cannot select the body columns at all since migration 097, so `*`
// through the caller's client would be refused by the database.
//
// These are what the dashboard pages render, and the dashboard layout's
// redirect for a gated account is not enough on its own: a layout is not
// re-rendered on client navigation, so the page's read is the one place the
// refusal always happens.

export async function getArticles(
  workspaceId?: string,
  status?: string,
  sort?: string,
): Promise<Article[]> {
  const supabase = await createClient();
  let query = supabase.from("articles").select("id");

  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  if (status) query = query.eq("status", status);

  if (sort === "title") {
    query = query.order("title", { ascending: true });
  } else if (sort === "score") {
    query = query.order("seo_score", { ascending: false });
  } else if (sort === "volume") {
    query = query.order("volume", { ascending: false });
  } else {
    query = query.order("updated_at", { ascending: false });
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return articlesForSession<Article>((data ?? []) as { id: string }[]);
}

/**
 * Deduplicated per request: the editor route's `generateMetadata` wants the
 * title and the page wants the whole row, so both called this on every load.
 */
export const getArticle = cache(async function getArticle(
  id: string,
): Promise<Article | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("articles")
    .select("id, workspace_id")
    .eq("id", id)
    .single();

  if (error || !data) return null;
  if (freePreviewEnabled()) {
    if (await sessionBodyLockedForWorkspace(data.workspace_id, data.id)) return null;
    const [row] = await readArticlesWhole<Article>([data.id]);
    return row?.workspace_id === data.workspace_id ? row : null;
  }
  return articleForSession<Article>(data as { id: string });
});

/**
 * The dashboard's recent-articles strip.
 *
 * Takes the workspace for the same reason `getArticles` does: it renders one
 * row below a list that is already scoped, and unscoped it filled that strip
 * with another client's drafts while the page said it was about this one.
 */
export async function getRecentArticles(
  limit: number = 6,
  workspaceId?: string,
): Promise<Article[]> {
  const supabase = await createClient();
  let query = supabase
    .from("articles")
    .select("id")
    .order("updated_at", { ascending: false })
    .limit(limit);

  if (workspaceId) query = query.eq("workspace_id", workspaceId);

  const { data, error } = await query;

  if (error) throw new Error(error.message);
  return articlesForSession<Article>((data ?? []) as { id: string }[]);
}
