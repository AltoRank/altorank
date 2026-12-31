"use server";

import { revalidatePath } from "next/cache";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/require-auth";
import { needsPlanToShip, CHOOSE_PLAN_MESSAGE } from "@/lib/billing/quota";
import { articleBodyForSession } from "@/lib/billing/body-lock";
import { resolveCMSAdapter } from "@/lib/cms/adapter";
import { decryptConfig } from "@/lib/crypto";
import { deliverArticle, publishArticleCore, PublishError, type PublishContext } from "@/lib/publishing/core";
import { chooseDestination, toDestinations, type IntegrationRow } from "@/lib/publishing/destinations";
import { recordPublish } from "@/lib/publishing/log";
import { retryPublishCore } from "@/lib/publishing/retry";
import type { PublishResult } from "@/lib/cms/types";
import { submitForIndexing } from "@/lib/seo/indexing";
import { announceDraftApproved } from "@/lib/email/approval-events";
import type { CMSConfig } from "@/lib/types";
import { sentBackToReview } from "@/lib/articles/approval";
import { z } from "zod";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { sessionTrialGate, sessionBodyLockedForWorkspace } from "@/lib/billing/body-lock";
import { refusedWhileViewingAs } from "@/lib/auth/impersonation";
import { readVisibleArticle } from "@/lib/articles/body-read";
import type { Article } from "@/lib/types";
import { recordArticlesApproved } from "@/lib/onboarding/step-events";
import { refuseUnsourcedFiguresIn, writeApproval } from "@/lib/articles/approve";

/**
 * Whether shipping these articles needs a plan, asked of the account that owns
 * each article's site. It was asked of `requireAuth`'s account, and for a
 * person in two accounts that could be a different one from the article's: a
 * member of a paying account who also owns a never-trialed one was told to
 * choose a plan to approve the paying account's own drafts (round-4 review).
 * The rows are read through the caller's client, so RLS decides which exist;
 * an article they cannot see is refused further on, by the step that reads it.
 */
async function shipNeedsPlan(
  supabase: Awaited<ReturnType<typeof createClient>>,
  articleIds: string[],
  email: string | null | undefined,
): Promise<boolean> {
  const { data: articles, error } = await supabase.from("articles").select("workspace_id").in("id", articleIds);
  if (error) throw new Error(`Could not read the articles: ${error.message}`);
  const siteIds = [...new Set((articles ?? []).map((a) => a.workspace_id as string).filter(Boolean))];
  if (!siteIds.length) return false;
  const { data: sites, error: siteError } = await supabase.from("workspaces").select("account_id").in("id", siteIds);
  if (siteError) throw new Error(`Could not read the articles' sites: ${siteError.message}`);
  for (const accountId of new Set((sites ?? []).map((w) => w.account_id as string))) {
    if (await needsPlanToShip(supabase, accountId, email)) return true;
  }
  return false;
}

/**
 * `destinationId` is the workspace_integrations row the person picked in the
 * editor when the workspace has more than one CMS connected. Omitted, the core
 * falls back to where the article already went, then to the first connection.
 */
export async function publishArticle(articleId: string, destinationId?: string | null): Promise<PublishOutcome> {
  const { user } = await requireAuth();
  return outcome(() => sendArticle(articleId, destinationId, user.email));
}

/**
 * What Publish and Retry answer with. A failure is returned rather than thrown:
 * Next replaces the message of an error thrown by a server action with a
 * generic sentence in production, and here the message says what to do next.
 */
type PublishOutcome =
  | { ok: true; url: string; status?: PublishResult["status"]; publishMode?: PublishContext["publishMode"] }
  | { ok: false; message: string };

async function outcome(send: () => Promise<PublishResult & Partial<PublishContext>>): Promise<PublishOutcome> {
  try {
    const { url, status, publishMode } = await send();
    return { ok: true, url, status, publishMode };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The article could not be published. Try again in a minute." };
  }
}

async function sendArticle(articleId: string, destinationId: string | null | undefined, email: string | null | undefined) {
  const supabase = await createClient();
  if (await shipNeedsPlan(supabase, [articleId], email)) throw new Error(CHOOSE_PLAN_MESSAGE);

  // Fetch workspace_id up front so we can log to publish_log on BOTH the success
  // and the error path — closing the manual-publish audit gap fully (the cron
  // logs successes and failures; the manual path previously logged only success).
  const { data: art } = await supabase
    .from("articles")
    .select("workspace_id")
    .eq("id", articleId)
    .single();

  return runAndLog(supabase, articleId, art?.workspace_id ?? null, () =>
    publishArticleCore(supabase, articleId, { destinationId }),
  );
}

