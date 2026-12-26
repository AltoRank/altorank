import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { readUnsubscribed } from "@/lib/email/preferences";
import { wantsCategory } from "@/lib/email/categories";
import { getSimulation } from "@/lib/dev/simulation";
import { loadFirstLookReport } from "@/lib/onboarding/first-look-report";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getScopedWorkspaceId, openSitesOutside } from "@/lib/workspace-scope";
import Link from "next/link";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { FreePreviewProvider } from "@/components/onboarding/free-preview";
import { OnboardingWizard } from "@/components/onboarding/wizard";
import type { BusinessProfile } from "@/lib/onboarding/business-profile";
import { FREE_TIER_PACE } from "@/lib/content/pace";
import { requireAuth } from "@/lib/auth/require-auth";
import { getRequestQuota } from "@/lib/queries/quota";
import { latestRun } from "@/lib/onboarding/run-store";
import { heldTopics } from "@/lib/onboarding/plan";
import { trialGateState } from "@/lib/billing/trial";
import { loadFirstArticle } from "@/lib/onboarding/first-article";
import { canSpend } from "@/lib/billing/spend-gate";
import { PRE_TRIAL_DRAFTS } from "@/lib/billing/trial-hold";
import { OPEN_SETUP, type PreTrialSetup } from "@/lib/onboarding/setup-retry";
import { TrackStep } from "@/components/onboarding/track-step";
import { topicChoiceOn } from "@/lib/onboarding/topic-choice";
import { fullArticleOn, readFirstArticleBody } from "@/lib/onboarding/first-article-body";
import { trialOfferFacts } from "@/lib/billing/trial-offer";
import { soloOnSale, stripeTaxEnabled } from "@/lib/stripe";
import { FIRST_SITE_PATH } from "@/lib/workspaces/first-site";
import { loadToolOpening } from "@/lib/onboarding/tool-result";
import { returningToGate } from "@/lib/onboarding/gate-visits";

export const metadata: Metadata = { title: "Set up your site" };

// Reading the site and asking a model about it happens inside a server action
// from this page; give it room.
export const maxDuration = 120;

