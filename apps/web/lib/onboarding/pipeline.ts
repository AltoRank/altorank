// ---------------------------------------------------------------------------
// Onboarding, run start to finish, reporting as it goes
// ---------------------------------------------------------------------------
//
// The three things a new site needs before its dashboard means anything: a
// voice profile so drafts sound like it, a keyword set so there is something to
// write about, and a first draft so the review queue is not empty. This runs
// them in that order and calls `emit` at each boundary, which is what turns a
// silent 90-second wait into a screen that shows the work.
//
// Where the draft is written depends on the caller. The onboarding worker
// (/api/onboard/run) asks for `firstDraft: "dispatch"`: this picks the keyword
// and the gates it here, then returns it as `pendingDraft` for the worker to
// hand to /api/internal/draft in its own invocation - a draft is 100-280s on
// its own, and the worker's budget is the same 300s, so writing it here would
// put the worker back at the ceiling the SSE route used to hit. The draft
// route stamps the run when it lands. `"inline"` (the default) awaits it here,
// which is what a caller with no way to self-invoke gets - the google-properties
// import, and a self-hosted install with no CRON_SECRET - and what the whole
// run did until 2026-09-07. Before that it ran in an after() callback from a
// server action, which serverless killed once the response was sent; measured
// 2026-09-03: first drafts landed 5-19h after signup, from the nightly cron.
//
// Every phase persists as it completes - trainVoiceProfile writes the profile,
// analyseDomain writes keywords and metrics, generateArticle writes the
// article and its job - so a run cut short leaves real, partial state rather
// than nothing, and the dashboard shows whatever got done.

import type { RankedKeyword } from "@/lib/seo/ranked-keywords";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSiteText } from "./site-text";
import { installedStoreContent } from "@/lib/shopify/store-content";
import { looksLikeShopify } from "@/lib/shopify/bot-wall";
import { ensureBusinessProfile, profileFromAnswer, profileUsable, type BusinessFields } from "@/lib/keyword-research/business-context";
import { languageCodeOf } from "@/lib/keyword-research/locale";
import { replayRow, saveFirstLookReplay } from "./first-look-replay";
import { withSiteReads } from "@/lib/seo/site-urls";
import { checkDomainReachable } from "@/lib/domain/reachable";
import { trainVoiceProfile } from "@/lib/voice/train";
import { composeVoiceSample, readExampleArticles, readExampleUrls } from "@/lib/voice/examples";
import { analyseDomain, isTransientCrawlFailure } from "@/lib/audit/domain-analysis";
import { refusalKind, refusalLine, refusing } from "@/lib/audit/host-circuit";
import type { BusinessProfile } from "@/lib/onboarding/business-profile";
import { generateArticle } from "@/lib/content/generate";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { draftHoldReason, planHold } from "@/lib/billing/trial-hold";
import { getQuota, quotaExceededMessage } from "@/lib/billing/quota";
import { seedKeywordsFromSearchConsole } from "@/lib/gsc/seed";
import { hasDataForSEOCredentials } from "@/lib/seo/client";
import { spendClient } from "@/lib/billing/default-spend";
import { currentSpendScope, isBudgetRefusal, watchRefusals, withSpendScope, withStage } from "@/lib/billing/spend-scope";
import { draftBudgetShort, draftCanBuyLookup, firstLookCeiling, firstLookResearchLeave, leavingRoom, openFirstLookBudget, type RunBudgetState } from "@/lib/billing/run-budget";
import { FIRST_LOOK_QUALIFY_MS, LINK_POOL_MS, PAGES_PHASE_MS } from "./time-limits";
import type { OnboardingArticle, OnboardingEvent, PhaseStatus } from "./events";
import { countScheduled, heldTopics, fulfilPlannedEntry, readPlannedEntries, type PlannedEntry } from "./plan";
import { planFirstLook, type FirstLookPlanResult, type FirstLookSummary } from "./first-look-plan";
import { awaitPick, choiceWait, longChoiceWait, swapFirstTopic, topicChoiceOn, TOPIC_CHOICES } from "./topic-choice";
import { recordPlanFunnel } from "./funnel-event";
import type { FirstLook } from "@/lib/keyword-research/opportunity";
import { timed, withRunClock, type RunClock } from "./timings";
import { isOutOfTime, withDeadline, within } from "./deadline";

/** Pages the onboarding minute reads. The nightly pass reads up to forty. */
const ONBOARDING_CRAWL_PAGES = 20;
import { fetchRelatedKeywordsBatch, type RelatedKeyword, type SerpData } from "@/lib/seo/brief-data";
import { getLocale } from "@/lib/seo/locales";
import { detectLinks } from "@/lib/linking/detect";
import { assessExistingPages } from "./site-assessment";
import { FREE_TIER_PACE } from "@/lib/content/pace";

import type { Recovery } from "./recovery";

export type Emit = (event: OnboardingEvent) => void;

export interface RunOnboardingOptions {
  recovery?: Recovery;
  /** See the header: `inline` awaits the draft here, `dispatch` returns it. */
  firstDraft?: "inline" | "dispatch";
  /** The `onboarding_runs` row, named on the run's funnel event (./funnel-event.ts). */
  runId?: string;
  /**
   * The run's stopwatch (./timings.ts): every stage below reports to it, and
   * the funnel event carries what it measured. The worker owns it and
   * writes it to the row.
   */
  clock?: RunClock;
  /**
   * Aborted when the run's row is closed under it - its owner stopped it to
   * change what it was started on (./stop-to-change.ts). Every provider call
   * the run makes is bounded by it (./deadline.ts), so a stopped run stops
   * buying research within one look at its row rather than at the end of the
   * phase.
   */
  stop?: AbortSignal;
  /**
   * Asked once, before planning: false ends the run there, with nothing
   * planned and no draft. The worker answers from its row, after its own
   * writes have landed (run-worker.ts), which is what makes a stop decided
   * on "still finding searches" impossible to slip past.
   */
  stillWanted?: () => Promise<boolean>;
}

/** The first draft, chosen and gated but not yet written, for the caller to dispatch. */
export interface PendingDraft {
  term: string;
  keywordId: string | null;
  selection: { reasons: string[]; score: number; difficulty: number | null; volume: number | null };
  /** This draft's share of the run's one related-keyword lookup, when it ran. */
  relatedKeywords?: RelatedKeyword[];
  /** The results page this run bought for the term when it judged it, for the draft's research. */
  serp?: SerpData;
}

export interface RunOnboardingResult {
  /** Set only under `firstDraft: "dispatch"`, and only when there is a draft to write. */
  pendingDraft: PendingDraft | null;
  /**
   * Settles when the fan-out's requests have all answered. A serverless
   * caller hands it to `after()` so the instance outlives its own response
   * long enough for the requests to leave; nothing waits on it otherwise.
   */
  fanOutSettled: Promise<void>;
  /**
   * Work the run started and does not wait for - the speed test, whose
   * result lands on the audit when it answers. A serverless caller keeps the
   * instance alive for it with `after()`; no email or status waits on it.
   */
  tailSettled?: Promise<void>;
}

