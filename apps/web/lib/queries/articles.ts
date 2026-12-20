import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Article } from "@/lib/types";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { readArticlesWhole } from "@/lib/articles/body-read";
import { articleForSession, articlesForSession, firstSetupDraft, sessionBodyLockedForWorkspace } from "@/lib/billing/body-lock";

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

/** A row the caller can see, whose text the free preview keeps closed for them. */
export type ClosedInPreview = {
  title: string | null;
  /** The caller owns the article's account. */
  owner: boolean;
  /** The site the article belongs to: the page moves the scope there, so a trial asked for here is that account's. */
  workspaceId: string;
  /** This is the account's first setup draft, the one the preview opens for its owner. */
  first: boolean;
};

/**
 * Why `getArticle` answered null for an article the caller's own client can
 * see: during the free preview one draft opens, the first one setup wrote,
 * and only for the account's owner (lib/billing/body-lock.ts). A teammate who
 * clicked that draft in their own article list was shown a 404, as if the row
 * were not there. This says which case it is, so the page can say so; it
 * opens nothing. Null when the row is not theirs to see, or is not closed.
 */
export const previewClosedArticle = cache(async function previewClosedArticle(
  id: string,
): Promise<ClosedInPreview | null> {
  if (!freePreviewEnabled()) return null;
  const supabase = await createClient();
  // Through the person's client: RLS answers whether the row is theirs to
  // see. The title is one of the columns a client token may read (097).
  const { data: seen } = await supabase.from("articles").select("id, workspace_id, title").eq("id", id).maybeSingle();
  if (!seen) return null;
  if (!(await sessionBodyLockedForWorkspace(seen.workspace_id as string, seen.id as string))) return null;
  const { data: { user } } = await supabase.auth.getUser();
  const { data: site } = await supabase.from("workspaces").select("account_id").eq("id", seen.workspace_id).maybeSingle();
  if (!user || !site) return null;
  const { data: member } = await supabase.from("account_members").select("role")
    .eq("account_id", site.account_id).eq("user_id", user.id).maybeSingle();
  const first = await firstSetupDraft(site.account_id as string);
  return {
    title: (seen.title as string | null) ?? null,
    owner: member?.role === "owner",
    workspaceId: seen.workspace_id as string,
    first: first !== null && first.workspaceId === seen.workspace_id && first.articleId === seen.id,
  };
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