/** A separate action, never reachable by approval, bulk tools, cron or retry.
 * The sign-off reserves the one delivery without adding an article to a queue.
 */
type PreviewRequest = {
  articleId: string; destinationId: string; mode: "publish" | "draft"; version: string; confirmed: true;
};

export async function publishPreviewArticle(input: PreviewRequest) {
  try {
    const result = await sendPreview(input);
    return { ok: true as const, held: result.publishMode === "draft" || result.status === "draft" };
  } catch (error) {
    return { ok: false as const, message: error instanceof Error ? error.message : "Unable to deliver the article." };
  }
}

async function sendPreview(input: PreviewRequest) {
  if (!freePreviewEnabled()) throw new Error(CHOOSE_PLAN_MESSAGE);
  const request = z.object({
    articleId: z.string().uuid(), destinationId: z.string().uuid(),
    mode: z.enum(["publish", "draft"]), version: z.string().datetime({ offset: true }), confirmed: z.literal(true),
  }).parse(input);
  const viewing = await refusedWhileViewingAs("Publishing the first draft");
  if (viewing) throw new Error(viewing);
  const client = await createClient();
  const article = await readVisibleArticle<Article>(client, request.articleId);
  if (!article || article.status !== "review" || !article.content || article.updated_at !== request.version) {
    throw new Error("Reload the saved draft and review it again before publishing.");
  }
  const workspaceId = article.workspace_id;
  const { user, accountId } = await requireAuth(["owner"], { workspaceId });
  if (!user.email_confirmed_at || await sessionTrialGate(accountId, user.email ?? null) !== "gated"
      || await sessionBodyLockedForWorkspace(workspaceId, article.id)) throw new Error(CHOOSE_PLAN_MESSAGE);
  const db = createServiceClient();
  await refuseUnsourcedFiguresIn(db, article);
  let claimed = false;
  const finish = async (outcome: "live" | "draft" | "uncertain") => {
    const { error } = await db.from("preview_publications").update({ outcome })
      .eq("account_id", accountId).eq("article_id", article.id).eq("outcome", "pending");
    if (error) console.error("[preview] Could not reconcile the publication", error.message);
  };
  try {
    const result = await runAndLog(client, article.id, workspaceId, () =>
      deliverArticle(client, article, article.id, {
        destinationId: request.destinationId,
        preview: {
          ownerId: user.id, version: request.version,
          async claim(context) {
            if (context.destinationId !== request.destinationId || context.publishMode !== request.mode) {
              throw new Error("The connection changed. Review the destination again.");
            }
            const { data, error } = await db.rpc("claim_preview_publication", {
              p_account: accountId, p_site: workspaceId, p_article: article.id, p_owner: user.id,
              p_version: request.version, p_content: article.content, p_destination: request.destinationId, p_mode: request.mode,
            });
            if (error || data !== true) throw new Error("This draft or its free delivery is no longer available. Reload to check the status.");
            claimed = true;
          },
        },
      }),
    );
    await finish(result.publishMode === "draft" || result.status === "draft" ? "draft" : "live");
    await recordArticlesApproved(db, [{ id: article.id, workspaceId, status: "approved" }], user.id);
    revalidatePath("/content");
    return result;
  } catch (error) {
    if (!claimed) throw error;
    await finish("uncertain");
    revalidatePath(`/content/${article.id}`);
    throw new Error("We couldn't confirm delivery. Check your CMS before doing anything else. We won't send a duplicate.");
  }
}

/**
 * Run one publish attempt and write its publish_log row either way.
 *
 * The row carries which connection the attempt used and in which mode - on
 * success from the result, on failure from the PublishError the core throws
 * once a destination is known. A failure before that (not approved, nothing
 * connected) is logged with neither, and is not something a retry can fix.
 */