interface Workspace {
  id: string;
  domain: string | null;
  account_id: string;
  language: string | null;
  location_code?: number | null;
  auto_generate_weekly_limit?: number | null;
  /** Optional: the caller may not have selected it. Absent means seed from headings alone. */
  business_profile?: unknown;
}

/**
 * Run the pipeline for a workspace, emitting an event at every boundary.
 *
 * Never throws for an expected outcome - a site with no readable text, a
 * missing API key, an exhausted quota - because those are `skipped` events the
 * screen should show, not errors that abort the run. A genuinely unexpected
 * failure in one phase is caught, emitted as that phase failing, and the run
 * continues to the next: a keyword search that breaks should not cost the
 * account its voice profile.
 */
export async function runOnboarding(
  supabase: SupabaseClient,
  workspace: Workspace,
  emit: Emit,
  options: RunOnboardingOptions = {},
): Promise<RunOnboardingResult> {
  // Every provider call this run makes belongs to this workspace and this
  // run, and the run has a dollar (lib/billing/run-budget.ts). Both travel in
  // a spend scope (lib/billing/spend-scope.ts), not in a process-global
  // reporter: that one was armed over by whatever else the process ran, and
  // concurrent runs billed each other's calls (2026-09-28). Every paid call
  // inside claims its estimate from the budget first; a refused claim buys
  // nothing, and the phase that asked carries on with what it has. Spend and
  // the budget are written with the service role: provider_spend refuses a
  // signed-in client's inserts, and run_budgets is server only.
  // A run whose budget row cannot be written is bounded in this process
  // instead (openFirstLookBudget), never left unbounded.
  const runId = options.runId ?? null;
  const db = spendClient() ?? supabase;
  const preview = freePreviewEnabled() && (await planHold(supabase, workspace.id)) !== "open";
  if (preview && !runId) throw new Error("Free setup requires a recorded run.");
  const opened = runId ? await openFirstLookBudget(db, { runId, workspaceId: workspace.id }, preview) : null;
  const clock = options.clock;
  // One read of the site's robots.txt, sitemap and feed for the whole run
  // (lib/seo/site-urls.ts): the voice read, the readiness check, the page
  // crawl and the link pool used to fetch each of them for themselves, four
  // or five times, against hosts that ban after ten requests in forty seconds.
  const phases = () => runPhases(supabase, workspace, emit, options.firstDraft ?? "inline", runId, opened?.read ?? null, clock ?? null, options.stillWanted ?? null, options.recovery);
  const stop = options.stop;
  const run = () => withSiteReads(() => withSpendScope({ workspaceId: workspace.id, runId, job: "onboarding", budget: opened?.budget ?? null }, () =>
    stop ? withDeadline(stop, phases) : phases(),
  ));
  return clock ? withRunClock(clock, run) : run();
}

