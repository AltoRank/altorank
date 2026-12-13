import { NextResponse } from "next/server";
import { sweepSignupReminders } from "@/lib/email/signup-reminders";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { createServiceClient } from "@/lib/supabase/server";
import { publishArticleCore, PublishError } from "@/lib/publishing/core";
import { PlanRequiredError } from "@/lib/publishing/plan-gate";
import { lastSuccessfulPushAt, recordPublish } from "@/lib/publishing/log";
import { cadenceDueState, cadenceLocalDate, withoutPaused } from "@/lib/publishing/cadence";
import type { PublishingCadence } from "@/lib/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { urlIsLive, deriveBlogBaseUrl } from "@/lib/cms/blog-url";
import { submitForIndexing, type IndexingResult } from "@/lib/seo/indexing";
import { announceArticlePublished, announcePublishFailed } from "@/lib/email/article-events";
import { runAutoApprovals, type AutoApproveResult } from "@/lib/publishing/auto-approve";
import { sendHeldDigests } from "@/lib/email/held-digest";
import { sendHeldSetupFailures } from "@/lib/onboarding/run-store";
import { observedCron } from "@/lib/observability/cron";

export const maxDuration = 60;

type Result = {
  articleId: string;
  workspaceId: string;
  status: "success" | "error" | "skipped";
  error?: string;
  /** Why a cadence was passed over ("before publish time", "workspace paused", …). */
  detail?: string;
  /** What the notification did, so a run says whom it told. */
  emailed?: string;
};

/**
 * Publishing is the one thing this product does to somebody else's website,
 * and the cron does it while nobody is watching. Until now both outcomes were
 * silent: a success appeared as a row in the dashboard, and a failure appeared
 * as an article quietly back in review and a gap in the calendar.
 *
 * Both are announced here, after the article row and the publish_log row are
 * already written, and neither can fail the run - `announce*` swallow their own
 * errors and return a line for this JSON.
 */
async function announceSuccess(supabase: SupabaseClient, articleId: string): Promise<string> {
  return announceArticlePublished(supabase, articleId);
}