async function runAndLog(
  supabase: Awaited<ReturnType<typeof createClient>>,
  articleId: string,
  workspaceId: string | null,
  attempt: () => Promise<PublishResult & PublishContext>,
) {
  try {
    const result = await attempt();
    if (workspaceId) {
      await recordPublish(supabase, {
        articleId,
        workspaceId,
        status: "success",
        triggeredBy: "manual",
        destinationId: result.destinationId,
        publishMode: result.publishMode,
      });
    }
    revalidatePath("/articles");
    revalidatePath(`/content/${articleId}`);
    return result;
  } catch (err) {
    if (workspaceId) {
      const context = err instanceof PublishError ? err.context : null;
      await recordPublish(supabase, {
        articleId,
        workspaceId,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        triggeredBy: "manual",
        destinationId: context?.destinationId,
        publishMode: context?.publishMode,
      });
    }
    throw err;
  }
}

/**
 * Approve an article for publishing. The publish gate in publishArticleCore
 * refuses anything not approved, so this is the editorial checkpoint. Records
 * who approved + when (the sign-off). On a site with a publishing schedule
 * the article also takes the next slot (review → scheduled, see
 * writeApproval); without one it is review → approved, for Publish now.
 */
export async function approveArticle(articleId: string): Promise<{ status: "approved" | "scheduled" }> {
  const { user } = await requireAuth();
  const supabase = await createClient();
  // The free draft can be read, edited and rewritten; it cannot ship without
  // a plan. This is the one paywall in the product and it sits exactly where
  // the value is, not at signup.
  if (await shipNeedsPlan(supabase, [articleId], user.email)) throw new Error(CHOOSE_PLAN_MESSAGE);

  // Through the person's own client: RLS decides whether they may act on it.
  if (!(await inReviewFor(supabase, [articleId])).length) throw new Error("Article must be in review to approve");

  await refuseUnsourcedFigures(supabase, articleId);

  // The approval itself is the server's write (migration 109): a signed-in
  // user's client may not set `approved` or `approved_by`, so the only way to
  // an approval is this action, after its checks, naming who pressed it.
  const [moved] = await writeApproval([articleId], user.id);
  if (!moved) throw new Error("Article must be in review to approve");

  // The sign-off is the one editorial moment somebody else needs to hear
  // about: after it the article can be scheduled or published, and a
  // colleague who was still editing the draft would otherwise find out from
  // the live site.
  // Never allowed to fail the approval, which is already recorded.
  await announceDraftApproved(articleId, user);

  revalidatePath("/articles");
  revalidatePath("/content");
  revalidatePath(`/content/${articleId}`);
  return { status: moved.status };
}

/**
 * Of `ids`, the articles this person's client can see that are in review.
 * The read is the permission check for the server-side write that follows.
 */
async function inReviewFor(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ids: string[],
): Promise<string[]> {
  const { data, error } = await supabase.from("articles").select("id").in("id", ids).eq("status", "review");
  if (error) throw new Error(`Could not read the articles: ${error.message}`);
  return (data ?? []).map((r) => r.id as string);
}

/**
 * The one hard gate on approval: a bare, unattributed figure.
 *
 * Re-runs the fact check on what is in the editor NOW, not on the report
 * stored at generation, so a reviewer who has just sourced or cut the numbers
 * is not refused on stale evidence; and stores the fresh report, so the panel
 * agrees with the refusal. Named-but-unverified sources do not block: that is
 * the reviewer's judgement, which is what the review step is for.
 */
async function refuseUnsourcedFigures(
  supabase: Awaited<ReturnType<typeof createClient>>,
  articleId: string,
) {
  // The text is read on the server (lib/billing/body-lock.ts): a client token
  // cannot select it since migration 097. The approval door has already asked
  // for a plan, so the gate is open here; it is asked again anyway, because
  // this is a read of the body and every such read asks.
  const article = await articleBodyForSession<{ content: unknown; research: unknown; workspace_id: string }>(articleId, "content, research, workspace_id");
  // The check and the stored report are shared with the session-free path
  // (lib/articles/approve.ts), so the gate is one implementation.
  await refuseUnsourcedFiguresIn(supabase, { id: articleId, ...article });
}

/**
 * Approve several review-state articles at once. Same transition, same
 * sign-off record per article; the only thing batched is the click.
 *
 * Reviewers of the autopilot tools asked for exactly this ("batch review of
 * drafts") and the tools could not offer it because their drafts were already
 * live. Ours are not. Returns the ids that actually moved, so the caller can
 * say "3 of 4 approved" when one was edited under it.
 */
