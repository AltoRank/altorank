import type { Metadata } from "next";
import { SettingsShell, NoWorkspaceCard } from "../settings-shell";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { getWorkspace } from "@/lib/queries/workspaces";
import { getPublishingCadence } from "@/lib/queries/schedule";
import { getQuota } from "@/lib/billing/quota";
import { maxAllowedPace } from "@/lib/plan/pace-options";
import { getDestinations } from "@/lib/publishing/destinations";
import { createClient } from "@/lib/supabase/server";
import { GenerationPaceForm } from "@/components/dashboard/generation-pace-form";
import { AutoApproveForm } from "@/components/dashboard/auto-approve-form";
import { PublishingCadenceForm } from "@/components/dashboard/publishing-cadence-form";

export const metadata: Metadata = { title: "Publishing settings" };

/**
 * How much is written, who decides it ships, and when it goes out, for the
 * site the switcher is on.
 *
 * These three lived only on the Settings tab of /workspaces/<id>, a page
 * reached by clicking a row in the workspace list: the controls that decide
 * what the product does on its own were the hardest ones to find.
 */
export default async function PublishingSettingsPage() {
  const scopeId = await getScopedWorkspaceId();
  const workspace = scopeId ? await getWorkspace(scopeId) : null;

  if (!workspace) {
    return (
      <SettingsShell title="Publishing" subtitle={<span>how much is written, who approves it, and when it goes out</span>}>
        <NoWorkspaceCard />
      </SettingsShell>
    );
  }

  const supabase = await createClient();
  const [cadence, quota, destinations] = await Promise.all([
    getPublishingCadence(workspace.id),
    // For the pace control, which says whether a setting reaches the volume
    // the plan includes. Null limit when unmetered.
    getQuota(supabase, workspace.account_id),
    // Whether automatic publishing may be offered: the rule holds every draft
    // in a workspace with nowhere to publish.
    getDestinations(supabase, workspace.id),
  ]);

  return (
    <SettingsShell
      title="Publishing"
      subtitle={<span>{workspace.domain ? `${workspace.domain} · ` : ""}how much is written, who approves it, and when it goes out</span>}
    >
      <div className="grid items-start gap-5 lg:grid-cols-2">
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
    </SettingsShell>
  );
}
