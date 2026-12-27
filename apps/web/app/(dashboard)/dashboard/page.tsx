import type { Metadata } from "next";
import type { ReactNode } from "react";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getWorkspaces } from "@/lib/queries/workspaces";
import { getRecentArticles, getArticles } from "@/lib/queries/articles";
import { getKeywords, getKeywordSourceYields } from "@/lib/queries/keywords";
import { coverageOf, knownPagesFor, loadGscRows, syncHealthFor, type SyncHealth } from "@/lib/gsc/queries";
import {
  cannibalization,
  indexCoverage,
  queryOpportunities,
  rowsCoverage,
  searchPerformance,
  servedUrls,
  topPages,
  windowAnchor,
  windows,
  WINDOW_DAYS,
} from "@/lib/gsc/analysis";
import {
  BestArticlesBlock,
  CannibalizationBlock,
  DataFreshness,
  IndexCoverageBlock,
  OpportunitiesList,
  SearchPerformanceBlock,
  describeChange,
} from "@/components/dashboard/gsc-blocks";
import { getTrafficValue } from "@/lib/queries/value";
import { describeOrganicValue, formatOrganicValue } from "@/lib/analytics/value";
import { getBingSummary } from "@/lib/queries/bing";
import { PageHead, DotSep, StatusPill, Avatar, Button, Chip, Card, StatStrip, ConnectPrompt, DataTable } from "@/components/ui";
import { NextUp } from "@/components/dashboard/next-up";
import { ShareResults } from "@/components/dashboard/share-results";
import { getShareCardFacts } from "@/lib/queries/share";
import { buildShareCard } from "@/lib/share/card";
import { WorkspaceGrid } from "@/components/dashboard/workspace-grid";
import { RecommendedActionsStrip } from "@/components/dashboard/recommended-actions-strip";
import { recommendedActions } from "@/lib/dashboard/recommended-actions";
import { dashboardLayout, type DashboardSection } from "@/lib/dashboard/layout";
import { HowItWorks } from "@/components/dashboard/how-it-works";
import { keywordsExplainer } from "@/lib/explainers";
import { unattributedCount, unknownSourceCount, yieldsForInputs, type KeywordSourceYields } from "@/lib/keywords/yields";
import type { BusinessProfile } from "@/lib/onboarding/business-profile";
import type { Workspace } from "@/lib/types";
import { plural } from "@/lib/utils";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { getRequestQuota } from "@/lib/queries/quota";
import { sessionTrialGate } from "@/lib/billing/body-lock";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { readyTopics } from "@/lib/onboarding/ready-topics";
import { FIRST_SITE_PATH } from "@/lib/workspaces/first-site";

export const metadata: Metadata = { title: "Dashboard" };

/**
 * The Search Console chart and the blocks under it live in
 * components/dashboard/gsc-blocks.tsx. Every number there is read from rows
 * the nightly sync stored and shown as measured; the locked and not-yet-synced
 * states are worded once, in GscGate, and the chart renders nothing rather
 * than a flat line when there is nothing measured to draw.
 */