export async function approveArticles(articleIds: string[]): Promise<string[]> {
  const { user } = await requireAuth();
  const supabase = await createClient();
  const asked = [...new Set(articleIds)].filter(Boolean);
  if (!asked.length) return [];
  if (await shipNeedsPlan(supabase, asked, user.email)) throw new Error(CHOOSE_PLAN_MESSAGE);
  // Only the ones this person can see, in review: the write below is the
  // server's and does not ask RLS again.
  const requested = await inReviewFor(supabase, asked);
  if (!requested.length) return [];

  // Same gate as the single approve, per article. A refused draft simply does
  // not move, and the caller's "3 of 4 approved" already covers that outcome.
  const ids: string[] = [];
  for (const id of requested) {
    try {
      await refuseUnsourcedFigures(supabase, id);
      ids.push(id);
    } catch {
      // refused: left in review
    }
  }
  if (!ids.length) return [];

  const moved = (await writeApproval(ids, user.id)).map((r) => r.id);
  // One email per article, not one per click: the recipient cares about the
  // article, and `sent_emails` is keyed by it either way.
  for (const id of moved) await announceDraftApproved(id, user);
  revalidatePath("/articles");
  for (const id of moved) revalidatePath(`/content/${id}`);
  return moved;
}

/**
 * "Not this one." A draft in a workspace that publishes automatically stays
 * in review, but the rule skips it until a person approves or archives it by
 * hand (migration 079). Recorded, like the approval it prevents.
 */
export async function holdArticle(articleId: string) {
  const { user } = await requireAuth();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("articles")
    .update({
      held_by: user.id,
      held_at: new Date().toISOString(),
      auto_approve_hold_reason: "held by a person",
      updated_at: new Date().toISOString(),
    })
    .eq("id", articleId)
    .eq("status", "review")
    .select("id")
    .single();
  if (error || !data) throw new Error("Only a draft in review can be held");
  revalidatePath("/review");
  revalidatePath(`/content/${articleId}`);
}

/** Lift a hold so the workspace rule may approve the draft again. */
export async function releaseHold(articleId: string) {
  await requireAuth();
  const supabase = await createClient();
  const { error } = await supabase
    .from("articles")
    .update({ held_by: null, held_at: null, auto_approve_hold_reason: null, updated_at: new Date().toISOString() })
    .eq("id", articleId)
    .eq("status", "review");
  if (error) throw new Error(error.message);
  revalidatePath("/review");
  revalidatePath(`/content/${articleId}`);
}

/**
 * Send an approved article back for changes (approved → review), clearing the
 * sign-off so it must be re-approved before it can publish.
 */
export async function requestChanges(articleId: string) {
  const { user } = await requireAuth();
  const supabase = await createClient();

  const { error } = await supabase
    .from("articles")
    .update({
      // Sent back by a person: the rule must not re-approve it unread.
      ...sentBackToReview(user.id, new Date().toISOString()),
      updated_at: new Date().toISOString(),
    })
    .eq("id", articleId)
    .eq("status", "approved");

  if (error) throw new Error(error.message);

  revalidatePath("/articles");
  revalidatePath(`/content/${articleId}`);
}

