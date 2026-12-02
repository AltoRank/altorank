import type { Metadata } from "next";
import { getAccount } from "@/lib/queries/account";
import { getAccountMembers, getPendingInvites } from "@/lib/queries/team";
import { SettingsForm } from "@/components/dashboard/settings-form";
import { PasswordForm } from "@/components/dashboard/password-form";
import { AttributionCard } from "@/components/dashboard/attribution-card";
import { Fold } from "@/components/onboarding/fold";
import { TeamSection } from "@/components/settings/team-section";
import { EmailSection } from "@/components/settings/email-section";
import { getMyEmailPreferences } from "@/app/actions/email-preferences";
import { createClient } from "@/lib/supabase/server";
import { getQuota } from "@/lib/billing/quota";
import { requireAuth } from "@/lib/auth/require-auth";
import { plural } from "@/lib/utils";
import { SettingsShell, openSection } from "../settings-shell";

export const metadata: Metadata = { title: "Account settings" };

/**
 * Settings > Account: everything that is the same on every site. The account
 * profile and white-label sign every site's reports; Team, Emails and
 * Password fold to one line each.
 */
export default async function AccountSettingsPage({ searchParams }: { searchParams: Promise<{ open?: string | string[] }> }) {
  const account = await getAccount();
  if (!account) return <div className="p-8 text-ink-3">No account found. Please sign in.</div>;

  const supabase = await createClient();
  const [quota, auth, members, invites, prefs, open] = await Promise.all([
    // White-label reads the real answer: branding is gated for the hosted free tier.
    getQuota(supabase, account.id),
    requireAuth(),
    getAccountMembers(),
    getPendingInvites(),
    getMyEmailPreferences(),
    openSection(searchParams),
  ]);
  const canEditAccount = auth.accountId === account.id && (auth.role === "owner" || auth.role === "admin");
  const emailLine = !prefs.email
    ? "No email address on this account"
    : prefs.unsubscribed.includes("all")
      ? "Every optional email is off"
      : prefs.unsubscribed.length
        ? `${plural(prefs.unsubscribed.length, "optional email")} off`
        : "Every optional email is on";

  return (
    <SettingsShell title="Account" scope="account" subtitle="the same on every site">
      <SettingsForm account={account} quotaReason={quota.reason} canEdit={canEditAccount} />

      <Fold
        id="team"
        title="Team"
        line={`${plural(members.length, "member")}${invites.length ? ` · ${invites.length} pending` : ""}`}
        open={open === "team"}
      >
        <TeamSection members={members} invites={invites} />
      </Fold>

      <Fold id="emails" title="Emails" line={emailLine} open={open === "emails"}>
        <EmailSection email={prefs.email} unsubscribed={prefs.unsubscribed} />
      </Fold>

      <Fold id="password" title="Password" line="Change the password you sign in with" open={open === "password"}>
        <PasswordForm />
      </Fold>

      {/* Where the account heard of us: answered once at the end of the
          wizard, read-only here until Change is pressed. */}
      <AttributionCard source={account.attribution_source ?? null} note={account.attribution_note ?? null} />
    </SettingsShell>
  );
}