async function runPhases(
  supabase: SupabaseClient,
  workspace: Workspace,
  emit: Emit,
  firstDraft: "inline" | "dispatch",
  runId: string | null = null,
  /** The run's budget as it stands, for the funnel event; null when it has none. */
  readSpend: (() => Promise<RunBudgetState | null>) | null = null,
  clock: RunClock | null = null,
  stillWanted: (() => Promise<boolean>) | null = null,
  recovery?: Recovery,
): Promise<RunOnboardingResult> {
  const began = Date.now();
  const domain = workspace.domain;
  const previous = recovery?.source;
  const useResearch = recovery && recovery.stage !== "keywords";
  const saved = (phase: "scanning" | "pages") => previous?.phases.find(s => s.phase === phase && s.status === "done");
  // A retry never substitutes another topic for one the owner has moved,
  // removed or written in the meantime.
  let savedTopic: PlannedEntry | undefined;
  if (recovery?.stage === "drafting") {
    const expected = recovery.source.planned[0];
    const queued = await readPlannedEntries(supabase, workspace.id);
    savedTopic = queued.find(e => e.term === expected.term && e.date === expected.date);
    if (!savedTopic || queued[0] !== savedTopic) throw new Error("The saved plan has changed. Check the calendar before continuing.");
  }
  if (recovery && !domain) throw new Error("This site no longer has a domain.");
  // Approvals asked twice and the floor allowed; the spend bound is the
  // scope's budget, which every paid call claims from.
  const firstLook: FirstLook = { runId, serps: new Map() };

  // --- Phase 0: is there a site here at all? -------------------------------
  //
  // Every phase below gates on `!domain` and on nothing else, so until this
  // check a domain that resolves to nothing still produced keywords, a page
  // check, a planned month and a first draft - each one rendered as a green
  // tick. A run reported "read 42 pages" of a site that does not exist.
  //
  // `no-dns` is the only verdict that stops the run, because it is the only
  // one that is certain: there is no host. A site behind a WAF that refuses
  // our fetch still gets its full run (lib/domain/reachable.ts explains why).
  if (domain && !useResearch) {
    const reach = await timed("reach", () => checkDomainReachable(domain));
    if (reach.verdict === "no-dns" || reach.verdict === "invalid") {
      emit({ phase: "scanning", status: "failed", detail: reach.reason });
      for (const phase of ["keywords", "pages", "planning", "drafting"] as const) {
        emit({ phase, status: "skipped", detail: "There is no site at this domain to work from." });
      }
      return { pendingDraft: null, fanOutSettled: Promise.resolve(), tailSettled: Promise.resolve() };
    }
  }

  // --- Phase 1: read the site, learn its voice ----------------------------
  //
  // Whether this phase finds readable text decides what the rest of the run
  // can do, and it used to decide nothing at all: example.com was told
  // "Skipped reading your site - too little readable text on the site to
  // learn from" and then given 100 keywords, a 30-day calendar and seven
  // written drafts, for $1.63 (R4-4-blank-flow.md, B1). Two filters should
  // have caught it and both were bypassed precisely because there was no
  // profile. That is fixed where it belongs, in `analyseDomain`: with no
  // usable profile it stores no keywords and says so on its keywords layer,
  // `keywordsFound` stays 0, and phases 4 and 5 below already know what to do
  // with that - skip, and say why. Phase 0 stops the adjacent case, a domain
  // with no DNS at all.
  //
  // Side by side with the keyword phase below: the voice is read by the
  // writer and by nothing the keyword work does, and the two used to run one
  // after the other - twenty-two seconds of a production first look's
  // critical path (2026-10-09) before any keyword work began. Awaited before
  // the plan, so its outcome is on the row before anything reads it.
  // A Shopify store behind its password page answers every crawl with
  // /password, and the whole look would skip. When the store installed the
  // app, its own pages and articles are read through the Admin API instead
  // and stand in for the crawl (lib/shopify/store-content.ts). Null for every
  // other site, and for a store whose storefront is open.
  const store = domain && !useResearch ? await timed("store_content", () => installedStoreContent(supabase, workspace.id, domain)) : null;
  const storeContent = store?.locked ? store : null;

  // An App Store install never saw the wizard, so it arrives with no
  // business profile - and discovery seeds from the profile: with none it
  // proposed nothing to research and the look planned nothing (altorank-dev,
  // 2026-10-16). Inferred from the store's own catalogue instead, the one
  // call the wizard would have made, saved unconfirmed. Awaited by the
  // keyword phase only; the voice does not need it.
  //
  // And a profile its owner gave only as lists - the wizard asks what they
  // sell and who buys it when the site could not be read, and a description
  // is optional there - is made usable from their own words
  // (`profileFromAnswer`). It used to count as no profile: no keywords, no
  // plan, no article, with the answer sitting on the row.
  const savedProfile = (workspace.business_profile as BusinessFields | null) ?? null;
  const answered = profileUsable(savedProfile) ? null : profileFromAnswer(savedProfile, domain);
  if (answered) {
    // The planner and the writer read the row. A failed write is not a
    // failed run: this run still plans from the profile in hand.
    await Promise.resolve(supabase.from("workspaces").update({ business_profile: answered }).eq("id", workspace.id)).catch(() => undefined);
  }
  const storedProfile = answered ?? savedProfile;
  const profileReady: Promise<BusinessFields | null> =
    store && domain && !profileUsable(storedProfile)
      ? timed("store_profile", () =>
          withStage("profile", () =>
            ensureBusinessProfile(supabase, workspace.id, domain, storedProfile, {
              read: { text: store.profileText, source: "shopify", chars: store.profileText.length },
            }),
          ),
        )
          .then((r) => r.business ?? storedProfile)
          .catch(() => storedProfile)
      : Promise.resolve(storedProfile);

  emit({ phase: "scanning", status: "active" });
  const scanning = (async () => {
  if (saved("scanning") || useResearch) {
    emit({ phase: "scanning", status: saved("scanning") ? "done" : "skipped", detail: "Continuing from the saved site profile." });
  } else if (!domain) {
    emit({ phase: "scanning", status: "skipped", detail: "No domain on this workspace yet." });
  } else {
    try {
      // Same reader as the wizard: homepage, then the blog when the homepage
      // is a JavaScript shell, then a rendered fetch. A voice learned from the
      // site's own articles is better than one learned from its landing page.
      // The articles the person chose as their best writing go first in the
      // sample (lib/voice/examples.ts). Read alongside the site, never in
      // the way of it: a failure here only means the site text stands alone.
      const [read, chosen] = await Promise.all([
        // Two of the site's newest posts, for the voice: without them the
        // sample was the pricing, features and about copy whenever those
        // read well, and a blog's voice was learned from its sales pages.
        storeContent
          ? Promise.resolve({ text: storeContent.text, articleText: storeContent.articleText, source: "shopify" as const })
          : timed("site_read", () => withStage("voice", () => readSiteText(domain, undefined, { articles: 2 }))),
        readExampleUrls(supabase, workspace.id).then((urls) => readExampleArticles(urls)).catch(() => ""),
      ]);
      // Chosen articles first, then the site's own newest, then the rest.
      const text = composeVoiceSample(chosen, [read.articleText ?? "", read.text].filter(Boolean).join("\n\n"));
      if (text && text.split(/\s+/).length > 50) {
        await timed("voice", () => withStage("voice", () => trainVoiceProfile(supabase, workspace.id, text)));
        emit({
          phase: "scanning",
          status: "done",
          // "You chose" only when a person saved the wizard: a run it started
          // by itself saved the articles it found on the blog, not a choice.
          detail: chosen && storedProfile?.confirmedAt
            ? "Learned how your site writes, starting from the articles you chose."
            : read.source === "shopify"
              ? "Learned how your store writes, from its own pages and articles (its storefront is password-protected)."
              : chosen || read.articleText || read.source === "sitemap" ? "Learned how your site writes, from its articles." : "Learned how your site writes.",
        });
      } else {
        // Phrased so it still reads correctly when `onboardingOutcome` quotes
        // it as the root cause of a later phase - which it does, since scanning
        // is first in PHASE_ORDER. "…to learn a voice" produced "nothing could
        // be scheduled yet: too little readable text on the site to learn a
        // voice", which blames scheduling on voice training. What actually
        // stopped both is the site.
        emit({ phase: "scanning", status: "skipped", detail: "Too little readable text on the site to learn from." });
      }
    } catch (err) {
      emit({ phase: "scanning", status: "failed", detail: message(err) });
    }
  }
  })();

  // --- Phase 3, started early: read the pages they already have ------------
  //
  // Started the moment the keyword phase has read the site and its rankings
  // (`onRead`), and run beside the buyer test, which is the long part of the
  // keyword phase and needs none of it. It used to wait for the whole keyword
  // phase. The plan still waits for it: the recommender reads the pages the
  // site already has, so a topic one of them covers is not planned again.
  let pagesStarted: Promise<void> | null = null;
  const startPages = (ranked?: RankedKeyword[]) => {
    if (pagesStarted || !domain) return pagesStarted;
    if (saved("pages") || useResearch) {
      emit({ phase: "pages", status: saved("pages") ? "done" : "skipped", detail: "Using the pages already checked." });
      pagesStarted = Promise.resolve();
      return pagesStarted;
    }
    pagesStarted = readExistingPages(supabase, workspace.id, domain, emit, ranked);
    return pagesStarted;
  };

  // --- Phase 2: find what to write about ----------------------------------
  emit({ phase: "keywords", status: "active" });
  let keywordsFound = 0;
  // Research ran, read the site, and found nothing: an empty pool, not a
  // failure. False for every reason the research could not look (no domain,
  // no provider, a crawl that failed, a keyword layer that was unavailable).
  let researchFoundNothing = false;
  // The research could not look for a reason that is not the site's text: the
  // crawl itself failed (a firewall, a timeout), a provider did not answer,
  // or the phase threw. Those keep their own endings and retries; a plan from
  // the profile alone is for a site that was reached and had little to read.
  let researchBlocked = false;
  // The one blocked case that still plans: the site was read and only our
  // search data did not answer. The planner's model call needs the profile,
  // not the keywords, and a first look that knows the business proposes a
  // topic rather than ending on an outage (./first-look-plan.ts).
  let searchDataDown = false;
  // What discovery's hygiene dropped before storing anything, for the funnel.
  let screened: { generalRival: number; offProfile: number } | undefined;
  // The deferred speed test, kept alive with the rest of the run's tail.
  let speedSettled: Promise<void> = Promise.resolve();
  // The planned topics' owner questions, written after the plan returns.
  let questionsSettled: Promise<void> = Promise.resolve();
  let stockSettled: Promise<void> = Promise.resolve();
  if (useResearch) {
    keywordsFound = recovery.source.keywords_found ?? 0;
    researchFoundNothing = keywordsFound === 0;
    emit({ phase: "keywords", status: keywordsFound ? "done" : "skipped", keywordsFound, detail: "Using the earlier search research." });
  } else if (!domain) {
    emit({ phase: "keywords", status: "skipped", detail: "No domain to analyse." });
  } else if (!hasDataForSEOCredentials()) {
    emit({ phase: "keywords", status: "skipped", detail: "Keyword research is not configured on this install." });
  } else {
    try {
      // Watched for the budget's refusals: a buyer test the budget stopped
      // stores nothing, and "nothing rankable" would blame the site for it.
      //
      // And held back from the plan's money: discovery and its buyer test
      // leave qualification its room (lib/billing/run-budget.ts
      // `leavingRoom`). Without it they took everything they could, and a
      // first look whose research judged 360 phrases had $0.08 left to judge
      // results pages with - less than one term - and planned nothing.
      const runBudgetNow = currentSpendScope()?.budget ?? null;
      const researchBudget = runBudgetNow ? leavingRoom(runBudgetNow, firstLookResearchLeave(firstLookCeiling())) : undefined;
      const profile = await profileReady;
      const { value: analysis, refused: discoveryRefused } = await watchRefusals(() => timed("analysis", () => withSpendScope({ stage: "discovery", budget: researchBudget }, () => analyseDomain({
        domain,
        supabase,
        workspaceId: workspace.id,
        locale: workspace.language ?? "en",
        // Paired with the locale, or DataForSEO rejects the combination.
        locationCode: workspace.location_code ?? undefined,
        // What the wizard learned, so the keyword phase can seed from the
        // business and its audiences and not only from page headings.
        profile: profile as BusinessProfile | null,
        // A dozen pages is a voice and a vocabulary; the nightly pass reads the
        // rest. Every page here is one request against a host that may be
        // counting them (packhub.io bans after ten in forty seconds).
        maxPages: ONBOARDING_CRAWL_PAGES,
        // The rankings in hand go with it: the stored analysis is written
        // only when the whole keyword phase ends.
        onRead: ({ ranked }) => { void startPages(ranked); },
        // The speed test lands on the audit when it answers; nothing here
        // waits for it (it was a minute of a production first look).
        deferPageSpeed: true,
        // The store's own pages, when its storefront could not be crawled.
        ...(storeContent ? { pages: storeContent.pages } : {}),
      }))));
      keywordsFound = analysis.keywordsFound;
      screened = analysis.screened;
      if (analysis.pageSpeedSettled) speedSettled = analysis.pageSpeedSettled;

      // What Google has already measured for this site, before anything the
      // model or a provider guessed. A workspace that connected Search Console
      // (the onboarding wizard offers it) has the queries it appears for
      // sitting in analytics_metrics; until 2026-09-17 nothing turned them
      // into keyword rows, so the picker could not see them. DataForSEO's
      // index does not know a young domain at all (altorank.co: 0 ranked
      // rows against 26 Search Console queries), which is exactly the
      // customer onboarding meets most.
      //
      // Database only, no provider call, and idempotent by term. Nothing here
      // can fail the phase: a workspace without the connection gets a
      // one-line "nothing synced" and the run carries on.
      const consoleSeeds = await timed("gsc_seed", () => seedKeywordsFromSearchConsole(supabase, workspace));
      keywordsFound += consoleSeeds.inserted;
      // "Nothing rankable found for this site yet" is only true when we were
      // able to look. When the site could not be read, `analyseDomain` stores
      // nothing on purpose and says why on its keywords layer - quoting that
      // is the difference between "your site has no demand" and "we could not
      // read your site", which are not the same news.
      const why = analysis.layers.find((l) => l.id === "keywords" && l.status === "unavailable")?.detail;
      // The keyword layer threw, or its judge returned nothing: a provider
      // (search data or the model) did not answer. With nothing found that is
      // the news, and it is ours, not the site's - it used to fall through to
      // "Nothing rankable found" and end as "nothing cleared the bar", or to
      // a free retry that bought the same outage again (UX audit 2026-10-12).
      const keywordLayerFailed = analysis.layers.some((l) => l.id === "keywords" && l.status === "failed");
      // What the keyword work actually did, in its own words. `analyseDomain`
      // builds the breakdown - how many the site already ranks for, how many
      // came from the rivals the person named, how many were dropped as things
      // their buyers would not search - and this line used to throw it away
      // and print "Found 14 keywords worth tracking." A person reading the log
      // could not tell a good 14 from qasimcode.com's 14, eleven of which were
      // a rival's name or somebody shopping for a free portfolio site.
      const analysisBreakdown = analysis.layers.find((l) => l.id === "keywords" && l.status === "ok")?.detail;
      const breakdown = consoleSeeds.inserted
        ? [analysisBreakdown, consoleSeeds.detail].filter(Boolean).join(" ")
        : analysisBreakdown;
      // When the crawl itself failed, that is the news - not the keywords
      // layer's downstream "too little readable text", which packhub.io was
      // shown for a site with 379 words on its homepage. Quote the crawl's
      // own reason, and if it is the kind that clears on its own, say that the
      // next look is scheduled rather than handing the customer the job.
      const crawl = analysis.layers.find((l) => l.id === "crawl");
      const crawlFailed = crawl?.status === "failed" ? crawl.detail : null;
      const willRetry = crawlFailed !== null && isTransientCrawlFailure(crawlFailed);
      const budgetStopped = keywordsFound === 0 && discoveryRefused;
      // Not when the run's own budget refused the buyer test: that leaves the
      // judge with no verdicts and the layer "failed" too, and calling it an
      // outage sent the person "our provider is down" and bought a second
      // run against the same budget overnight (review, 2026-10-12).
      const providerFailedHere = keywordsFound === 0 && crawlFailed === null && keywordLayerFailed && !budgetStopped;
      researchFoundNothing = keywordsFound === 0 && crawlFailed === null && !why && !budgetStopped && !providerFailedHere;
      researchBlocked = crawlFailed !== null || providerFailedHere;
      searchDataDown = providerFailedHere;
      if (providerFailedHere) {
        emit({
          phase: "keywords",
          status: "failed",
          cause: "provider",
          detail: "We could not reach our search data, so no search was checked yet. That is a problem on our side, not your site.",
          keywordsFound,
        });
      } else emit({
        phase: "keywords",
        status: keywordsFound > 0 ? "done" : "skipped",
        detail:
          keywordsFound > 0
            ? (breakdown ?? `Found ${keywordsFound.toLocaleString()} keyword${keywordsFound === 1 ? "" : "s"} worth tracking.`)
            : willRetry
              ? `We could not reach your site just now (${crawlFailed}). The next look is already scheduled; keywords and the plan will follow without you doing anything.`
              : crawlFailed
                // The crawl failed for a reason that will not clear on its own.
                // Say the reason - it is the one fact that lets anyone act, and
                // the version that hid it behind "too little readable text" cost
                // a day of guessing about packhub.io. The run row is the only
                // place this reason is persisted.
                ? `Your site could not be read (${crawlFailed}). Add a keyword by hand from Keywords, or connect Search Console, and the plan can be built from there.`
                : why
                  ? `${why.charAt(0).toUpperCase()}${why.slice(1)}. Add a keyword by hand from Keywords, or connect Search Console, and the plan can be built from there.`
                  : budgetStopped
                    // The run's budget, not the site: say so.
                    ? "This first look's budget ran out before its keyword research finished, so no keyword was judged yet. Add a keyword by hand from Keywords, or connect Search Console, and the plan can be built from there."
                    : "Nothing rankable found for this site yet.",
        keywordsFound,
      });
    } catch (err) {
      researchBlocked = true;
      emit({ phase: "keywords", status: "failed", detail: message(err) });
    }
  }

  // --- Phase 3: read the pages they already have ---------------------------
  //
  // Started above, beside the buyer test, when the keyword phase got that far;
  // started here when it did not (no keyword research on this install, a
  // keyword phase that failed early). Either way the plan waits for it, and
  // for the voice.
  await (startPages() ?? readExistingPages(supabase, workspace.id, domain, emit));
  await scanning;

  // Stopped while it read the site, to change what it was started on
  // (./stop-to-change.ts): nothing is planned, nothing is drafted, and the
  // row keeps the reason it was closed with. The next run is the owner's.
  if (stillWanted && !(await stillWanted())) {
    return { pendingDraft: null, fanOutSettled: Promise.resolve(), tailSettled: Promise.all([speedSettled, questionsSettled, stockSettled]).then(() => undefined, () => undefined) };
  }

  // --- Phase 4: choose the first topic, then write it ---------------------
  //
  // Ranked, not filtered (./first-look-plan.ts): one model call proposes the
  // searches the site's readers type, each is scored, and the best one whose
  // results page an article can win is planned. Until 2026-10-25 this was a
  // chain of vetoes with no minimum, and a site whose readers are citizens
  // rather than shoppers planned nothing twice and never saw an article.
  //
  // It plans from the business profile when discovery stored nothing too: a
  // site that was read is a site with readers to write for. Not when the
  // site could not be read, the research could not look, or there is no
  // search data on this install - the keyword phase has said which.
  emit({ phase: "planning", status: "active" });
  // Reading results pages ends by this time, with what it has read
  // (lib/onboarding/time-limits.ts): a production first look whose calls
  // stopped answering once waited 25 minutes on them.
  firstLook.deadline = Date.now() + FIRST_LOOK_QUALIFY_MS;
  let plan: PlannedEntry[] = [];
  let chosen: FirstLookSummary | null = null;
  let selectionByTerm: FirstLookPlanResult["selection"] = new Map();
  let planningDetail: string | null = null;
  // A topic proposed and waiting for its owner: nothing is drafted by itself.
  let proposed = false;
  // A site we know the business of is planned for whatever the research
  // stored: the planner's one model call reads the profile, with an empty
  // list of searches when there is none. A site with too little text to read
  // used to skip the plan and the article here, profile or not.
  const knownBusiness = profileUsable(await profileReady.catch(() => storedProfile));
  const planFromProfile = knownBusiness && Boolean(domain) && hasDataForSEOCredentials() && (!researchBlocked || searchDataDown);
  if (savedTopic) {
    plan = [savedTopic];
    planningDetail = "Continuing with the first topic on your calendar.";
    emit({ phase: "planning", status: "done", detail: planningDetail, planned: [{ term: savedTopic.term, date: savedTopic.date }] });
  } else if (keywordsFound === 0 && !researchFoundNothing && !planFromProfile) {
    // With no domain or no search data the keyword phase has said why. With
    // neither a readable site nor a profile, the one thing missing is the
    // owner's answer, and the screen asks for it.
    const ask = Boolean(domain) && hasDataForSEOCredentials() && !knownBusiness && !researchBlocked;
    planningDetail = ask
      ? "We could not read enough of your site to know what you sell. Tell us what you sell and who buys it, and we plan your first article from that."
      : "Nothing to schedule until there are keywords.";
    emit({ phase: "planning", status: "skipped", detail: planningDetail, ...(ask ? { cause: "needs_business" as const } : {}) });
  } else {
    try {
      // An account that will be asked for a card gets one article on the
      // calendar and the rest held: the trial is what opens the month. The
      // planner decides that itself (lib/billing/trial-hold.ts), and this
      // asks it the same question only to word the screen. The held topics
      // are briefed rows with no calendar entry, read back by heldTopics
      // for the locked rows the screen shows. Everyone else - self-host,
      // operator, paying - gets up to five, and the nightly top-up the rest.
      const hold = await planHold(supabase, workspace.id);
      const gated = hold !== "open";
      const weeklyLimit = workspace.auto_generate_weekly_limit ?? FREE_TIER_PACE;
      // The owner picks the first article from the best few, when the run is
      // one that writes a single article and hands it on (./topic-choice.ts).
      const choosable = hold === "held" && firstDraft === "dispatch" && runId !== null && topicChoiceOn();
      const result = await timed("plan", () => planFirstLook(supabase, workspace.id, {
        firstLook,
        ...(choosable ? { choices: TOPIC_CHOICES } : {}),
        maxEntries: 5,
        ...(recovery?.stage === "planning" ? { previousRunId: recovery.source.id } : {}),
        weeklyLimit,
        // The searches being checked, named on the screen while it happens.
        // The reducer keeps them only while the phase is active.
        onProgress: (p) => emit({ phase: "planning", status: "active", checking: { terms: p.checking, judged: p.judged, qualified: p.qualified } }),
        // Not on the way to the gate: kept alive with the run's tail.
        questionsInBackground: (pending) => { questionsSettled = pending.then(() => undefined, () => undefined); },
        // The trial's other topics, checked while the first article is
        // written: the gate reads what is held when it opens.
        stockInBackground: (pending) => {
          stockSettled = pending.then(
            (ready) => { console.log(`[first look] ${workspace.id}: ${ready} topics held for the trial`); },
            (err: unknown) => { console.warn(`[first look] checking the trial's topics: ${message(err)}`); },
          );
        },
      }));
      plan = result.plan;
      chosen = result.summary;
      selectionByTerm = result.selection;
      proposed = result.outcome === "needs_owner_input" && Boolean(result.proposal);
      // What it read, kept with the run so it can be replayed without
      // buying the pages again (./first-look-replay.ts). Best effort.
      if (runId) {
        await saveFirstLookReplay(spendClient() ?? supabase, replayRow({
          runId, workspaceId: workspace.id, languageCode: languageCodeOf(workspace.language), locationCode: workspace.location_code ?? 2840, result,
        }));
      }
      // Asked only when the pick will be written: there is time to wait, and
      // the budget has room for the draft.
      const waitFrom = Date.now();
      const wait = choosable && result.choices && plan.length === 1 ? choiceWait(waitFrom - began) : 0;
      if (wait > 0 && (await draftBudgetShort(currentSpendScope()?.budget ?? null)) === null) {
        const choices = result.choices!;
        const longWait = longChoiceWait(waitFrom - began);
        emit({
          phase: "planning",
          status: "active",
          detail: `${choices.length} topics passed. Pick the one to write first.`,
          choices: choices.map(({ term, angle, why, volume, difficulty }) => ({ term, angle, why, volume, difficulty })),
          choiceWindow: { seconds: Math.round(wait / 1000), longSeconds: Math.round(longWait / 1000) },
        });
        const { index } = await awaitPick(supabase, { runId: runId!, workspaceId: workspace.id, accountId: workspace.account_id }, choices.length, wait, {}, longWait);
        const chosenTopic = choices[index];
        if (index > 0 && (await swapFirstTopic(supabase, workspace.id, plan[0], chosenTopic))) {
          plan = [{ keywordId: chosenTopic.keywordId, term: chosenTopic.term, date: plan[0].date, brief: chosenTopic.brief }];
        }
      }
      const held = gated && plan.length
        ? await heldTopics(supabase, workspace.id, weeklyLimit, plan.map((p) => p.date)).catch(() => ({ count: 0, dates: [], topics: [] }))
        : { count: 0, dates: [], topics: [] };
      // A second run for a held account plans nothing because the calendar
      // already holds its one article, which is not the same news as "no
      // topic was found".
      const firstAlreadyPlanned = gated && plan.length === 0 && (result.outcome === "full" || result.outcome === "spent") && (await countScheduled(supabase, workspace.id)) > 0;
      // Said plainly, in the line as well as on the card: a topic chosen on
      // fit with no volume reported is not dressed up as a measured one.
      const lower = plan.filter((p) => p.brief?.confidence === "lower").length;
      const unmeasured = plan.filter((p) => p.brief?.demand === "unmeasured").length;
      // The rung that planned it, said with the label: a pick cited from a
      // related search is not passed off as one checked on its own results.
      const related = plan.filter((p) => p.brief?.evidenceFrom).length;
      const uncited = plan.filter((p) => p.brief?.uncited).length;
      const labelNote = [
        lower ? ` ${lower === plan.length ? (plan.length === 1 ? "It is" : "They are") : `${lower} of them ${lower === 1 ? "is" : "are"}`} lower confidence: fewer articles rank for ${lower === 1 ? "that search" : "those searches"} than we usually ask for.` : "",
        related ? ` ${related === 1 && plan.length === 1 ? "The article it was checked against ranks" : "Some were checked against articles that rank"} for a closely related search, not this exact one.` : "",
        uncited ? ` No published article ranks for ${uncited === 1 && plan.length === 1 ? "that search" : "one of those searches"} yet, so there was none to check it against; the draft is fact-checked like any other.` : "",
        unmeasured && unmeasured === plan.length
          ? ` No search volume is reported for ${plan.length === 1 ? "it" : "them"} in your market yet (unmeasured), so ${plan.length === 1 ? "it was" : "they were"} chosen for how well ${plan.length === 1 ? "it fits" : "they fit"} your readers.`
          : unmeasured
            ? ` ${unmeasured} of them ${unmeasured === 1 ? "has" : "have"} no search volume reported in your market yet (unmeasured).`
            : "",
      ].join("");
      planningDetail =
        plan.length > 0
          ? held.count > 0
            ? `Scheduled your first article. ${held.count} more topic${held.count === 1 ? " is" : "s are"} ready, each with a reader you serve and supporting search evidence; the trial opens them.${labelNote}`
            : `Prepared ${plan.length} article${plan.length === 1 ? "" : "s"} for your calendar. Each topic has a reader you serve and supporting search evidence.${labelNote}`
          : firstAlreadyPlanned
            ? "Your first article is already on the calendar; the rest of the plan opens with the trial."
            : result.outcome === "spent"
              ? "Your first article was already written; the rest of the plan opens with the trial."
              : result.outcome === "full"
                ? "Your calendar already holds this month's articles."
                : result.outcome === "provider"
                  ? firstLook.timedOut
                    // The deadline, not the site: say so.
                    ? "Checking the search results took longer than a first look allows, so nothing was planned yet: a problem on our side, not your site."
                    : "Our search data or our model did not answer, so nothing was planned yet: a problem on our side, not your site."
                  : result.outcome === "unreadable"
                    ? "Our model's list of topics came back cut short, before it named one we could use, so nothing was planned yet: a problem on our side, not your site."
                    : proposed
                      // Lower confidence, and said so: no article was found to check it against.
                      ? `We have a first article to propose: "${result.proposal!.term}". ${result.proposal!.checked ? "No published article ranks for that search to check it against" : "We could not check its search results"}, so it is lower confidence and we did not start it without you. Say the word and we write it.`
                      : "Every topic we found names a business, looks for one site or is outside what your site covers, so no article was planned yet.";
      emit({
        phase: "planning",
        status: plan.length > 0 ? "done" : "skipped",
        detail: planningDetail,
        planned: plan.map((p) => ({ term: p.term, date: p.date, brief: p.brief })),
        ...(result.outcome === "provider" ? { cause: "provider" as const } : {}),
        ...(proposed ? { cause: "needs_owner_input" as const, proposal: { ...result.proposal! } } : {}),
      });
    } catch (err) {
      planningDetail = message(err);
      emit({ phase: "planning", status: "failed", detail: planningDetail });
    }
  }
  emit({ phase: "drafting", status: "active" });
  // The status and detail the drafting phase settled on. The fan-out note
  // below is emitted on the same phase, and emitting it as `active` reset a
  // finished step back to a spinner - and, worse, replaced "Wrote 1,240 words
  // on X" with a sentence about the other six.
  let draftStatus: Exclude<PhaseStatus, "pending"> = "active";
  let draftDetail = "";
  const settle = (status: Exclude<PhaseStatus, "pending">, detail: string, article?: OnboardingArticle) => {
    draftStatus = status;
    draftDetail = detail;
    emit({ phase: "drafting", status, detail, article });
  };
  let pendingDraft: PendingDraft | null = null;
  /** Each planned term's share of the run's one related-keyword lookup. */
  let relatedByTerm = new Map<string, RelatedKeyword[]>();
  try {
    // A failed or empty article is not a preview. Keep active writes protected,
    // but allow a retry when no readable first draft exists.
    const { count, error: countError } = await supabase
      .from("articles")
      .select("id", { count: "exact", head: true })
      .or("status.eq.drafting,and(status.in.(review,approved,scheduled,live),content.not.is.null,word_count.gt.0)")
      .eq("workspace_id", workspace.id);
    if (countError || count == null) throw new Error("Could not verify whether a draft already exists.");
    if (count > 0) {
      settle("skipped", "This workspace already has a draft.");
    } else {
      // A cost gate, and an honest message when it bites. A no-plan account
      // gets FREE_DRAFTS a calendar month - seven since 2026-09-06, not one -
      // and onboarding is where the first of them is spent. The message counts
      // off the limit rather than restating a number that has already moved.
      const quota = await getQuota(supabase, workspace.account_id);
      // The trial hold first (lib/billing/trial-hold.ts): an account that
      // already has its one pre-trial article - on another site, or from a
      // run before this one - writes nothing more until the trial starts,
      // and the keyword research below is not bought for a draft that will
      // not be written. A trial cancelled before its first charge (a new site
      // added after the cancel) writes nothing either.
      const held = draftHoldReason(quota);
      if (held) {
        settle("skipped", held);
      } else if (quota.limit !== null && (quota.remaining ?? 0) <= 0) {
        // The one sentence the gates share (lib/billing/quota.ts). Written out
        // twice here, the paid half drifted: it said "Upgrade on the Billing
        // page to keep drafting", and a paid account at its limit does not
        // need to upgrade to keep drafting - it writes the next one by hand
        // and bills the overage. Onboarding is the worst screen to be wrong
        // about what the plan does, and the second copy is how it got wrong.
        settle("skipped", quotaExceededMessage(quota));
      } else {
        // Not 25: the list is cut after scoring across every action, and a
        // site with 25 page-one rankings filled it with skips before any
        // writable term appeared (lib/onboarding/plan.ts has the same note).
        // The first day of the plan is what the person just watched get
        // scheduled; writing anything else would contradict the calendar.
        // With nothing planned this run (a calendar already holding its
        // first article), the earliest entry still waiting for one.
        const next = await firstTopic(supabase, workspace.id, plan, selectionByTerm);

        // The week's related keywords, in one paid task instead of seven.
        //
        // `keywords_for_keywords` is billed per TASK and takes up to twenty
        // seeds; the app sent one seed per task, so a signup that writes seven
        // drafts bought seven tasks - $0.63, a third of a measured $1.929
        // signup and three quarters of its DataForSEO half, for thirteen
        // usable rows in total (round4 §4, W2). Every keyword is already known
        // here: `next` plus the plan the person just watched get scheduled.
        //
        // Best effort in both directions. A failure leaves the map empty and
        // each draft buys its own lookup exactly as before; a seed the task
        // answers nothing for gets an empty list, which is an answer and is
        // not re-bought.
        //
        // In a first look the lookup is the draft's research and is paid from
        // the draft's stage, once, and only from room above what the writer
        // needs (lib/billing/run-budget.ts): bought here or not at all, the
        // draft is handed a list - empty when it was not bought - and does
        // not buy it again. Nothing is bought for a draft the budget cannot
        // write: the same pre-check the draft route makes, made first.
        //
        // A dispatched draft buys it itself, beside its outline and off the
        // way to the gate (lib/content/generate.ts): bought here it was ten
        // seconds of the worker's critical path before the draft could start.
        const budget = currentSpendScope()?.budget ?? null;
        const budgetShort = next ? await draftBudgetShort(budget) : null;
        relatedByTerm = next && budgetShort === null && firstDraft === "inline" && await draftCanBuyLookup(budget)
          ? await timed("related_keywords", () => withStage("draft", () => fetchWeeksRelatedKeywords(workspace, next.term, plan)))
          : new Map();
        const relatedFor = (term: string): RelatedKeyword[] | undefined => relatedByTerm.get(term) ?? (budget ? [] : undefined);

        if (!next) {
          settle("skipped", proposed ? "Waiting for your go-ahead on the proposed topic." : "No keyword clear enough to write to yet.");
        } else if (budgetShort !== null) {
          // Before the lookup, and in both modes: nothing is bought, and
          // nothing is dispatched, for a draft that cannot be written.
          settle("skipped", budgetShort);
        } else if (firstDraft === "dispatch") {
          // Chosen and gated here, written in its own invocation. The phase
          // stays `active` with the keyword named; the draft route settles it.
          pendingDraft = {
            term: next.term,
            keywordId: next.keywordId ?? null,
            selection: { reasons: next.reasons, score: next.score, difficulty: next.difficulty, volume: next.volume },
            // Not bought here: the draft route decides from its own room.
            relatedKeywords: undefined,
            ...(firstLook.serps?.get(next.term.trim().toLowerCase()) ? { serp: firstLook.serps.get(next.term.trim().toLowerCase())! } : {}),
          };
          settle("active", `Writing "${next.term}" now. It lands in your review queue when it is done.`);
        } else {
          const result = await withStage("draft", () => generateArticle({
            supabase,
            workspaceId: workspace.id,
            keyword: next.term,
            keywordId: next.keywordId ?? undefined,
            autonomous: true,
            selection: { reasons: next.reasons, score: next.score, difficulty: next.difficulty, volume: next.volume },
            relatedKeywords: relatedFor(next.term),
            // The one boundary inside the draft: research is done, the model
            // is about to write. Emitted as the same phase still active, with
            // a new detail, so the screen can say what is happening during the
            // longest silence in the run instead of showing a spinner for two
            // minutes.
            onResearch: (research) =>
              emit({
                phase: "drafting",
                status: "active",
                detail:
                  `Read ${research.competitors.length} ranking page${research.competitors.length === 1 ? "" : "s"}` +
                  // "and 0 questions people ask" read as a shortfall; none is
                  // simply not mentioned.
                  (research.peopleAlsoAsk.length
                    ? ` and ${research.peopleAlsoAsk.length} question${research.peopleAlsoAsk.length === 1 ? "" : "s"} people ask`
                    : "") +
                  ". Writing now.",
              }),
          }));
          const entry = plan.find((p) => p.term === next.term);
          if (entry) {
            const { data: row } = await supabase
              .from("calendar_entries")
              .select("id")
              .eq("workspace_id", workspace.id)
              .eq("keyword_id", entry.keywordId)
              .is("article_id", null)
              .maybeSingle();
            if (row?.id) await fulfilPlannedEntry(supabase, row.id as string, result.articleId);
          }
          settle("done", `Wrote ${result.wordCount.toLocaleString()} words on "${next.term}".`, {
            id: result.articleId,
            title: result.title,
            keyword: next.term,
            wordCount: result.wordCount,
            verdict: result.factCheck.verdict,
          });
        }
      }
    }
  } catch (err) {
    // A claim the budget refused part-way through the draft: skipped, as
    // the draft route says it, not a failed run.
    if (isBudgetRefusal(err)) settle("skipped", `${message(err)} A person picks the first article up.`);
    else settle("failed", message(err));
  }

  // What the first look has spent, by stage, on the same event - recorded
  // after the drafting phase, whose own qualification buys reads too. In
  // dispatch mode the draft is still to come and its reserve is on the row.
  const spend = readSpend ? await readSpend() : null;
  await recordPlanFunnel({ runId, workspaceId: workspace.id, accountId: workspace.account_id, funnel: null, firstLook: chosen, screened: screened ?? null, planningDetail, spend, draftIncluded: firstDraft === "inline", timings: clock?.toJSON() ?? null });

  // The rest of the week waits for a person.
  //
  // This used to fan the remaining plan entries out as parallel draft
  // requests, so a signup had seven articles inside five minutes. Measured on
  // 2026-09-10 (packiyo.com, bookedin.com): the entire lifetime free
  // allowance spent before anyone had read a word, three of the seven on one
  // topic, two written for a buyer the business does not have. The first
  // draft is the wow; the other six are the customer's decision to make, once
  // they have seen what a draft looks like. cron/generate writes them at the
  // plan's pace, and on the free allowance only after the first has been
  // reviewed (lib/billing/first-draft-gate.ts).
  const fanOutSettled: Promise<void> = Promise.resolve();
  // `draftStatus` is assigned inside a closure above, which control flow
  // does not see; the read is deliberate.
  if (plan.length > 1 && (draftStatus as PhaseStatus) !== "skipped") {
    const rest = plan.length - 1;
    const note = `${rest} more ${rest === 1 ? "article is" : "articles are"} planned. They start once you have read this one.`;
    emit({
      phase: "drafting",
      // Whatever the first draft did stands. This is a note about the rest.
      status: draftStatus,
      detail: draftDetail ? `${draftDetail} ${note}` : note,
    });
  }

  // With a draft still to be written, the run is not over: the draft route
  // emits the equivalent of `ready` by settling the row when it lands.
  if (!pendingDraft) emit({ phase: "ready" });
  return { pendingDraft, fanOutSettled, tailSettled: Promise.all([speedSettled, questionsSettled, stockSettled]).then(() => undefined, () => undefined) };
}

