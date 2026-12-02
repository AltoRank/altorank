import type { Metadata } from "next";
import { ANALYTICS_DESCRIPTIONS, INTEGRATION_DESCRIPTIONS } from "@/lib/cms/integration-descriptions";
import Link from "next/link";
import { getIntegrations } from "@/lib/queries/integrations";
import { getWorkspaces } from "@/lib/queries/workspaces";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { PageHead, StatusPill, Button, Icons, DotSep } from "@/components/ui";
import { ConnectActions } from "@/components/dashboard/connect-actions";
import { IntegrationIcon } from "@/components/dashboard/integration-icon";
import { GoogleConnectButton } from "@/components/dashboard/google-connect-button";
import { BingConnectButton } from "@/components/dashboard/bing-connect-button";
import { CmsConnectionActions } from "./cms-connection-actions";
import { RequestIntegrationButton } from "@/components/dashboard/request-integration-button";
import { cmsTileAction, REQUESTABLE_PLATFORMS, UNIMPLEMENTED_INTEGRATIONS } from "@/lib/cms/connectable";
import { OtherPlatformRequest } from "@/components/dashboard/other-platform-request";
import { HowItWorks } from "@/components/dashboard/how-it-works";
import { integrationsExplainer } from "@/lib/explainers";
import type { PublishingCadence } from "@/lib/types";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Integrations" };

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The integrations that have a real OAuth flow.
const GOOGLE_INTEGRATIONS = new Set(["gsc", "ga4"]);

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; success?: string; connect?: string }>;
}) {
  // The OAuth callback and the initiate route both redirect back here with
  // ?error= or ?success=. Nothing rendered them, so a failed connection looked
  // identical to never having clicked: the user landed on an unchanged page.
  // ?connect=<cms> opens the connection dialog on that platform: a form for a
  // platform this site is connected to (Reconnect) or one in CONNECTABLE_CMS,
  // the Request button for anything else.
  const { error: oauthError, success: oauthSuccess, connect } = await searchParams;
  const [integrations, workspaces] = await Promise.all([
    getIntegrations(),
    getWorkspaces(),
  ]);

  // Everything below is about the site the switcher is on, like every other
  // section. Read across all workspaces, a tile said "Connected" because some
  // other client's Search Console was wired up, and Auto-publish counted
  // cadences belonging to sites not on screen.
  const supabase = await createClient();
  const scopeId = await getScopedWorkspaceId();
  const wsIds = scopeId ? [scopeId] : [];
  const { data: cadencesData } = wsIds.length > 0
    ? await supabase
        .from("publishing_cadences")
        .select("*")
        .in("workspace_id", wsIds)
    : { data: [] };
  const cadences = (cadencesData ?? []) as PublishingCadence[];
  const enabledCadences = cadences.filter((c) => c.enabled);

  // Which integrations this workspace has connected. Tokens live per
  // workspace in `workspace_integrations`, so the label has to be per
  // workspace too.
  const { data: connectedRows } = wsIds.length > 0
    ? await supabase
        .from("workspace_integrations")
        .select("id, integration_id, publish_mode")
        .in("workspace_id", wsIds)
    : { data: [] };
  const connectedIds = new Set((connectedRows ?? []).map((r) => r.integration_id as string));
  // The workspace_integrations row id, so a connected tile can test or remove
  // the connection rather than only offer to make it again.
  const connectionRowIds = new Map(
    (connectedRows ?? []).map((r) => [r.integration_id as string, r.id as string]),
  );
  // Which connections save drafts, so the tile says what pressing Publish
  // does through it rather than a bare "Connected".
  const draftIds = new Set(
    (connectedRows ?? [])
      .filter((r) => r.publish_mode === "draft")
      .map((r) => r.integration_id as string),
  );

  // What the page shows. Rows with no implementation anywhere (Slack, Zapier,
  // Ahrefs) are hidden, not deleted: the table is left alone.
  const shown = integrations.filter((i) => !UNIMPLEMENTED_INTEGRATIONS.has(i.id));
  const byId = new Map(shown.map((i) => [i.id, i]));
  const isOwnFlow = (id: string) => GOOGLE_INTEGRATIONS.has(id) || id === "bing";
  // Works today: the analytics connections with their own OAuth flow, and any
  // publishing platform this site is connected to or that has a verified
  // connector. Everything else is a request.
  const ready = shown.filter(
    (i) => isOwnFlow(i.id) || (i.tag === "CMS" && cmsTileAction(i.id, connectionRowIds.has(i.id)) !== "request"),
  );
  const readyIds = new Set(ready.map((i) => i.id));
  const requestable = REQUESTABLE_PLATFORMS.filter((id) => byId.has(id) && !readyIds.has(id)).map(
    (id) => byId.get(id)!,
  );

  return (
    <>
      <PageHead
        title="Integrations"
        subtitle={<><span>Publishing connectors are set up on request for now.</span><DotSep /><Link href="/connect/google" className="text-accent-ink underline decoration-line underline-offset-[3px]">See every site this Google account can read</Link></>}
        actions={
          <>
            {/* integrationsExplainer shipped complete and mounted nowhere; its
                own file names this slot as where it belongs. It is the only
                place that states what each connection pattern can and cannot
                do once an article reaches the site. */}
            <HowItWorks explainer={integrationsExplainer} />
            <ConnectActions
              workspaces={workspaces}
              integrations={integrations}
              initialCmsType={connect}
              connectedIds={[...connectionRowIds.keys()]}
            />
          </>
        }
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll">
        {oauthError && (
          <div className="mb-5 rounded-[10px] border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
            <strong className="font-semibold">Connection failed.</strong>{" "}
            {oauthError === "google_oauth_not_configured"
              ? "Google OAuth is not configured on this deployment. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI."
              : oauthError.replace(/_/g, " ")}
          </div>
        )}
        {oauthSuccess && (
          <div className="mb-5 rounded-[10px] border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800">
            <strong className="font-semibold">Connected.</strong> Analytics will
            start flowing on the next scheduled sync.
          </div>
        )}

        <section className="mb-7" data-testid="integrations-ready">
          <h2 className="text-[13px] font-mono uppercase tracking-[0.08em] text-ink-3 mb-3">Works today</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {ready.map((i) => (
              <div key={i.id} className="border border-line rounded-[10px] p-4 bg-bg flex flex-col" data-testid={`integration-tile-${i.id}`}>
                <div className="flex items-center gap-2.5">
                  <IntegrationIcon id={i.id} name={i.name} />
                  <div className="flex-1 font-semibold text-sm">{i.name}</div>
                  <StatusPill
                    status={connectedIds.has(i.id) ? "on" : "setup"}
                    label={
                      connectedIds.has(i.id)
                        ? draftIds.has(i.id) ? "Connected · drafts" : "Connected"
                        : "Not connected"
                    }
                  />
                </div>
                {/*
                  One sentence. The code's description wins over the row's:
                  the seeded copy advertised features no adapter sends;
                  migration 065 rewrites it, and this makes an install that
                  has not run 065 yet tell the truth too.
                */}
                <p className="text-[12.5px] text-ink-2 my-2.5 leading-[1.5] flex-1">
                  {INTEGRATION_DESCRIPTIONS[i.id] ?? ANALYTICS_DESCRIPTIONS[i.id] ?? i.description}
                </p>
                {GOOGLE_INTEGRATIONS.has(i.id) ? (
                  <GoogleConnectButton
                    integrationId={i.id as "gsc" | "ga4"}
                    connected={connectedIds.has(i.id)}
                  />
                ) : i.id === "bing" ? (
                  <BingConnectButton connected={connectedIds.has(i.id)} />
                ) : connectionRowIds.has(i.id) ? (
                  <CmsConnectionActions
                    integrationId={i.id}
                    workspaceIntegrationId={connectionRowIds.get(i.id)!}
                    name={i.name}
                  />
                ) : (
                  <Link href={`/connect?connect=${i.id}`} className="block">
                    <Button size="sm" className="w-full justify-center">
                      Connect
                    </Button>
                  </Link>
                )}
              </div>
            ))}
            <div className="border border-line rounded-[10px] p-4 bg-bg flex flex-col">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[7px] bg-accent text-white grid place-items-center">
                  <Icons.calendar size={15} />
                </div>
                <div className="flex-1 font-semibold text-sm">Auto-publish</div>
                <StatusPill
                  status={enabledCadences.length > 0 ? "on" : "setup"}
                  label={enabledCadences.length > 0 ? `${enabledCadences.length} active` : "Not configured"}
                />
              </div>
              <p className="text-[12.5px] text-ink-2 my-2.5 leading-[1.5] flex-1">
                {enabledCadences.length > 0
                  ? enabledCadences.map((c) => {
                      const days = c.days_of_week.map((d) => DAY_SHORT[d]).join(", ");
                      return `${days} at ${c.publish_time.slice(0, 5)}`;
                    }).join(" · ")
                  : "A recurring publishing schedule for this site"}
              </p>
              {workspaces.length > 0 ? (
                <Link href={scopeId ? `/workspaces/${scopeId}` : "/workspaces"}>
                  <Button size="sm" variant="ghost" className="w-full justify-center">
                    Configure
                  </Button>
                </Link>
              ) : (
                <Button size="sm" disabled className="w-full justify-center">
                  Configure
                </Button>
              )}
            </div>
          </div>
        </section>

        {requestable.length > 0 && (
          <section className="mb-7" data-onboarding="connect-cms" data-testid="integrations-requestable">
            <h2 className="text-[13px] font-mono uppercase tracking-[0.08em] text-ink-3 mb-1">Publishing platforms</h2>
            <p className="text-[12.5px] text-ink-3 mb-3">
              We set these up with you. Request yours and we reply by email; until then every draft copies out as Markdown or HTML.
            </p>
            {/* No adapter has been checked on a live site yet, so each row
                asks instead of offering a form, and tells us which connector
                to finish first. lib/cms/connectable.ts is the switch. */}
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {requestable.map((i) => (
                <li
                  key={i.id}
                  className="flex items-center gap-2.5 border border-line rounded-[10px] px-3 py-2 bg-bg"
                  data-testid={`integration-request-${i.id}`}
                >
                  <IntegrationIcon id={i.id} name={i.name} />
                  <span className="flex-1 font-semibold text-sm truncate">{i.name}</span>
                  <RequestIntegrationButton integrationId={i.id} integrationName={i.name} label="Request" className="justify-center shrink-0" />
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="border border-line rounded-[10px] p-4 bg-bg max-w-[640px]" data-testid="integrations-other">
          <h2 className="font-semibold text-sm mb-1">Other platform? Tell us</h2>
          <p className="text-[12.5px] text-ink-3 mb-3">A headless CMS, a site builder, something in-house: name it and we will get back to you.</p>
          <OtherPlatformRequest />
        </section>
      </div>
    </>
  );
}