/**
 * The wizard, for the scoped workspace.
 *
 * Scoped like every other page: the workspace comes from the switcher, not from
 * a query parameter, so a person with two sites sets up the one they are
 * looking at. A saved profile and site details are handed back in so
 * reopening the wizard edits rather than re-proposes. Article settings are
 * not asked here since 2026-09-11: they live in Settings with their defaults.
 */
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status } = await searchParams;
  const scopeId = await getScopedWorkspaceId();
  // No site at all: the domain question signup would have asked, not the
  // empty Sites table (app/(setup)/onboarding/site).
  if (!scopeId) redirect(FIRST_SITE_PATH);

  const supabase = await createClient();
  // What the account may actually have written before it needs a plan. The
  // wizard promises a thirty-day plan; on the free tier only the first week of
  // it can be written, and until now nothing said so (P1-A1). Null when
  // unmetered, and then there is nothing to qualify.
  //
  // Asked of the account that owns the site in view, the same one the
  // dashboard layout asks about, and not of `requireAuth`'s membership: with
  // no scope cookie that is the person's oldest membership, while the scoped
  // site falls back to their oldest site, and for someone in two accounts the
  // two pages answered the gate for different accounts.
  const authRead = requireAuth(undefined, { workspaceId: scopeId });
  const workspaceRead = supabase
    .from("workspaces")
    .select("id, account_id, domain, business_profile, sitemap_url, blog_root_url, example_article_urls, auto_generate_weekly_limit, auto_approve, onboarded_at, onboarding_skipped_at")
    .eq("id", scopeId)
    .single();
  const quotaRead = Promise.all([workspaceRead, authRead]).then(([{ data: ws }, { user }]) =>
    ws ? getRequestQuota(ws.account_id as string, user.email ?? null) : null,
  );
  const simulation = await getSimulation();
  const [{ data: workspace }, quotaOrNull, run, auth] = await Promise.all([
    workspaceRead,
    quotaRead,
    // The run in progress, or the one just finished, so a reload lands on
    // the run screen rather than on step 1. Same read /api/onboard/state
    // serves the polling; through the user's client, so RLS decides.
    latestRun(supabase, scopeId),
    authRead,
  ]);
  if (!workspace || !quotaOrNull) redirect("/workspaces");
  const quota = quotaOrNull;

  // The same trial state as the dashboard. Bypassed addresses can still
  // inspect the original gate without being restricted on other pages.
  const gate = trialGateState(quota, auth.user.email ?? null, { simulated: simulation?.gate === true });
  const freePreview = gate === "gated" && freePreviewEnabled();
  const preTrial = gate !== "open";

  // The workspace's first article, as its shape only. A fact about the site,
  // not about the latest run: read whenever the card could be on screen,
  // including at the end of a run in progress, which refreshes the page for it.
  //
  // Beside it, what the screen may offer when there is no article: setup
  // again only if the spend gate would start it (the same question
  // /api/onboard/start asks), and whether the one pre-trial article was
  // attempted - a first draft that failed after its research was bought
  // keeps its claim, and the screen offered a "Run setup again" the server
  // refused every time (round-5 review).
  const [firstArticle, otherSites, preTrialSetup, draftEmails] = preTrial
    ? await Promise.all([
        loadFirstArticle(supabase, workspace.id, workspace.domain),
        // A person who also belongs to an account the gate lets them into is
        // offered its sites here, beside signing out.
        openSitesOutside(workspace.account_id as string),
        Promise.all([
          canSpend(supabase, workspace.account_id as string, {
            userEmail: auth.user.email ?? undefined,
            workspaceId: workspace.id as string,
            action: "setup",
          }),
          // What a trial could plan from, for the offer after a setup that
          // failed. Unread counts as none: the offer is then left out.
          supabase
            .from("keywords")
            .select("id")
            .eq("workspace_id", workspace.id)
            .is("plan_excluded_at", null)
            .limit(1),
        ]).then(([gate, topics]): PreTrialSetup => ({
          setupAllowed: gate.allowed,
          firstAttempted: quota.used >= PRE_TRIAL_DRAFTS,
          hasTopics: (topics.data?.length ?? 0) > 0,
        })),
        // A refresh can happen while a run is in progress, even after the
        // profile is saved. Check the owner's settings alongside that run.
        auth.role === "owner" && auth.user.email
          ? readUnsubscribed(createServiceClient(), auth.user.email)
              .then((prefs) => wantsCategory(prefs, "drafts"))
              .catch(() => null)
          : undefined,
      ])
    : [null, [], OPEN_SETUP, undefined];

  // What the gate screen shows behind its lock: the month this account
  // already had planned for it, and the analysis already run on its site.
  // Both are read only when the gate is the screen being rendered - there is
  // no point paying for them on the way into the wizard.
  const gateShown = Boolean(workspace.onboarded_at || workspace.onboarding_skipped_at) && preTrial;
  const [gatePlan, gateReport] = gateShown
    ? await Promise.all([
        supabase
          .from("calendar_entries")
          .select("keyword, scheduled_date, keywords(opportunity)")
          .eq("workspace_id", workspace.id)
          .order("scheduled_date", { ascending: true })
          .limit(30)
          .then(({ data }) =>
            (data ?? [])
              .filter((r) => r.keyword && r.scheduled_date)
              .map((r) => ({ term: r.keyword as string, date: r.scheduled_date as string, brief: ((Array.isArray(r.keywords) ? r.keywords[0] : r.keywords) as {opportunity?: import("@/lib/keyword-research/opportunity").Opportunity} | null)?.opportunity })),
          ),
        loadFirstLookReport(supabase, workspace.id).catch(() => null),
      ])
    : [[], null];
  // The free tool this signup came from, for the two waiting screens only: a
  // finished setup has its article to show.
  const waiting = run.run?.status === "running" || !(workspace.onboarded_at || workspace.onboarding_skipped_at);
  const toolOpening = waiting ? await loadToolOpening(createServiceClient(), workspace.account_id as string) : null;
  // The switch on, for the owner, and the article already written: its text
  // is read here, through the same checks the reader's route makes, so a
  // reload shows it at once instead of an empty "Being written..." for half
  // a second before the page jumps 3,000px (recorded 2026-10-12).
  const fullArticle = preTrial && fullArticleOn() && auth.role === "owner";
  const initialHtml =
    fullArticle && firstArticle?.article?.state === "written"
      ? await readFirstArticleBody(supabase, auth.user.id, workspace.id)
          .then((body) => (body.ok && body.done ? body.html : null))
          .catch(() => null)
      : null;
  // What the trial would open, beside the locked month: read only on the gate.
  const gateHeld = gateShown && gatePlan.length
    ? await heldTopics(supabase, workspace.id, workspace.auto_generate_weekly_limit ?? FREE_TIER_PACE, gatePlan.map((p) => p.date)).catch(() => null)
    : null;
  // A return to the gate: a visit recorded 12 hours ago or more, read by the
  // server for this site (read through the person's client above) from the
  // service-only gate_visits. A checkout just cancelled says so instead.
  // Either opens the gate on its return screen, when there is a written
  // article to come back to (components/onboarding/first-look-gate.tsx).
  const welcome = !gateShown
    ? null
    : status === "cancelled"
      ? ("cancelled" as const)
      : (await returningToGate(createServiceClient(), workspace.id as string))
        ? ("returning" as const)
        : null;
  // The return screen carries the cancellation in its first line; without
  // an article to come back to, the plain notice says it.
  const welcomeShown = welcome !== null && firstArticle?.article?.state === "written";

  return (
    <>
    {status === "cancelled" && <TrackStep step="checkout_cancelled" workspaceId={workspace.id as string} />}
    {status === "cancelled" && !welcomeShown && <p role="status" className="p-4 text-center text-sm">Checkout was cancelled. Nothing was charged{firstArticle?.article || firstArticle?.writing ? ", and your first article and plan are saved" : ""}. {freePreview ? "You can keep exploring for free." : "Start the trial below whenever you are ready."}</p>}
    {freePreview && Boolean(workspace.business_profile) && (
      <Link href="/dashboard" className="block p-3 text-center text-sm font-medium text-accent-ink underline underline-offset-2">
        Explore my workspace
      </Link>
    )}
    <FreePreviewProvider enabled={freePreview}>
    <OnboardingWizard
      draftEmails={draftEmails}
      // The first run of an account before its trial is the one that asks.
      topicPick={preTrial && !firstArticle?.article && topicChoiceOn() && (auth.role === "owner" || auth.role === "admin")}
      canBuy={auth.role === "owner"}
      workspaceId={workspace.id}
      userId={auth.user.id}
      userEmail={auth.user.email ?? undefined}
      userProfileName={typeof auth.user.user_metadata.name === "string" ? auth.user.user_metadata.name : undefined}
      domain={workspace.domain ?? ""}
      // The same fallback the planner uses (app/actions/plan.ts) and the
      // same default the column carries since migration 042. This said 1,
      // seven times lower, so a null column made the wizard promise "1
      // article a week" for a site the planner would schedule seven for.
      weeklyLimit={workspace.auto_generate_weekly_limit ?? FREE_TIER_PACE}
      freeDrafts={quota.reason === "no-plan" ? Math.max(0, quota.remaining ?? 0) : null}
      // `simulation.gate` is dev-only and forces this on too, through the
      // same trialGateState the dashboard redirects on: a dev install has no
      // Stripe key, so the real quota says "self-host" and the screen the
      // redirect exists to show would never appear without it.
      trialEligible={preTrial}
      firstArticle={firstArticle?.article ?? null}
      firstArticleWriting={firstArticle?.writing ?? false}
      // The switch, and only for the owner: the reader's route checks both
      // again, and the article, before it hands over a word.
      fullArticle={fullArticle}
      initialHtml={initialHtml}
      preTrialSetup={preTrialSetup}
      initialProfile={(workspace.business_profile as BusinessProfile | null) ?? null}
      initialSite={{
        sitemapUrl: workspace.sitemap_url ?? "",
        blogRootUrl: workspace.blog_root_url ?? "",
        exampleArticleUrls: (workspace.example_article_urls as string[] | null) ?? [],
      }}
      welcome={welcome}
      // Already through setup once. The dashboard gate sends such a person
      // here for the card, and without this they would be handed the wizard
      // from its first screen - and "Finish" at the end of it starts a whole
      // new run: another site read, another keyword spend, a profile
      // overwritten with whatever the model proposes today.
      alreadyOnboarded={Boolean(workspace.onboarded_at || workspace.onboarding_skipped_at)}
      gatePlan={gatePlan}
      gateHeld={gateHeld}
      gateReport={gateReport}
      initialRun={run}
      toolOpening={toolOpening}
      otherSites={otherSites}
      // When a trial started now would end, on the server's clock, and
      // whether checkout adds VAT: the two facts the price box states.
      offer={trialOfferFacts(new Date(), stripeTaxEnabled, workspace.auto_generate_weekly_limit ?? FREE_TIER_PACE, soloOnSale())}
      // The run starts as soon as the site read lands, with what was read
      // shown beside it (components/onboarding/what-we-understood.tsx). On
      // unless ONBOARDING_AUTOSTART=0 puts the check screen back first.
      autoStart={simulation?.autostart ?? process.env.ONBOARDING_AUTOSTART !== "0"}
    />
    </FreePreviewProvider>
    </>
  );
}