/** The first draft's topic and why it was chosen, as the draft records it. */
interface NextTopic {
  term: string;
  keywordId: string | null;
  reasons: string[];
  score: number;
  difficulty: number | null;
  volume: number | null;
}

/**
 * What the first draft is written on: the first entry this run planned, or,
 * when it planned none (its calendar already held the first article), the
 * earliest entry still waiting for one. Null when there is neither.
 */
async function firstTopic(
  supabase: SupabaseClient,
  workspaceId: string,
  plan: readonly PlannedEntry[],
  selection: FirstLookPlanResult["selection"],
): Promise<NextTopic | null> {
  const entry = plan[0] ?? (await readPlannedEntries(supabase, workspaceId))[0];
  if (!entry) return null;
  const chosen = selection.get(entry.term);
  if (chosen) return { term: entry.term, keywordId: entry.keywordId, reasons: chosen.reasons, score: chosen.score, difficulty: chosen.difficulty, volume: chosen.volume };
  const { data } = await supabase.from("keywords").select("volume, difficulty, opportunity").eq("workspace_id", workspaceId).eq("id", entry.keywordId).maybeSingle();
  const row = data as { volume: number | null; difficulty: number | null; opportunity: { reason?: string; firstLookScore?: { total?: number } } | null } | null;
  return {
    term: entry.term,
    keywordId: entry.keywordId,
    reasons: row?.opportunity?.reason ? [row.opportunity.reason] : ["Planned on your calendar."],
    score: row?.opportunity?.firstLookScore?.total ?? 0,
    difficulty: row?.difficulty ?? null,
    volume: row?.volume ?? null,
  };
}

