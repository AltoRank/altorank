import type { Metadata } from "next";
import { Card } from "@/components/ui";
import { getAccount } from "@/lib/queries/account";
import { SettingsForm } from "@/components/dashboard/settings-form";
import { PasswordForm } from "@/components/dashboard/password-form";
import { BusinessForm } from "@/components/settings/business-form";
import { SettingsShell, NoWorkspaceCard } from "./settings-shell";
import { AttributionCard } from "@/components/dashboard/attribution-card";
import { createClient } from "@/lib/supabase/server";
import { getQuota } from "@/lib/billing/quota";
import { getWorkspaceSettings } from "@/lib/settings/workspace-settings";
import { requireAuth } from "@/lib/auth/require-auth";
import { canAddWorkspace } from "@/lib/team/access";
import { DeleteWorkspaceCard } from "@/components/dashboard/delete-workspace-card";
import { deleteConfirmationText } from "@/lib/workspaces/delete";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const account = await getAccount();

  if (!account) {
    return <div className="p-8 text-ink-3">No account found. Please sign in.</div>;
  }

  // The white-label panel used to state, in fixed text, that branding is not
  // gated on any plan. It is now, for the hosted free tier only, so the panel
  // has to read the real answer (2026-09-02).
  const supabase = await createClient();
  const [quota, ws, auth] = await Promise.all([getQuota(supabase, account.id), getWorkspaceSettings(), requireAuth()]);
  const canDeleteSite = canAddWorkspace(auth.role);
  const canEditAccount = auth.accountId === account.id && (auth.role === "owner" || auth.role === "admin");

  return (
    <SettingsShell
      title="Settings"
      subtitle={<span>{ws ? `${ws.domain} · ` : ""}business profile, account defaults, report branding and API access</span>}
    >
      {/* The site first, the account after: the wizard's first screen is the
          thing people come back to change, and it is about the workspace the
          switcher is on. */}
      {ws ? <BusinessForm workspaceId={ws.id} domain={ws.domain} initial={ws.profile} /> : <NoWorkspaceCard />}

      <SettingsForm account={account} quotaReason={quota.reason} canEdit={canEditAccount} />

      {/* Where the account heard of us (#79): answered once at the end of the
          wizard, changeable here. */}
      <AttributionCard source={account.attribution_source ?? null} note={account.attribution_note ?? null} />

      <Card title="Password">
        <PasswordForm />
      </Card>

      {/* Last, and about the site the switcher is on, not the account.
          Owners and admins only (migration 072); the action refuses anyone
          else whatever this page renders. */}
      {ws && canDeleteSite && (
        <div className="max-w-lg">
          <DeleteWorkspaceCard workspaceId={ws.id} confirmText={deleteConfirmationText({ domain: ws.domain, name: ws.name })} />
        </div>
      )}
    </SettingsShell>
  );
}
