import type { Metadata } from "next";
import { BusinessForm } from "@/components/settings/business-form";
import { AudienceForm } from "@/components/settings/audience-form";
import { Fold } from "@/components/onboarding/fold";
import { SettingsShell, NoWorkspaceCard, openSection } from "./settings-shell";
import { getWorkspaceSettings } from "@/lib/settings/workspace-settings";
import { requireAuth } from "@/lib/auth/require-auth";
import { canAddWorkspace } from "@/lib/team/access";
import { DeleteWorkspaceCard } from "@/components/dashboard/delete-workspace-card";
import { deleteConfirmationText } from "@/lib/workspaces/delete";
import { plural } from "@/lib/utils";

export const metadata: Metadata = { title: "Business settings" };

/**
 * Settings > Business: what the site the switcher is on sells, to whom and
 * against whom. The account-level cards that used to share this page (account
 * profile, white-label, password, how you found us) are on Account.
 */
export default async function BusinessSettingsPage({ searchParams }: { searchParams: Promise<{ open?: string | string[] }> }) {
  const [ws, auth, open] = await Promise.all([getWorkspaceSettings(), requireAuth(), openSection(searchParams)]);
  const canDeleteSite = canAddWorkspace(auth.role);

  return (
    <SettingsShell title="Business" scope={{ site: ws?.domain ?? null }} subtitle="what it sells, to whom, and against whom">
      {!ws ? (
        <NoWorkspaceCard />
      ) : (
        <>
          <BusinessForm workspaceId={ws.id} domain={ws.domain} initial={ws.profile} />

          <Fold
            id="audience"
            title="Audience & Competitors"
            line={[
              plural(ws.profile.offerings?.length ?? 0, "offering"),
              plural(ws.profile.audiences.length, "audience"),
              plural(ws.profile.competitors.length, "competitor"),
            ].join(" · ")}
            open={open === "audience"}
          >
            <AudienceForm workspaceId={ws.id} initial={ws.profile} bare />
          </Fold>

          {/* Last. Owners and admins only (migration 072); the action refuses
              anyone else whatever this page renders. */}
          {canDeleteSite && (
            <div className="max-w-lg pt-2">
              <DeleteWorkspaceCard workspaceId={ws.id} confirmText={deleteConfirmationText({ domain: ws.domain, name: ws.name })} />
            </div>
          )}
        </>
      )}
    </SettingsShell>
  );
}
