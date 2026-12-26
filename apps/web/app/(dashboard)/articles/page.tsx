import type { Metadata } from "next";
import Link from "next/link";
import { getWorkspaces } from "@/lib/queries/workspaces";
import { getArticles } from "@/lib/queries/articles";
import { createClient } from "@/lib/supabase/server";
import { PageHead, DotSep, StatStrip } from "@/components/ui";
import { ArticleActions } from "@/components/dashboard/article-actions";
import { coverageBucket } from "@/lib/gsc/analysis";
import { readGsc } from "@/lib/gsc/read";
import { inspectionFrom } from "@/lib/google/inspection";
import { ArticleHistory } from "@/components/dashboard/article-history";
import { HowItWorks } from "@/components/dashboard/how-it-works";
import { reviewExplainer } from "@/lib/explainers";
import { isHistoryFilter, toHistoryRow } from "@/lib/articles/history";
import type { Workspace } from "@/lib/types";
import { plural } from "@/lib/utils";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { canRetryPublish, getLastPublishes } from "@/lib/publishing/log";
import { getRequestQuota } from "@/lib/queries/quota";
import { quotaExceededMessage } from "@/lib/billing/quota";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { TrialOffer } from "@/components/billing/trial-offer";
import { trialOfferFacts } from "@/lib/billing/trial-offer";
import { soloOnSale, stripeTaxEnabled } from "@/lib/stripe";

/** ISO date `n` days ago, for the analytics window. */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

export const metadata: Metadata = { title: "Articles" };

type Props = {
  searchParams: Promise<{ status?: string }>;
};