/**
 * Read the pages the site already published, then fill the link pool from
 * its sitemap. Both best effort and both free; they are what the planner and
 * the writer read, not anything the keyword research needs.
 *
 * The wizard asks for the blog and says what it is for. Until 2026-09-06
 * nothing read it: the pages were only ever fetched by cron/site-pages, one
 * workspace a night, so on day one `site_pages` was empty and nothing in the
 * product knew what the customer had already published. A plain GET per page
 * and the checks in lib/seo/tech-audit.ts - no model, no DataForSEO - bounded
 * by ONBOARDING_CRAWL, and `assessExistingPages` never throws.
 *
 * Then the link pool: detectLinks reads the sitemap and the blog root (two
 * fetches, no API cost) into link_targets, which is the pool generateArticle
 * offers the writer. Measured on 2026-09-06 before it ran here: 0 internal
 * links on a first draft with 28 sitemap posts.
 */
async function readExistingPages(supabase: SupabaseClient, workspaceId: string, domain: string | null, emit: Emit, ranked?: RankedKeyword[]): Promise<void> {
  emit({ phase: "pages", status: "active" });
  // Turned away by the whole site, in the crawl or by its pages just now. A
  // Shopify store behind its own bot wall, which no night will change and
  // connecting the store gets past (lib/shopify/bot-wall.ts), is told so
  // instead, and the run screen offers the connection.
  const turnedAway = async (site: string, detail: string) => {
    if (await looksLikeShopify(site)) {
      emit({
        phase: "pages",
        status: "skipped",
        cause: "shopify_wall",
        detail: "Your store turns automated readers away, so we could not read its pages. Connect your Shopify store and we read them through Shopify instead.",
      });
    } else {
      emit({ phase: "pages", status: "skipped", detail });
    }
  };
  if (domain && refusing(`https://${domain}/`)) {
    // More requests into a ban only extend it. The nightly pass reads the
    // pages when the host is not counting.
    await turnedAway(domain, refusalLine(refusalKind(`https://${domain}/`)));
  } else if (!domain) {
    emit({ phase: "pages", status: "skipped", detail: "No domain to read pages from." });
  } else {
    const startedAt = Date.now();
    try {
      // The whole phase under one deadline (PAGES_PHASE_MS). The run waits
      // for this phase before it plans, and nothing else ends a read that
      // stops answering: the row stayed "running" on "Check your existing
      // pages" until somebody closed it.
      const pages = await timed("pages", () => within(AbortSignal.timeout(PAGES_PHASE_MS), "the read of your pages", () => assessExistingPages(supabase, workspaceId, domain, { ranked })));
      console.log(`[onboarding] pages: ${pages.status} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s - ${pages.detail}`);
      if (pages.status === "skipped" && refusing(`https://${domain}/`)) await turnedAway(domain, pages.detail);
      else emit({ phase: "pages", status: pages.status, detail: pages.detail });
    } catch (err) {
      if (!isOutOfTime(err)) throw err;
      console.warn(`[onboarding] pages: not finished in ${PAGES_PHASE_MS / 1000}s; skipped`);
      emit({ phase: "pages", status: "skipped", detail: "Reading your pages took too long, so this run went on without them. The nightly crawl picks them up." });
    }
  }
  if (!domain) return;
  try {
    const pool = await timed("link_pool", () => within(AbortSignal.timeout(LINK_POOL_MS), "the link pool", () => detectLinks(supabase, workspaceId)));
    if (pool.added > 0) console.log(`[onboarding] link pool: ${pool.added} page(s) from the site's own sources`);
  } catch (err) {
    console.warn("[onboarding] link pool detection failed:", message(err));
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

/**
 * One `keywords_for_keywords` task for every draft this run will write.
 *
 * The seeds are the first draft's term plus the plan, capped at what actually
 * gets written now: the inline draft. Anything past that
 * is written by `cron/generate` days later, by which time a list bought today
 * would be stale as well as unpaid-for.
 *
 * Never throws. An empty map means every draft buys its own lookup, which is
 * what all of them did before this existed.
 */
async function fetchWeeksRelatedKeywords(
  workspace: Workspace,
  firstTerm: string,
  plan: PlannedEntry[],
): Promise<Map<string, RelatedKeyword[]>> {
  if (!hasDataForSEOCredentials()) return new Map();
  const terms: string[] = [];
  for (const term of [firstTerm, ...plan.map((p) => p.term)]) {
    if (term && !terms.includes(term)) terms.push(term);
    // One draft is written now; the plan's other entries buy their own when
    // cron/generate writes them, days later, when today's list would be stale.
    if (terms.length >= 1) break;
  }
  if (!terms.length) return new Map();
  const loc = getLocale(workspace.language ?? "en");
  try {
    return await fetchRelatedKeywordsBatch(terms, {
      languageCode: loc.languageCode,
      locationCode: workspace.location_code ?? loc.locationCode,
    });
  } catch (err) {
    console.warn("[onboarding] shared related-keyword lookup failed:", message(err));
    return new Map();
  }
}
