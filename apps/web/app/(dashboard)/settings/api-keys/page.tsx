import type { Metadata } from "next";
import Link from "next/link";
import { ApiKeysPanel } from "@/components/dashboard/api-keys-panel";
import { ConnectAiToolsCard } from "@/components/settings/connect-ai-tools";
import { BlogApiCard } from "@/components/settings/blog-api-card";
import { Fold } from "@/components/onboarding/fold";
import { getApiKeys } from "@/lib/queries/api-keys";
import { getWorkspaces } from "@/lib/queries/workspaces";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { requireAuth } from "@/lib/auth/require-auth";
import { createClient } from "@/lib/supabase/server";
import { isSiteLimited, LIMITED_NO_KEYS } from "@/lib/team/access";
import { readMemberSites } from "@/lib/team/member-sites";
import { appUrlForDocs } from "@/lib/app-url";
import { plural } from "@/lib/utils";
import { SettingsShell } from "../settings-shell";

export const metadata: Metadata = { title: "Developers" };

/**
 * Settings > Developers, at the API keys URL so `?blog=` and the Agent API
 * page keep their addresses. Keys for agents and scripts (owners and admins
 * create and revoke; editors see that keys exist, the same split as Team),
 * the hosted MCP server, and the blog API for a Next.js site.
 */
export default async function DevelopersPage({
  searchParams,
}: {
  /** `?blog=<workspace id>` opens the create dialog on a blog key for that site. */
  searchParams: Promise<{ blog?: string }>;
}) {
  const { role, accountId, user } = await requireAuth();
  const canManage = role === "owner" || role === "admin";
  // A key reaches every site on the account, so a member limited to some
  // sites does not create one (app/actions/api-keys.ts refuses it too).
  const limited = canManage && isSiteLimited(await readMemberSites(await createClient(), accountId, user.id));
  const [keys, workspaces, params, scopeId] = await Promise.all([getApiKeys(), getWorkspaces(), searchParams, getScopedWorkspaceId()]);
  const sites = workspaces.filter((w) => w.account_id === accountId).map((w) => ({ id: w.id, domain: w.domain }));
  const active = keys.filter((k) => !k.revoked_at && (!k.expires_at || new Date(k.expires_at) > new Date()));
  const scoped = sites.find((s) => s.id === scopeId) ?? null;

  return (
    <SettingsShell
      title="Developers"
      scope="account"
      subtitle={
        <>
          {plural(active.length, "active key")} ·{" "}
          <Link href="/settings/api-keys/agent-api" className="underline underline-offset-2 hover:text-ink">
            How the Agent API works
          </Link>
        </>
      }
    >
      <ApiKeysPanel
        keys={keys}
        canManage={canManage}
        canCreate={canManage && !limited}
        createNote={limited ? LIMITED_NO_KEYS : undefined}
        sites={sites}
        startBlogKeyFor={typeof params.blog === "string" ? params.blog : undefined}
      />

      <ConnectAiToolsCard mcpUrl={`${appUrlForDocs()}/api/mcp`} />

      {scoped?.domain && (
        <Fold id="blog-api" title="Next.js blog API" line={`Show ${scoped.domain}'s published articles on a Next.js site`}>
          <BlogApiCard workspaceId={scoped.id} domain={scoped.domain} />
        </Fold>
      )}
    </SettingsShell>
  );
}