async function run(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const now = new Date();
  const results: Result[] = [];

  // A paused site publishes nothing, however it was paused (by hand from the
  // switcher, or account-wide from Billing). The other crons filter on the
  // workspace row; here the queue is articles and cadences, so the paused set
  // is read once and both phases skip it. A read failure is a failure: an
  // empty set would mean "nothing is paused", and publishing to a paused
  // client's site is exactly the mistake this exists to prevent.
  const { data: pausedRows, error: pausedError } = await supabase
    .from("workspaces")
    .select("id")
    .eq("status", "paused");
  if (pausedError) {
    return NextResponse.json({ error: pausedError.message }, { status: 500 });
  }
  const pausedWorkspaceIds = new Set((pausedRows ?? []).map((w) => w.id as string));

  // ── Phase 0: automatic approvals (workspaces with the rule on) ──
  //
  // Before the cadence phase, so a draft approved here can ship in the same
  // run. The rule runs the checks the human Approve button runs and writes
  // the same row addToQueue writes; the gate in core.ts is unchanged. A
  // failure here is reported and does not stop publishing what people
  // approved by hand: those are two different promises.
  let autoApprovals: AutoApproveResult[] | { error: string } = [];
  let heldDigests: string[] = [];
  try {
    autoApprovals = await runAutoApprovals(supabase, now);
    // The rule held something a person can fix: tell the team once a day.
    // Hold-window waits and human holds are not in it (lib/email/held-digest.ts).
    heldDigests = await sendHeldDigests(supabase, autoApprovals, now);
  } catch (err) {
    autoApprovals = { error: err instanceof Error ? err.message : "unknown error" };
  }

  // Sites whose account holds no plan, found this run. Their articles stay
  // `scheduled` and ship when the plan comes back (lib/publishing/plan-gate.ts);
  // marking them failed would lose the schedule and email a failure that is
  // not one.
  const needsPlan = new Set<string>();

  // ── Phase 1: per-article overrides (scheduled_at <= now) ──
  //
  // Read in rounds that leave out the sites found to need a plan: those
  // articles stay due, and a batch that is all theirs would otherwise hold
  // back every other site's article behind them, run after run.
  const attempted = new Set<string>();
  for (let round = 0; round < OVERRIDE_ROUNDS; round++) {
    const { data: overrideArticles, error: overrideError } = await readDueOverrides(supabase, now, needsPlan);

    // Publishing is the one cron whose "nothing to do" is indistinguishable from
    // "the queue could not be read", and the cost of getting that wrong is a
    // scheduled article that silently never ships.
    if (overrideError) {
      return NextResponse.json({ error: overrideError.message }, { status: 500 });
    }

    const refusedBefore = needsPlan.size;
    for (const article of withoutPaused(overrideArticles ?? [], pausedWorkspaceIds)) {
      if (attempted.has(article.id) || needsPlan.has(article.workspace_id)) continue;
      attempted.add(article.id);
      results.push(await publishScheduled(supabase, article, now, needsPlan));
    }
    // Another round only when this one found a site to leave out.
    if (needsPlan.size === refusedBefore) break;
  }

  // ── Phase 2: workspace cadence (scheduled_at IS NULL) ──
  // Every site's cadence, on purpose: the scheduler reads them all, then
  // publishes per site. Scoping it would publish only one site. (No longer in
  // workspace-scope-guard's ALLOWED list only because the per-site lookup
  // below now sits inside its line window.)
  const { data: cadences, error: cadenceError } = await supabase
    .from("publishing_cadences")
    .select("*")
    .eq("enabled", true);

  if (cadenceError) {
    return NextResponse.json({ error: cadenceError.message }, { status: 500 });
  }

  const allCadences = (cadences ?? []) as PublishingCadence[];

  for (const cadence of withoutPaused(allCadences, pausedWorkspaceIds)) {
    // "Already published today" is what keeps this idempotent now that the
    // window is gone. Without it a cron running more than once a day would
    // publish the whole queue in a single day. publish_log already records
    // every cron publish, so the check costs one indexed lookup per cadence.
    // Fails closed: a log that cannot be read is not "never published", or
    // an hourly cron would publish once an hour.
    let lastPushed: string | null;
    try {
      lastPushed = await lastSuccessfulPushAt(supabase, cadence.workspace_id);
    } catch (err) {
      results.push({
        articleId: "",
        workspaceId: cadence.workspace_id,
        status: "error",
        error: `publish log unreadable, cadence skipped: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    const lastLocalDate = lastPushed ? cadenceLocalDate(cadence.timezone, new Date(lastPushed)) : null;

    const due = cadenceDueState(cadence, now, lastLocalDate);
    if (!due.due) {
      results.push({ articleId: "", workspaceId: cadence.workspace_id, status: "skipped", detail: due.reason });
      continue;
    }

    // Find oldest scheduled article without a specific scheduled_at
    const { data: queueArticles, error: queueError } = await supabase
      .from("articles")
      .select("id, workspace_id")
      .eq("workspace_id", cadence.workspace_id)
      .eq("status", "scheduled")
      .is("scheduled_at", null)
      .order("created_at", { ascending: true })
      .limit(1);

    // One workspace's unreadable queue should not abort the other workspaces'
    // slots, but it must not read as an empty queue either.
    if (queueError) {
      results.push({
        articleId: "",
        workspaceId: cadence.workspace_id,
        status: "error",
        error: `queue lookup: ${queueError.message}`,
      });
      continue;
    }

    const article = queueArticles?.[0];
    if (!article) {
      results.push({ articleId: "", workspaceId: cadence.workspace_id, status: "skipped", detail: "nothing scheduled" });
      continue;
    }

    if (needsPlan.has(article.workspace_id)) {
      results.push({ articleId: article.id, workspaceId: article.workspace_id, status: "skipped", detail: "needs a plan" });
      continue;
    }
    results.push(await publishScheduled(supabase, article, now, needsPlan));
  }

  // A paused workspace's cadence is skipped, and says so: a run that publishes
  // nothing must be distinguishable from a run that had nothing to consider.
  for (const cadence of allCadences) {
    if (pausedWorkspaceIds.has(cadence.workspace_id)) {
      results.push({ articleId: "", workspaceId: cadence.workspace_id, status: "skipped", detail: "workspace paused" });
    }
  }

  // ── Phase 3: confirm git publishes that a build has had time to deploy ──
  //
  // Only git reaches here. Every other adapter returns a URL its own API has
  // already confirmed; a commit returns a prediction. Until that prediction
  // resolves, nothing is submitted to IndexNow and the article does not claim a
  // URL it cannot back up.
  //
  // The budget is deliberately generous. A queued Netlify or Vercel build can
  // sit for minutes, and a wrongly-abandoned article costs more than a few
  // extra HEADs: the content is committed either way, so the only thing at
  // stake is whether we can point at it.
  const verified = await verifyPendingPublishes(supabase, now);

  // First looks that failed and stayed failed: emailed here, once a rerun
  // from the screen has had its chance (lib/onboarding/run-store.ts). This is
  // the hourly cron, so the email goes within the hour after the hold.
  const setupFailed = await sendHeldSetupFailures(supabase, now.getTime()).catch((err) => ({
    error: err instanceof Error ? err.message : "unknown error",
  }));

  // Signups who left for the code and never confirmed: a new link about an
  // hour later and once more a day later (lib/email/signup-reminders.ts).
  // Here because this is the cron that runs every hour.
  const signupReminders = await sweepSignupReminders(supabase, now);

  const published = results.filter((r) => r.status === "success").length;
  const errors = results.filter((r) => r.status === "error").length;

  return NextResponse.json({
    success: true,
    published,
    errors,
    verified,
    autoApprovals,
    heldDigests,
    setupFailed,
    signupReminders,
    results,
  });
}

/** Due per-article overrides, oldest first, leaving out `leaveOut`'s sites. */
function readDueOverrides(
  supabase: SupabaseClient,
  now: Date,
  leaveOut: ReadonlySet<string>,
): PromiseLike<{ data: { id: string; workspace_id: string }[] | null; error: { message: string } | null }> {
  const due = supabase
    .from("articles")
    .select("id, workspace_id")
    .eq("status", "scheduled")
    .not("scheduled_at", "is", null)
    .lte("scheduled_at", now.toISOString());
  const kept = leaveOut.size ? due.not("workspace_id", "in", `(${[...leaveOut].join(",")})`) : due;
  return kept.order("scheduled_at", { ascending: true }).limit(20);
}

/** Rounds phase 1 may read, each leaving out the sites found to need a plan. */
const OVERRIDE_ROUNDS = 3;

/**
 * Publish one due article and record what happened. A site whose account
 * needs a plan is a skip, not a failure: the article stays `scheduled`, no
 * failure is logged or emailed, and the site is added to `needsPlan` so the
 * rest of the run passes it over.
 */
async function publishScheduled(
  supabase: SupabaseClient,
  article: { id: string; workspace_id: string },
  now: Date,
  needsPlan: Set<string>,
): Promise<Result> {
  try {
    const result = await publishArticleCore(supabase, article.id);
    await recordPublish(supabase, {
      articleId: article.id,
      workspaceId: article.workspace_id,
      status: "success",
      triggeredBy: "cron",
      destinationId: result.destinationId,
      publishMode: result.publishMode,
    });
    return {
      articleId: article.id,
      workspaceId: article.workspace_id,
      status: "success",
      emailed: await announceSuccess(supabase, article.id),
    };
  } catch (err) {
    if (err instanceof PlanRequiredError) {
      needsPlan.add(article.workspace_id);
      return { articleId: article.id, workspaceId: article.workspace_id, status: "skipped", detail: "needs a plan" };
    }
    const errorMsg = err instanceof Error ? err.message : "Unknown error";
    // Which connection it was going through, so a retry can use the same one.
    const context = err instanceof PublishError ? err.context : null;
    await supabase
      .from("articles")
      .update({ status: "error", updated_at: now.toISOString() })
      .eq("id", article.id);
    await recordPublish(supabase, {
      articleId: article.id,
      workspaceId: article.workspace_id,
      status: "error",
      error: errorMsg,
      triggeredBy: "cron",
      destinationId: context?.destinationId,
      publishMode: context?.publishMode,
    });
    return {
      articleId: article.id,
      workspaceId: article.workspace_id,
      status: "error",
      error: errorMsg,
      emailed: await announcePublishFailed(supabase, {
        articleId: article.id,
        workspaceId: article.workspace_id,
        reason: errorMsg,
        // One email per failure, not per article: the same article failing
        // again after somebody fixed the connection is news.
        attemptKey: now.toISOString(),
      }),
    };
  }
}

/** Passes before a pending URL is called unconfirmed. At a 15-minute cron, ~2 hours. */
const MAX_VERIFY_ATTEMPTS = 8;

/** Attempt at which a still-404 URL is treated as a wrong convention, not a slow build. */
const REDERIVE_AT_ATTEMPT = 4;

type PendingArticle = {
  id: string;
  workspace_id: string;
  slug: string;
  published_url: string | null;
  indexing_status: IndexingResult | null;
};

async function verifyPendingPublishes(
  supabase: SupabaseClient,
  now: Date,
): Promise<{ confirmed: number; stillPending: number; unconfirmed: number }> {
  const out = { confirmed: 0, stillPending: 0, unconfirmed: 0 };

  const { data: pending } = await supabase
    .from("articles")
    .select("id, workspace_id, slug, published_url, indexing_status")
    .eq("status", "live")
    .eq("indexing_status->>urlVerified", "pending")
    .limit(50);

  for (const article of (pending ?? []) as PendingArticle[]) {
    const attempts = (article.indexing_status?.attempts ?? 0) + 1;
    let url = article.published_url;
    if (!url) continue;

    let live = await urlIsLive(url);

    /**
     * A URL that is still missing after several passes is usually not a slow
     * build - it is the wrong prefix. By now the build has almost certainly
     * run, so the site's sitemap may list the post under its real path. Re-read
     * it once and try that before giving up.
     */
    if (!live && attempts === REDERIVE_AT_ATTEMPT) {
      const derived = await deriveBlogBaseUrl(url);
      if (derived) {
        const retry = `${derived.baseUrl}/${article.slug}${derived.trailingSlash ? "/" : ""}`;
        if (retry !== url && (await urlIsLive(retry))) {
          url = retry;
          live = true;
        }
      }
    }

    if (live) {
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

      await supabase
        .from("articles")
        .update({
          published_url: url,
          indexing_status: { ...indexing, urlVerified: "confirmed", attempts },
          updated_at: now.toISOString(),
        })
        .eq("id", article.id);
      out.confirmed++;
      // Held back until now on purpose: the URL a git publish returns is a
      // prediction until a build resolves it, and an email carrying a link
      // that 404s is worse than no email. This is the first moment there is
      // an address we have actually fetched.
      await announceArticlePublished(supabase, article.id);
      continue;
    }

    if (attempts >= MAX_VERIFY_ATTEMPTS) {
      /**
       * Never confirmed. The commit succeeded and the Markdown is in the repo,
       * so the content is not lost - but we cannot say where it is, and an
       * account showing a client a link that 404s is worse than showing none.
       * Back to review, with the URL cleared rather than left as a bad claim.
       */
      await supabase
        .from("articles")
        .update({
          status: "review",
          published_url: null,
          indexing_status: {
            indexnow: "awaiting-build",
            google: "awaiting-build",
            urlVerified: "unconfirmed",
            attempts,
          } satisfies IndexingResult,
          updated_at: now.toISOString(),
        })
        .eq("id", article.id);

      const reason =
        "Committed to the repo, but the published URL never resolved. " +
        "Check the site built, and that the blog URL on the connection is right.";
      await supabase.from("publish_log").insert({
        article_id: article.id,
        workspace_id: article.workspace_id,
        status: "error",
        error: reason,
        triggered_by: "cron",
      });
      // The article has just gone back to review with its URL cleared, after
      // up to two hours of quiet retrying. Nobody watching a dashboard would
      // see that happen.
      await announcePublishFailed(supabase, {
        articleId: article.id,
        workspaceId: article.workspace_id,
        reason,
        destination: "git",
        committed: true,
        attemptKey: `unconfirmed:${attempts}`,
      });
      out.unconfirmed++;
      continue;
    }

    await supabase
      .from("articles")
      .update({
        indexing_status: { ...(article.indexing_status ?? {}), attempts },
      })
      .eq("id", article.id);
    out.stillPending++;
  }

  return out;
}

/**
 * Every run of this job lands in `system_events` (lib/observability/cron.ts):
 * a throw or a 5xx as an error, per-item failures as a warning, and a clean
 * run as one `info` row — which is the only thing anywhere that proves the
 * schedule is still firing.
 */
export const GET = observedCron("cron.publish", run);
