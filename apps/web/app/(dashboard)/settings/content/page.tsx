import type { Metadata } from "next";
import { Fold } from "@/components/onboarding/fold";
import { HowItWorks } from "@/components/dashboard/how-it-works";
import { OutputForm } from "@/components/settings/output-form";
import { KeywordPromptForm } from "@/components/settings/keyword-prompt-form";
import { SiteForm } from "@/components/settings/site-form";
import { GenerationPaceForm } from "@/components/dashboard/generation-pace-form";
import { AutoApproveForm } from "@/components/dashboard/auto-approve-form";
import { PublishingCadenceForm } from "@/components/dashboard/publishing-cadence-form";
import { RefreshSettingsForm } from "@/components/dashboard/refresh-settings-form";
import { contentSettingsExplainer } from "@/lib/explainers";
import { getWorkspaceSettings } from "@/lib/settings/workspace-settings";
import { getWorkspace } from "@/lib/queries/workspaces";
import { getPublishingCadence } from "@/lib/queries/schedule";
import { getQuota, needsPlanToShip, SCHEDULED_REWRITES_NEED_PLAN } from "@/lib/billing/quota";
import { maxAllowedPace } from "@/lib/plan/pace-options";
import { getDestinations } from "@/lib/publishing/destinations";
import { createClient } from "@/lib/supabase/server";
import { TONE_LABELS, IMAGE_STYLE_LABELS } from "@/lib/onboarding/output-settings";
import { plural } from "@/lib/utils";
import { SettingsShell, NoWorkspaceCard, openSection } from "../settings-shell";

export const metadata: Metadata = { title: "Content settings" };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const dayList = (days: number[]) => days.map((d) => DAYS[d]).filter(Boolean).join(", ");

/**
 * Settings > Content: how drafts read, how many are written and who ships
 * them, what research looks for, scheduled rewrites, and where the blog
 * lives, for the site the switcher is on. Five tabs used to hold these; each
 * is now a section folded to one line of its current answer, so the page
 * opens short. An old tab's URL redirects here with `?open=` (next.config.ts).
 */
export default async function ContentSettingsPage({ searchParams }: { searchParams: Promise<{ open?: string | string[] }> }) {
  const [ws, open] = await Promise.all([getWorkspaceSettings(), openSection(searchParams)]);
  const workspace = ws ? await getWorkspace(ws.id) : null;

  if (!ws || !workspace) {
    return (
      <SettingsShell title="Content" scope={{ site: null }} subtitle="how articles are written and published">
        <NoWorkspaceCard />
      </SettingsShell>
    );
  }

  const supabase = await createClient();
  const [cadence, quota, destinations, needsPlan, { data: refresh }] = await Promise.all([
    getPublishingCadence(workspace.id),
    // The pace control says whether a setting reaches what the plan includes.
    getQuota(supabase, workspace.account_id),
    // Automatic publishing holds every draft in a workspace with nowhere to publish.
    getDestinations(supabase, workspace.id),
    // Scheduled rewrites are gated on a plan; the section says so before the click.
    needsPlanToShip(supabase, workspace.account_id),
    supabase.from("workspaces").select("refresh_enabled, refresh_days").eq("id", workspace.id).maybeSingle(),
  ]);

  const out = ws.output;
  const pace = workspace.auto_generate_weekly_limit ?? 0;
  const refreshDays = ((refresh?.refresh_days as number[] | null) ?? []).filter((d) => Number.isInteger(d));
  const refreshOn = Boolean(refresh?.refresh_enabled);

  const lines = {
    articles: [
      TONE_LABELS[out.tone],
      out.internalLinks ? plural(out.internalLinks, "internal link") : "no internal links",
      `${IMAGE_STYLE_LABELS[out.imageStyle]?.label ?? out.imageStyle} images`,
    ].join(" · "),
    publishing: [
      pace ? `up to ${pace} a week` : "writing paused",
      workspace.auto_approve ? "publish automatically" : "review each draft",
      cadence?.enabled && cadence.days_of_week.length ? `publishes ${dayList(cadence.days_of_week)}` : "no publishing schedule",
    ].join(" · "),
    keywords: ws.keywordPrompt.trim() ? ws.keywordPrompt.trim() : "No research brief: research starts from your audiences and competitors",
    improvements: refreshOn ? (refreshDays.length ? `On: ${dayList(refreshDays)}` : "On, but no day picked") : "Off",
    blog: [
      ws.site.sitemapUrl ? "sitemap set" : "no sitemap",
      ws.site.blogRootUrl ? ws.site.blogRootUrl.replace(/^https?:\/\//, "") : "no blog address",
      plural(ws.site.exampleArticleUrls.length, "example article"),
    ].join(" · "),
  };

  return (
    <SettingsShell
      title="Content"
      scope={{ site: ws.domain }}
      subtitle="how articles are written and published"
      actions={<HowItWorks explainer={contentSettingsExplainer} />}
    >
      <Fold id="articles" title="Articles" line={lines.articles} open={open === "articles"}>
        <OutputForm workspaceId={ws.id} initial={ws.output} bare />
      </Fold>

      <Fold id="publishing" title="Publishing" line={lines.publishing} open={open === "publishing"}>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <GenerationPaceForm
            workspaceId={workspace.id}
            current={workspace.auto_generate_weekly_limit ?? null}
            planIncluded={quota.limit}
            maxPace={maxAllowedPace(quota)}
          />
          <AutoApproveForm
            workspaceId={workspace.id}
            enabled={Boolean(workspace.auto_approve)}
            holdHours={workspace.auto_approve_hold_hours ?? 24}
            minSeo={workspace.auto_approve_min_seo ?? 70}
            setByName={null}
            hasCadence={Boolean(cadence?.enabled)}
            hasDestination={destinations.length > 0}
          />
          <PublishingCadenceForm workspaceId={workspace.id} cadence={cadence} />
        </div>
      </Fold>

      <Fold id="keywords" title="Keyword research" line={lines.keywords} open={open === "keywords"}>
        <KeywordPromptForm workspaceId={ws.id} initial={ws.keywordPrompt} bare />
      </Fold>

      <Fold id="improvements" title="Scheduled rewrites" line={lines.improvements} open={open === "improvements"}>
        <RefreshSettingsForm
          workspaceId={ws.id}
          domain={ws.domain || null}
          enabled={refreshOn}
          days={refreshDays}
          planMessage={needsPlan ? SCHEDULED_REWRITES_NEED_PLAN : null}
          bare
        />
      </Fold>

      <Fold id="blog" title="Blog" line={lines.blog} open={open === "blog"}>
        <SiteForm workspaceId={ws.id} domain={ws.domain} initial={ws.site} bare />
      </Fold>
    </SettingsShell>
  );
}