export async function unpublishArticle(articleId: string) {
  const { user } = await requireAuth();
  const supabase = await createClient();

  // The columns this needs and no more: `*` names the body, which a client
  // token may not read (migration 097), and unpublishing never needed it.
  const { data: article } = await supabase
    .from("articles")
    .select("id, workspace_id, external_id, cms")
    .eq("id", articleId)
    .single();

  if (!article?.external_id) throw new Error("Article has no external ID");

  const { data: wsIntegrations } = await supabase
    .from("workspace_integrations")
    .select("*, integration:integrations(*)")
    .eq("workspace_id", article.workspace_id);

  // The system the article was published to, not the first one in the list:
  // with two CMSs connected the old `find(tag === "CMS")` could ask the wrong
  // one to delete a post it never held.
  const destination = chooseDestination(toDestinations((wsIntegrations ?? []) as IntegrationRow[]), article);
  const cmsIntegration = (wsIntegrations ?? []).find((wi) => wi.id === destination.id)!;

  const config = decryptConfig(cmsIntegration.config as Record<string, unknown>) as CMSConfig;
  const adapter = resolveCMSAdapter(config);

  await adapter.unpublish(article.external_id);

  // Back to Review the way requestChanges sends it: no approval, and held,
  // so the auto-approve rule does not publish it again on the next run.
  await supabase
    .from("articles")
    .update({
      ...sentBackToReview(user.id, new Date().toISOString()),
      external_id: null,
      published_url: null,
      published_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", articleId);

  revalidatePath("/articles");
  revalidatePath(`/content/${articleId}`);
}

/**
 * Retry the last failed publish of an article.
 *
 * Same article, same connection the failed attempt used, one more publish_log
 * row pointing back at the failed one. Refuses when there is nothing failed to
 * retry - a second Publish button is what the old version amounted to - and
 * never creates a second post: the core edits in place when the article
 * already has an external id (lib/publishing/core.ts says how).
 */
export async function retryPublish(articleId: string): Promise<PublishOutcome> {
  const { user } = await requireAuth();
  return outcome(async () => {
    const supabase = await createClient();
    if (await shipNeedsPlan(supabase, [articleId], user.email)) throw new Error(CHOOSE_PLAN_MESSAGE);

    const result = await retryPublishCore(supabase, articleId, "manual");
    revalidatePath("/articles");
    revalidatePath(`/content/${articleId}`);
    return result;
  });
}

/**
 * Record that an approved article was published by hand.
 *
 * Most sites this product analyses have no CMS to post to. A Next.js, Astro or
 * Hugo site builds from a repository, and the honest answer for someone who
 * does not want to hand over a repo token is "here is the file, commit it
 * yourself". Before this there was nowhere for that to land: the article sat in
 * `approved` for ever, reading as unfinished work, and the whole flow appeared
 * broken for exactly the sites the readiness checker is best at.
 *
 * This does not publish anything. It records that a human did, which is a
 * different and much smaller claim - hence the required URL: without one there
 * is no evidence the article is anywhere, and marking it live would be the same
 * class of fiction as a fabricated metric.
 */
export async function markPublishedManually(articleId: string, publishedUrl: string) {
  await requireAuth();
  const supabase = await createClient();

  const url = publishedUrl.trim();
  if (!/^https?:\/\/\S+\.\S+/.test(url)) {
    throw new Error("Enter the full URL the article now lives at, including https://");
  }

  const { data: article } = await supabase
    .from("articles")
    .select("workspace_id, status, approved_by")
    .eq("id", articleId)
    .single();

  if (!article) throw new Error("Article not found");
  if (article.status !== "approved" || !article.approved_by) {
    throw new Error(
      `Only an approved article can be marked published (current status: ${article.status}).`,
    );
  }

  // `live` is the server's to write (migration 109); the read above, through
  // the person's client, is what says they may.
  const { error } = await createServiceClient()
    .from("articles")
    .update({
      status: "live",
      published_url: url,
      published_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", articleId)
    .eq("status", "approved");

  if (error) throw new Error(error.message);

  /**
   * Tell the engines, same as an automated publish would. This path skipped
   * indexing entirely, which is backwards: the manually published sites are
   * exactly the ones with no CMS pinging anything on their behalf. GSC
   * sitemap resubmission is omitted here on purpose - a hand-published page
   * may not be in the sitemap yet, and IndexNow takes the URL directly.
   */
  try {
    const { data: ws } = await supabase
      .from("workspaces")
      .select("indexnow_key")
      .eq("id", article.workspace_id)
      .single();
    const indexing = await submitForIndexing({
      url,
      indexNowKey: ws?.indexnow_key ?? null,
      gscToken: null,
    });
    await supabase.from("articles").update({ indexing_status: indexing }).eq("id", articleId);
  } catch (err) {
    console.warn("[publish] manual-publish indexing failed:", err);
  }

  // Same audit trail as an automated publish, so the log does not quietly omit
  // the ones a person did.
  const { error: logErr } = await supabase.from("publish_log").insert({
    article_id: articleId,
    workspace_id: article.workspace_id,
    status: "success",
    triggered_by: "manual",
  });
  if (logErr) console.error("publish_log insert failed:", logErr.message);

  revalidatePath(`/content/${articleId}`);
  revalidatePath("/articles");
}