export default async function DashboardPage() {
  // Every section is about one site unless the switcher says otherwise.
  const scopeId = await getScopedWorkspaceId();
  // An account with no site has nothing to show here: every section below is
  // about one. Where signing in lands, so this is where it gets asked for
  // one (app/(setup)/onboarding/site, which sends anyone who cannot add a
  // site to the Sites page instead).
  if (!scopeId) redirect(FIRST_SITE_PATH);
  // Whether any workspace has Google connected at all: it changes the empty
  // state from an instruction into an explanation. Independent of the five
  // reads beside it, so it runs with them instead of after them.
  const gscSupabase = await createClient();
  // Scoped like everything else on this page: connections live per workspace,
  // so an unscoped count said "GSC connected" on the strength of a different
  // client's account.
  let gscQuery = gscSupabase
    .from("workspace_integrations")
    .select("id", { count: "exact", head: true })
    .eq("integration_id", "gsc");
  if (scopeId) gscQuery = gscQuery.eq("workspace_id", scopeId);

  // A CMS on this workspace: the difference between "approved" meaning
  // "published" and meaning "a draft with a green label".
  let cmsQuery = gscSupabase
    .from("workspace_integrations")
    .select("id, integration:integrations(tag)");
  if (scopeId) cmsQuery = cmsQuery.eq("workspace_id", scopeId);

  // The calendar's open entries, each with whether its article is written.
  // Counted here, from the entries themselves, rather than from keyword
  // statuses: "8 in the content plan" sat beside "Nothing is scheduled"
  // because one read keyword statuses and the other only unwritten entries.
  const planQuery = gscSupabase
    .from("calendar_entries")
    .select("keyword_id, article_id, status")
    .eq("workspace_id", scopeId)
    .in("status", ["queue", "scheduled", "run"]);

  const now = new Date();
  const [workspaces, allArticles, recent, gscRows, keywords, { count: gscCount }, bing, cmsRes, planRes, yields, profileRes, health, knownPages, shareFacts, value, { data: auth }] =
    await Promise.all([
      getWorkspaces(),
      getArticles(scopeId ?? undefined),
      getRecentArticles(6, scopeId ?? undefined),
      // One read of the two Search Console windows feeds the chart, the
      // stat, best articles, cannibalisation and coverage below.
      loadGscRows(scopeId ?? undefined, now),
      getKeywords(scopeId ?? undefined),
      gscQuery,
      // Bing, kept beside the chart rather than in it: two engines summed into
      // one line would be a number that describes neither.
      getBingSummary(scopeId ?? undefined),
      cmsQuery,
      planQuery,
      scopeId ? getKeywordSourceYields(scopeId) : Promise.resolve<KeywordSourceYields | null>(null),
      scopeId
        ? gscSupabase.from("workspaces").select("business_profile").eq("id", scopeId).maybeSingle()
        : Promise.resolve({ data: null }),
      // Per-site by nature: a sync time and a page inventory across several
      // sites would be two numbers describing none of them.
      scopeId ? syncHealthFor(scopeId) : Promise.resolve<SyncHealth | null>(null),
      scopeId ? knownPagesFor(scopeId) : Promise.resolve(null),
      // The share card: measured facts for this site, or nothing to share.
      scopeId ? getShareCardFacts(scopeId) : Promise.resolve(null),
      // The same clicks as the chart, priced. The one figure on this page
      // that is an estimate, and its label and tooltip say so.
      getTrafficValue(scopeId ?? undefined),
      gscSupabase.auth.getUser(),
    ]);
  // The days Search Console history covers: one site's recorded sync range,
  // or, across sites, what the rows show (a site connected last week must not
  // read as growth). The windows end on the newest synced day, and a change
  // is stated only when both windows are whole.
  const gscCoverage = health ? coverageOf(health) : rowsCoverage(gscRows);
  const gscToday = windowAnchor(now, gscCoverage.through);
  const gscWindowEnd = windows(gscToday, WINDOW_DAYS).current.end;
  const traffic = searchPerformance(gscRows, gscToday, WINDOW_DAYS, gscCoverage);
  const bestPages = scopeId ? topPages(gscRows, gscToday, WINDOW_DAYS, 8, gscCoverage) : [];
  const cannibals = scopeId ? cannibalization(gscRows, gscToday) : [];
  const opportunities = scopeId ? queryOpportunities(gscRows, gscToday, WINDOW_DAYS, 6) : [];
  const coverage = knownPages ? indexCoverage(knownPages, servedUrls(gscRows, gscToday)) : null;
  const gscConnected = (gscCount ?? 0) > 0;
  // The row exists but Google refused its token (migration 070): every
  // Search Console block says "reconnect" instead of "not returned rows yet".
  const gscNeedsReconnect = Boolean(health?.needsReconnect);
  // Same test the Articles page applies: any connected integration tagged CMS.
  const cmsConnected = (cmsRes.data ?? []).some(
    (r) => ((r as { integration?: { tag?: string } | null }).integration?.tag ?? null) === "CMS",
  );
  const profile = (profileRes.data?.business_profile as BusinessProfile | null) ?? null;

  // The header pill used to be a hardcoded "All systems healthy" while the
  // Health card below it computed the same thing from real rows, so a run of
  // failed publishes left a green pill sitting directly above the red count.
  // One derivation, stated once.
  const failedPublishes = allArticles.filter((a) => a.status === "error").length;

  const keywordCount = keywords.length;
  // Keywords that have entered the content workflow. Deliberately NOT labelled
  // "with rank data": that would be a different query against keyword_rankings,
  // and a delta that does not measure what it says is how this codebase keeps
  // ending up with numbers nobody can trace.
  const openEntries = (planRes.data ?? []) as Array<{ keyword_id: string | null; article_id: string | null; status: string }>;
  const plannedCount = new Set(openEntries.map((e) => e.keyword_id).filter(Boolean)).size;
  // Entries still to be written: what the plan has left.
  const unwrittenEntries = openEntries.filter((e) => !e.article_id).length;

  // Build per-workspace article counts
  const wsCounts = new Map<string, { total: number; live: number }>();
  for (const a of allArticles) {
    const c = wsCounts.get(a.workspace_id) ?? { total: 0, live: 0 };
    c.total++;
    if (a.status === "live") c.live++;
    wsCounts.set(a.workspace_id, c);
  }

  const totalArticles = allArticles.length;
  const totalLive = allArticles.filter((a) => a.status === "live").length;
  const pendingReviews = allArticles.filter((a) => a.status === "review").length;
  const approvedOrLive = allArticles.filter((a) => a.status === "scheduled" || a.status === "live").length;

  // Plain object for client component (Maps aren't serializable)
  const wsCountsObj = Object.fromEntries(wsCounts);

  // Map workspace lookup
  const wsMap = new Map<string, Workspace>(workspaces.map((w) => [w.id, w]));

  // Read off the list already loaded - `getWorkspaces` selects every column -
  // the same way the layout reads its wizard gate. Both dates null means the
  // wizard was never finished and never skipped; the layout only redirects
  // while there is also no business_profile, so from step 2 onwards this card
  // is the only route back.
  const scopedWorkspace = scopeId
    ? (workspaces.find((w) => w.id === scopeId) as
        | (Workspace & { onboarded_at?: string | null; onboarding_skipped_at?: string | null; trial_resume_key?: string | null; trial_resumed_at?: string | null })
        | undefined)
    : undefined;
  // Oldest first: for a site that never finished setup, that is the draft
  // the generate cron wrote while nobody was looking.
  const oldestReview =
    allArticles
      .filter((a) => a.status === "review")
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0] ?? null;
  // The free preview's next step is the topics that wait for the trial, by
  // name. The same gate the layout asks, so the two agree on who is in it.
  const inPreview =
    freePreviewEnabled() && scopedWorkspace !== undefined && (await sessionTrialGate(scopedWorkspace.account_id, auth.user?.email ?? null)) === "gated";
  const actions = recommendedActions({
    ready: inPreview ? await readyTopics(scopeId) : null,
    cmsConnected,
    gscConnected,
    pendingReviews,
    scheduledCount: unwrittenEntries,
    keywordCount,
    draftsWritten: pendingReviews + allArticles.filter((a) => a.status === "scheduled").length,
    setupUnfinished: Boolean(
      scopedWorkspace && !scopedWorkspace.onboarded_at && !scopedWorkspace.onboarding_skipped_at,
    ),
    reviewDraftId: oldestReview?.id ?? null,
    trialPlanning: Boolean(scopedWorkspace?.trial_resume_key && !scopedWorkspace.trial_resumed_at),
  });
  // The waiting draft is the page's one primary action, said once at the top
  // (NextUp); the strip keeps the rest. Unfinished setup keeps its own card,
  // which already links the draft.
  const setupCard = actions.some((a) => a.id === "finish-setup");
  const nextUp = oldestReview && !setupCard ? oldestReview : null;
  const otherActions = nextUp ? actions.filter((a) => a.id !== "review-drafts") : actions;
  // A trial's first days, before anything is approved: Next up asks for the
  // first article with one button. The analysis cards are folded for every
  // account now (lib/dashboard/layout.ts), so this only changes Next up.
  const quota = scopedWorkspace ? await getRequestQuota(scopedWorkspace.account_id, auth.user?.email ?? null) : null;
  const firstDays = Boolean(quota?.trial) && approvedOrLive === 0 && nextUp !== null;
  const competitorYields = yields ? yieldsForInputs(profile?.competitors ?? [], "competitor", yields) : [];
  const audienceYields = yields ? yieldsForInputs(profile?.audiences ?? [], "audience", yields) : [];
  // Audience research only records provenance since the drawer started
  // writing it, so a site whose audiences all read 0 is more likely one
  // where nobody has run an audience research than one whose audiences all
  // failed. Until a single keyword has come from an audience, say so rather
  // than present the zeros as findings.
  const audienceUnsplit = yields ? unattributedCount(yields, "audience") : 0;
  const audienceMeasured = audienceYields.some((a) => a.keywords > 0) || audienceUnsplit > 0;
  // Same rule for competitors. A profile that names four rivals on a site
  // where competitor research has never run printed "0 keywords" beside each
  // of them - four measurements nobody took, rendered as four findings.
  const competitorUnsplit = yields ? unattributedCount(yields, "competitor") : 0;
  const competitorMeasured = competitorYields.some((c) => c.keywords > 0) || competitorUnsplit > 0;
  const unknownSources = yields ? unknownSourceCount(yields) : 0;

  // What is open and what waits in the fold: lib/dashboard/layout.ts.
  const layout = dashboardLayout({
    gscConnected,
    scoped: Boolean(scopeId),
    hasCoverage: Boolean(coverage),
    hasYields: Boolean(yields),
  });
  const show = (section: DashboardSection) => layout.open.includes(section) || layout.folded.includes(section);

  return (
    <>
      <PageHead
        title="Dashboard"
        subtitle={
          <>
            {/* A failed publish is the one thing on this page someone has to
                act on, so it keeps its pill. It only renders when there is
                one: "No failed publishes" is not news. */}
            {failedPublishes > 0 && (
              <StatusPill
                status="error"
                label={`${plural(failedPublishes, "publish", "publishes")} failed`}
              />
            )}
            <span>{scopeId ? (workspaces.find((w) => w.id === scopeId)?.domain ?? "one workspace") : plural(workspaces.length, "workspace")}</span>
            <DotSep />
            <span>{plural(totalArticles, "article")} total</span>
          </>
        }
        actions={
          <>
            {shareFacts && scopeId && (
              <ShareResults
                card={buildShareCard(shareFacts)}
                ogPath={`/api/og/workspace/${scopeId}`}
                workspaceId={scopeId}
                shareToken={wsMap.get(scopeId)?.share_token ?? null}
              />
            )}
          </>
        }
      />

      {/* Three tiles without Search Console, five with it. The clicks and
          their price used to sit here as dashes with "Connect analytics" and
          "needs Search Console" under them, two more copies of the Connect
          card in the strip below; "Pending reviews" was a third copy of the
          draft NextUp now leads with (UX clarity audit 2026-10-18). */}
      <StatStrip
        stats={[
          { label: "Articles published", value: `${totalLive}`, unit: ` / ${totalArticles}` },
          ...(gscConnected ? [{
            label: "Organic traffic",
            // A dash, not 0, when only the window before has numbers: the
            // sync stopped, and nothing was measured for this one.
            value: traffic.currentMeasured ? traffic.clicks.current.toLocaleString() : "—",
            unit: " clicks",
            hint: `Clicks Google reported for the ${traffic.days} days ending ${gscWindowEnd}. Search Console publishes two to three days late, so the window ends on its newest day. Nothing here is estimated.`,
            // A synced zero keeps its "0", because nobody clicking IS the
            // measurement; the delta says what Google did report, so the row
            // does not read as a broken integration.
            delta: traffic.hasData
              ? !traffic.hasClicks
                ? traffic.impressions.current
                  ? `${traffic.impressions.current.toLocaleString()} impressions, no clicks yet`
                  : "no impressions reported yet"
                : describeChange(traffic.clicks, traffic.days, "clicks", traffic.currentComplete)
              : gscNeedsReconnect
                ? "Google disconnected · reconnect in Settings"
                : "connected · Google has not returned rows yet",
            deltaType: traffic.clicks.changePct != null && traffic.clicks.changePct > 0 ? ("pos" as const) : undefined,
          },
          {
            label: "Est. traffic value",
            // Dollars written the way the scoped site's locale writes them;
            // the all-sites view has no single locale and uses English.
            value: formatOrganicValue(value.value, scopeId ? wsMap.get(scopeId)?.language : "en"),
            hint: describeOrganicValue(value, value.days),
            // What the number leaves out, in the same breath. An estimate
            // that covers a fifth of the clicks must not be read as the whole.
            delta:
              value.value === null
                ? value.clicks > 0
                  ? "no cost-per-click on file yet"
                  : "no priced clicks yet"
                : value.coverage === null
                  ? "priced, no clicks yet"
                  : `covers ${Math.round(value.coverage * 100)}% of ${value.clicks.toLocaleString()} clicks`,
          }] : []),
          {
            label: "Keywords tracked",
            value: keywordCount ? keywordCount.toLocaleString() : "—",
            delta: keywordCount ? (
              `${plannedCount} in the content plan`
            ) : (
              <ConnectPrompt dense icon="keywords" title="" body="" href="/keywords" cta="Run keyword research" />
            ),
          },
        ]}
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll">
        {nextUp && <NextUp draft={nextUp} waiting={pendingReviews} autoApprove={Boolean(scopedWorkspace?.auto_approve)} first={firstDays} />}
        {show("recommended-actions") && <RecommendedActionsStrip actions={otherActions} />}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          {/* Recent articles: the third question of the daily loop, so it
              sits above the fold. DataTable, not a hand-written <table>: this one repeated the
              shared component's header and cell classes by hand, so a change
              to column padding or the header rule reached every table in the
              app except this one. */}
          {show("recent-articles") && (
          <Card title="Recent articles" meta={<Link href="/articles"><Button size="sm">View all</Button></Link>} className="md:col-span-12" flush>
            {recent.length === 0 ? (
              <div className="px-3.5 py-8 text-center text-ink-3 text-[13px]">No articles yet</div>
            ) : (
              <DataTable
                data={recent}
                columns={[
                  {
                    key: "article",
                    header: "Article",
                    // A share of the width as well as max-w-0: max-w-0 alone
                    // let the Workspace column take the row and cut every
                    // title to its first letter.
                    className: "w-[45%] max-w-0",
                    render: (a) => (
                      <>
                        <Link href={`/content/${a.id}`} className="block truncate font-medium hover:text-accent-ink">{a.title}</Link>
                        <div className="font-mono text-[11px] text-ink-3 mt-0.5">{a.keyword}</div>
                      </>
                    ),
                  },
                  {
                    key: "workspace",
                    header: "Workspace",
                    render: (a) => {
                      const w = wsMap.get(a.workspace_id);
                      return w ? (
                        <span className="inline-flex items-center gap-2">
                          <Avatar initials={w.initials} color={w.color} size="sm" />
                          {w.name}
                        </span>
                      ) : null;
                    },
                  },
                  { key: "status", header: "Status", render: (a) => <StatusPill status={a.status} /> },
                  { key: "score", header: "Score", numeric: true, render: (a) => a.seo_score || "—" },
                  {
                    key: "updated",
                    header: "Updated",
                    numeric: true,
                    render: (a) =>
                      a.updated_at
                        ? new Date(a.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
                        : "—",
                  },
                ]}
              />
            )}
          </Card>
          )}

          {/* Traffic chart, full width: the review queue that sat beside it
              is NextUp now. Without Search Console there is nothing to draw,
              and the strip above carries the one Connect card. */}
          {show("search-performance") && (
          <Card title={`Search performance · last ${traffic.days} days`} meta={<Chip label={scopeId ? (workspaces.find((w) => w.id === scopeId)?.name ?? "This workspace") : "All workspaces"} soft />} className="md:col-span-12">
            {/* `restated`: with Search Console missing, the Recommended
                actions strip directly above already gives the reason and the
                Connect button, and it is the row designed to carry exactly
                that. This card repeated it as a 220px prompt, Best articles
                repeated it again, and Cannibalization a fourth time, so a
                disconnected account met the same sentence four times before
                it met anything about its own site. Each block still says why
                it is empty; only one of them says it at length. */}
            <SearchPerformanceBlock perf={traffic} connected={gscConnected} needsReconnect={gscNeedsReconnect} restated />
            {/* A legend for a chart nothing drew, and a sync clock for rows
                that were never fetched, are two more lines of chrome under a
                block whose whole content is "not connected". */}
            {gscConnected && (
            <>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-3 mt-2.5 font-mono">
              <span className="flex items-center gap-1.5">
                <i className="inline-block w-2.5 h-2.5 rounded-sm bg-accent" />Current {traffic.days}d
              </span>
              {/* The dashed line and its legend only when that window was synced (#75):
                  a flat zero for a month never measured reads as "no traffic last month". */}
              {traffic.previousMeasured ? (
                <span className="flex items-center gap-1.5">
                  <i className="inline-block w-2.5 h-0.5 rounded-sm bg-ink-4 mt-[1px]" />Previous {traffic.days}d
                </span>
              ) : traffic.hasData ? (
                <span className="text-ink-4">Previous period not fully synced yet</span>
              ) : null}
              {traffic.hasData && traffic.previousMeasured && (
                <span className="text-ink-3">
                  impressions {describeChange(traffic.impressions, traffic.days, "impressions", traffic.currentComplete)}
                </span>
              )}
              {bing.connected && (
                <span className="ml-auto text-ink-3">
                  {bing.hasData
                    ? `Bing · ${bing.clicks.toLocaleString()} clicks · ${bing.impressions.toLocaleString()} impressions, ${bing.days}d`
                    : "Bing connected · nothing reported yet"}
                </span>
              )}
            </div>
            {/* When the rows were written and when the next batch lands.
                "Never" is what a fresh connection honestly says. */}
            <div className="mt-2">
              <DataFreshness health={health} now={now} />
            </div>
            </>
            )}
            {traffic.hasData && <OpportunitiesList opportunities={opportunities} />}
          </Card>
          )}

          {/* The roster belongs to the all-workspaces view. Scoped to one
              site, a grid of every other site is noise on the page that is
              supposed to be about this one (2026-09-02). */}
          {show("workspaces") && (
            <Card title="Workspaces" className="md:col-span-12" flush>
              <WorkspaceGrid workspaces={workspaces} counts={wsCountsObj} />
            </Card>
          )}

        </div>
        {layout.folded.length > 0 && (
        <MoreTools label={layout.foldLabel}>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          {/* The Search Console blocks. Per site only: each is about one
              property, and the page has no honest way to add two of them. */}
          {show("best-articles") && coverage && (
            <>
              <Card title={`Best articles · last ${traffic.days} days`} meta="clicks per page, Google's count" className="md:col-span-7" flush>
                {/* `restated`: the Search performance card above already
                    carries the full reason this is empty. Repeating the same
                    paragraph and button in every card that gates on the same
                    connection is three copies of one sentence. */}
                <BestArticlesBlock pages={bestPages} connected={gscConnected} hasData={traffic.hasData} days={traffic.days} restated />
              </Card>
              <Card title="Index coverage" meta="from what we hold" className="md:col-span-5" flush>
                <IndexCoverageBlock coverage={coverage} connected={gscConnected} hasData={traffic.hasData} needsReconnect={gscNeedsReconnect} />
              </Card>
              <Card
                title="Cannibalization"
                meta={cannibals.length > 0 ? `${plural(cannibals.length, "query", "queries")} with competing pages` : "queries with two or more of your pages ranking"}
                className="md:col-span-12"
                flush
              >
                <CannibalizationBlock items={cannibals} connected={gscConnected} hasData={traffic.hasData} days={traffic.days} needsReconnect={gscNeedsReconnect} restated />
              </Card>
            </>
          )}

          {/* Where the keywords came from and what each source produced.
              Counts only: a zero beside a competitor is a real finding (that
              rival shares no keywords with this site), and there is no metric
              here that could be mistaken for one. */}
          {show("keyword-sources") && yields && (
            <Card
              title="Keyword sources"
              meta={
                <span className="inline-flex items-center gap-2">
                  {/* The longer story of where keywords come from lives in
                      the Keywords explainer; each empty state here is one line. */}
                  <HowItWorks explainer={keywordsExplainer} label="Where these come from" />
                  <Link href="/keywords"><Button size="sm">Keywords</Button></Link>
                </span>
              } className="md:col-span-12" flush>
              <StatStrip
                compact
                stats={[
                  { label: "Total", value: yields.total.toLocaleString() },
                  { label: "Scheduled", value: yields.scheduled.toLocaleString(), delta: "planned, not yet written" },
                  { label: "Written", value: yields.written.toLocaleString(), delta: "with at least one article" },
                  { label: "Stored", value: yields.stored.toLocaleString(), delta: "tracked, not on the plan" },
                ]}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 px-6 py-4 text-[13px]">
                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-3 mb-2">Competitor effectiveness</div>
                  {competitorYields.length === 0 ? (
                    <div className="text-ink-3">No competitors named yet.</div>
                  ) : !competitorMeasured ? (
                    <div className="text-ink-3">Not measured yet: no keyword has come from a competitor.</div>
                  ) : (
                    <ul className="space-y-1">
                      {competitorYields.map((c) => (
                        <li key={c.input} className="flex items-baseline justify-between gap-3">
                          <span className="font-mono text-[12px] text-ink-2 truncate">{c.input}</span>
                          <span className={`shrink-0 font-mono text-[12px] ${c.keywords === 0 ? "text-ink-3" : "text-ink"}`}>
                            {plural(c.keywords, "keyword")}{c.articles > 0 ? ` · ${plural(c.articles, "article")}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-3 mb-2">Audience effectiveness</div>
                  {audienceYields.length === 0 ? (
                    <div className="text-ink-3">No audiences named yet.</div>
                  ) : !audienceMeasured ? (
                    <div className="text-ink-3">Not measured yet: no keyword has come from an audience.</div>
                  ) : (
                    <ul className="space-y-1">
                      {audienceYields.map((a) => (
                        <li key={a.input} className="flex items-baseline justify-between gap-3">
                          <span className="text-ink-2 truncate">{a.input}</span>
                          <span className={`shrink-0 font-mono text-[12px] ${a.keywords === 0 ? "text-ink-3" : "text-ink"}`}>
                            {plural(a.keywords, "keyword")}{a.articles > 0 ? ` · ${plural(a.articles, "article")}` : ""}
                          </span>
                        </li>
                      ))}
                      {audienceUnsplit > 0 && (
                        <li className="flex items-baseline justify-between gap-3 text-ink-3">
                          <span className="truncate">from runs that named several audiences</span>
                          <span className="shrink-0 font-mono text-[12px]">{plural(audienceUnsplit, "keyword")}</span>
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              </div>
              {unknownSources > 0 && (
                <div className="px-6 pb-4 text-[12px] text-ink-3">
                  {plural(unknownSources, "keyword has", "keywords have")} no recorded source (added before sources were tracked).
                </div>
              )}
            </Card>
          )}

          </div>
        </MoreTools>
        )}
      </div>
    </>
  );
}

/**
 * The analysis cards, shut by default for every account and named by what
 * is inside them. `<details>`, so it opens without script and stays the
 * person's to open; the daily loop above it never needs it.
 */
function MoreTools({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group mt-4" data-testid="dashboard-fold">
      <summary className="mb-4 inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md text-[12.5px] text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 [&::-webkit-details-marker]:hidden">
        <span className="transition-transform group-open:rotate-90">›</span>
        {label}
      </summary>
      {children}
    </details>
  );
}