export default async function ArticlesPage({ searchParams }: Props) {
  // Every section is about one site unless the switcher says otherwise.
  const scopeId = await getScopedWorkspaceId();
  const params = await searchParams;
  // `?status=review` is what the banner and the old Review nav link to. It
  // preselects a chip; the filtering itself is client-side over the full
  // list, so the counts beside the other chips stay true.
  const initialStatus = isHistoryFilter(params.status) ? params.status : "all";

  const supabase = await createClient();
  const since = daysAgo(30);
  // What each live article actually earned: Search Console clicks over the
  // last 30 days, attributed per article by the analytics cron. Dash when
  // nothing is attributed, because "0 clicks" and "nobody measured" are
  // different facts. Scoped like every other read on the page (AGENTS.md).
  //
  // Page rows only. The sync also stores (query, page) rows that carry the
  // article id, and summing both shapes counts every click twice
  // (lib/gsc/analysis.ts). A failed read leaves every row on its dash, as it
  // always has here: unmeasured, never zero.
  const metricsRead = readGsc(supabase, {
    workspaceId: scopeId ?? null,
    shapes: ["page"],
    article: "any",
    since,
    columns: ["article_id", "clicks", "impressions"],
  }).catch(() => ({ page: [] }));
  const [workspaces, allArticles, { page: metricRows }, { data: auth }] = await Promise.all([
    getWorkspaces(),
    getArticles(scopeId ?? undefined),
    metricsRead,
    supabase.auth.getUser(),
  ]);
  const clicksByArticle = new Map<string, number>();
  // Served in search at least once: the page is in Google's index, whatever
  // else we do or do not know about it. Kept with the newest day it was, so a
  // stored "not indexed" verdict older than that is read as overtaken.
  const servedArticles = new Map<string, string>();
  for (const m of metricRows) {
    if (!m.article_id) continue;
    clicksByArticle.set(
      m.article_id,
      (clicksByArticle.get(m.article_id) ?? 0) + (m.clicks ?? 0),
    );
    if ((m.impressions ?? 0) > 0) {
      const seen = servedArticles.get(m.article_id);
      if (!seen || m.metric_date > seen) servedArticles.set(m.article_id, m.metric_date);
    }
  }

  // Which workspaces can publish from this list: the ones with a CMS
  // connected. The row menu offers "Publish now" for those; the rest are
  // sent to the editor, where the copy-and-record path lives.
  const { data: cmsRows } = workspaces.length
    ? await supabase
        .from("workspace_integrations")
        .select("workspace_id, integration:integrations(tag)")
        .in("workspace_id", workspaces.map((w) => w.id))
    : { data: [] as Array<{ workspace_id: string; integration: unknown }> };
  const cmsWorkspaces = new Set(
    (cmsRows ?? [])
      .filter((r) => (r.integration as { tag?: string } | null)?.tag === "CMS")
      .map((r) => r.workspace_id as string),
  );

  // Whose last publish failed. The row menu offers "Retry publish" for those
  // instead of a "Publish now" that would silently start over.
  const lastPublishes = await getLastPublishes(
    supabase,
    workspaces.map((w) => w.id),
    allArticles.map((a) => a.id),
  );

  if (workspaces.length === 0) {
    return (
      <div className="p-8 text-ink-3">
        No workspaces yet.{" "}
        <Link href="/workspaces" className="text-accent-ink underline decoration-line underline-offset-[3px]">
          Add one
        </Link>{" "}
        and the first analysis starts on its own; articles are written for a workspace, so this page fills once there is one.
      </div>
    );
  }

  const wsMap = new Map<string, Workspace>(workspaces.map((w) => [w.id, w]));
  const site = wsMap.get(scopeId ?? "");
  const rows = allArticles.map((a) => {
    // Index coverage only means something for a published URL.
    const inspection = a.published_url ? inspectionFrom(a.indexing_status) : null;
    const lastServed = servedArticles.get(a.id) ?? null;
    const bucket = a.published_url ? coverageBucket(inspection, lastServed !== null, lastServed) : null;
    const overtaken = bucket === "indexed" && inspection !== null && (inspection.verdict === "FAIL" || inspection.verdict === "NEUTRAL");
    return toHistoryRow(a, {
      canPublish: cmsWorkspaces.has(a.workspace_id),
      canRetry: canRetryPublish(lastPublishes.get(a.id), a.status),
      clicks: clicksByArticle.has(a.id) ? clicksByArticle.get(a.id)! : null,
      index: bucket
        ? {
            bucket,
            title: overtaken
              ? `Served in Google search on ${lastServed}, after the URL inspection of ${inspection!.checkedAt.slice(0, 10)} (${inspection!.coverageState ?? inspection!.verdict})`
              : inspection?.coverageState
              ? `${inspection.coverageState} (URL inspection)`
              : bucket === "indexed"
                ? "Served in Google search in the last 30 days"
                : "Not inspected and not seen in search. Check indexing from the editor.",
          }
        : null,
    });
  });

  const liveCount = allArticles.filter((a) => a.status === "live").length;
  // Counted over the whole list, never over a filtered view: filtered onto
  // Live, this read as zero and hid the one thing waiting on a person
  // (2026-09-02).
  const inReview = allArticles.filter((a) => a.status === "review");
  const reviewCount = inReview.length;
  // One draft waiting is the first-week case: the banner opens it rather than
  // filtering a list down to the single row that was already showing.
  const reviewHref = reviewCount === 1 ? `/content/${inReview[0].id}` : "/articles?status=review";
  const scored = allArticles.filter((a) => a.seo_score > 0);
  const avgScore = scored.length > 0
    ? Math.round(scored.reduce((s, a) => s + a.seo_score, 0) / scored.length)
    : 0;

  const autoOn = Boolean(site?.auto_generate) && site?.status !== "paused";

  // Whether "New article" can succeed at all. The button used to be rendered
  // always enabled with no quota passed in, so the refusal arrived after the
  // dialog had opened, suggestKeywords had run, a keyword had been picked and
  // Generate had been pressed. The calendar's "Write now" gets this right
  // (app/(dashboard)/content/page.tsx); this is the same gate, computed from
  // the same per-request quota. Only an exhausted free allowance is a refusal:
  // a paid plan at its limit writes as overage, like any generation.
  const accountId = workspaces[0]?.account_id;
  const quota = accountId ? await getRequestQuota(accountId, auth.user?.email ?? null) : null;
  // The card ask, on the page where the drafts are read. The wizard makes the
  // same offer at the end of the run; this is for the person who closed that
  // tab, or who arrived from the welcome email. Only while eligible, and only
  // once there is a draft to have read.
  const offerTrial = !freePreviewEnabled() && Boolean(quota?.reason === "no-plan" && quota.trialEligible && allArticles.length > 0);
  const writeBlocked =
    quota && quota.reason === "no-plan" && quota.limit !== null && (quota.remaining ?? 0) <= 0
      ? quotaExceededMessage(quota)
      : null;

  return (
    <>
      <PageHead
        title="Articles"
        subtitle={
          <>
            <span>{plural(allArticles.length, "article")}</span>
            {site?.domain ? (
              <>
                <DotSep />
                <span className="font-mono text-[11.5px]">{site.domain}</span>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <HowItWorks explainer={reviewExplainer} />
            <ArticleActions
              workspaces={workspaces}
              articles={allArticles}
              scopedId={scopeId}
              writeBlocked={writeBlocked}
            />
          </>
        }
      />

      {offerTrial && (
        <div className="px-6 pt-5">
          <TrialOffer returnTo="/articles?status=review" compact surface="articles" {...trialOfferFacts(new Date(), stripeTaxEnabled, undefined, soloOnSale())} />
        </div>
      )}

      <StatStrip
        stats={[
          // Review leads the strip: it is the only number that is a request
          // for someone to do something (2026-09-02).
          { label: "Needs review", value: reviewCount, delta: reviewCount > 0 ? "waiting on you" : "nothing pending", deltaType: reviewCount > 0 ? "neg" : undefined },
          { label: "Live", value: liveCount, delta: `${liveCount} published`, deltaType: "pos" },
          { label: "Avg SEO score", value: avgScore || "—", delta: avgScore > 0 ? "from audits" : "no data" },
          { label: "Total", value: allArticles.length },
        ]}
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll">
        {/* The review queue used to be its own nav item, which meant the
            work waiting on a person lived one click away from the page they
            were already on. It is a banner here instead (2026-09-02). */}
        {reviewCount > 0 && initialStatus !== "review" && (
          <Link
            href={reviewHref}
            className="mb-4 flex items-center justify-between rounded-[9px] border border-line bg-panel px-4 py-3 text-[13px] hover:border-ink-4"
          >
            <span>
              <strong className="font-medium">{plural(reviewCount, "article")}</strong>{" "}
              <span className="text-ink-3">drafted and waiting for your yes before publishing.</span>
            </span>
            <span className="text-accent-ink underline decoration-line underline-offset-[3px]">{reviewCount === 1 ? "Read it" : "Review them"}</span>
          </Link>
        )}

        {/* Keyed on the preselected chip so following the banner link
            re-mounts with Review selected instead of keeping stale state. */}
        <ArticleHistory
          key={initialStatus}
          rows={rows}
          initialStatus={initialStatus}
          emptyState={
            // The four cron times and "every draft lands in review" are both
            // in the How it works dialog in this page's header. An empty
            // table needs the state it is in and the one control that
            // changes it, not the schedule.
            <span className="inline-block max-w-[56ch] leading-[1.6]">
              No articles yet.{" "}
              {autoOn
                ? "The scheduler writes the next draft from this workspace's keyword queue, or write one now with New article."
                : "Auto-generation is off for this workspace, so nothing is written on a schedule — write one with New article, or switch the schedule on in Article settings."}
            </span>
          }
        />
      </div>
    </>
  );
}
