"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button, Dialog } from "@/components/ui";
import { useOnboarding } from "@/components/onboarding/use-onboarding";
import { useWorkspace } from "@/components/dashboard/workspace-context";
import { connectIntegration, deriveBlogUrl, testIntegrationConfig } from "@/app/actions/integrations";
import {
  DEFAULT_PUBLISH_MODE,
  DRAFT_BEHAVIOUR,
  LIVE_BEHAVIOUR,
  TEST_PROVES,
  draftSupport,
  type PublishMode,
} from "@/lib/cms/publish-mode";
import type { Workspace, Integration, CMSConfig } from "@/lib/types";
import type { BlogUrlDerivation } from "@/lib/cms/blog-url";
import { pluginInstallUrl, PLUGIN_DOWNLOAD_PATH } from "@/lib/cms/wordpress-plugin-install";
import { normalizeSiteUrl } from "@/lib/cms/wordpress-site-url";
import { parseWebflowFieldMap } from "@/lib/cms/webflow-fields";
import { CONNECTOR_NOTES } from "@/lib/cms/connector-notes";
import { WebflowPicker } from "./connect-cms-webflow";
import { WixPicker } from "./connect-cms-wix";
import { WordPressFields } from "./connect-cms-wordpress";
import { shopifyCredentialsFromForm } from "./connect-cms-shopify";
import { RequestIntegrationButton } from "./request-integration-button";
import { canOpenConnectForm } from "@/lib/cms/connectable";
import posthog from "posthog-js";

type CMSType =
  | "wordpress"
  | "wordpress-plugin"
  | "shopify"
  | "magento"
  | "webflow"
  | "ghost"
  | "framer"
  | "wix"
  | "notion"
  | "hubspot"
  | "woocommerce"
  | "webhook"
  | "git";

export interface ConnectCmsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: Workspace[];
  integrations: Integration[];
  /** Open on this platform's tab. From `/connect?connect=<cms>`, or from a
   *  detection the editor already made. Anything unrecognised is ignored. */
  initialCmsType?: string | null;
  /**
   * Called after a connection is saved, before the dialog closes.
   *
   * Deliberately not a publish hook. Connecting is a settings action, and the
   * panel that opened this dialog promises nothing goes out on its own; the
   * caller refreshes so the Publish button appears, and the user presses it.
   */
  onConnected?: () => void;
  /**
   * Integration ids this workspace already has a connection for. Those keep
   * their credential form (Reconnect); every other platform gets the same
   * Request button its tile shows, unless it is in CONNECTABLE_CMS.
   */
  connectedIds?: readonly string[];
}

/**
 * The platforms this dialog can open a credential form for.
 *
 * This is not the same question as "which tile offers Connect" - that is
 * CONNECTABLE_CMS in lib/cms/connectable.ts, which holds only the connectors
 * that have been proven end to end. This list stays full
 * so that an existing connection can still be tested and reconnected; for a
 * platform with no connection and no place in CONNECTABLE_CMS the tab shows a
 * Request button instead of a form (see `requestOnly` below).
 *
 * CONNECTABLE_CMS must always be a subset of this; `connectable.test.ts`
 * enforces it, because a Connect button whose dialog refuses to open is worse
 * than no button.
 */
const CMS_TYPES: CMSType[] = [
  "wordpress", "wordpress-plugin", "shopify", "magento", "webflow", "ghost", "framer",
  "wix", "notion", "hubspot", "woocommerce", "webhook", "git",
];
export function isCmsType(value: unknown): value is CMSType {
  return typeof value === "string" && (CMS_TYPES as string[]).includes(value);
}

const inputClass =
  "px-3 py-2 rounded-lg border border-line bg-panel text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-accent transition-colors";

/**
 * The plugin's integration token: 32 random bytes as hex. Made in the browser
 * with the Web Crypto CSPRNG, shown once, and stored encrypted by the server
 * only after the plugin has answered a test call with it.
 */
export function generateIntegrationToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function siteHost(url: string): string | null {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.host : null;
  } catch {
    return null;
  }
}

function Field({
  name,
  label,
  type = "text",
  placeholder,
  required = true,
}: {
  name: string;
  label: string;
  type?: string;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-ink-2">{label}</span>
      <input
        name={name}
        type={type}
        required={required}
        placeholder={placeholder}
        className={inputClass}
      />
    </label>
  );
}

/**
 * The CMS credential form, as a dialog anyone can mount.
 *
 * It used to live inside ConnectActions, which meant the only way to reach it
 * was to land on /connect with ?connect=<cms> and have that page auto-open it.
 * The editor's "Connect a CMS" therefore navigated away from a half-edited
 * draft to open a dialog. Same form, same submit; the trigger is now the
 * caller's business.
 */
export function ConnectCmsDialog({
  open,
  onOpenChange,
  workspaces,
  integrations,
  initialCmsType,
  onConnected,
  connectedIds = [],
}: ConnectCmsDialogProps) {
  const initial = isCmsType(initialCmsType) ? initialCmsType : null;
  const [pending, setPending] = useState(false);
  const [cmsType, setCmsTypeRaw] = useState<CMSType>(initial ?? "wordpress");
  // "Send test" runs the live check on the values as typed, without saving.
  // Its verdict belongs to one platform's form, so switching tabs clears it.
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const setCmsType = (t: CMSType) => {
    setCmsTypeRaw(t);
    setTestResult(null);
  };
  const [detecting, setDetecting] = useState(false);
  const [derivation, setDerivation] = useState<BlogUrlDerivation | null>(null);
  // Draft by default. The option is per connection and travels with the
  // credentials, so it is chosen here and nowhere else.
  const [publishMode, setPublishMode] = useState<PublishMode>(DEFAULT_PUBLISH_MODE);
  // Notion's draft depends on a property the person names, so the refusal has
  // to update as they type rather than only on submit.
  const [notionStatusProperty, setNotionStatusProperty] = useState("");
  const onboarding = useOnboarding();

  // The plugin tab is the one form here with state of its own: the site URL
  // is read as it is typed (the install link points into that site's admin),
  // and the token is generated here rather than typed. A fresh token per
  // opening, so connecting a second site never reuses the first site's.
  const [pluginSiteUrl, setPluginSiteUrl] = useState("");
  const [pluginToken, setPluginToken] = useState(generateIntegrationToken);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPluginToken(generateIntegrationToken());
      setPluginSiteUrl("");
      setTokenCopied(false);
    }
  }

  // The dialog stays mounted while closed, so the opening tab has to follow
  // `initialCmsType` rather than only the first render: a caller that opens it
  // for Webflow and later for a webhook gets the tab it asked for both times.
  // Adjusted during render rather than in an effect — React re-renders before
  // painting, so the wrong tab is never shown, and there is no second pass.
  const [lastInitial, setLastInitial] = useState(initial);
  if (initial && initial !== lastInitial) {
    setLastInitial(initial);
    setCmsType(initial);
  }

  // Find the integration row matching the selected CMS type
  const cmsIntegrations = integrations.filter((i) => i.tag === "CMS");

  // The connection binds to the site the switcher is on, not to a choice made
  // here. This form used to carry its own workspace <select>, which could
  // hand a client's WordPress credentials to a workspace the rest of the
  // screen was not showing. `workspaces` stays as the fallback for the first
  // render, before the provider has an active row.
  const { active } = useWorkspace();
  const target = active ?? workspaces[0] ?? null;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setTestResult(null);
    try {
      const fd = new FormData(e.currentTarget);
      const workspaceId = fd.get("workspace_id") as string;

      // The field is no longer a `required` <select>, so nothing in the
      // browser stops a submit when there is no workspace to bind to.
      if (!workspaceId) {
        throw new Error("Add a workspace before connecting a CMS to it.");
      }

      /**
       * Find the integrations row for this platform.
       *
       * This used to fall back to cmsIntegrations[0] when nothing matched,
       * which does not fail - publishArticleCore resolves the adapter from
       * config.type, so it would publish correctly - it just files the
       * connection under the wrong platform and names that one back at you
       * forever. A missing row is a seeding bug, so say so instead.
       */
      // Exact id first: "WordPress plugin" also contains "wordpress", and
      // the server refuses a row filed under a platform the config is not.
      const match =
        cmsIntegrations.find((i) => i.id === cmsType) ??
        cmsIntegrations.find((i) => i.name.toLowerCase().includes(cmsType));
      if (!match) {
        throw new Error(
          `No integration is registered for "${cmsType}". This is a setup problem, not something you did.`,
        );
      }
      const integrationId = match.id;

      const config = buildConfig(cmsType, fd);
      assertPickersDone(config);

      // The same check the server runs, here so the refusal is a sentence in
      // the dialog rather than a toast after a round trip - and so a platform
      // that cannot save drafts is never connected as if it could.
      if (publishMode === "draft") {
        const support = draftSupport(config);
        if (!support.ok) throw new Error(support.reason);
      }

      const saved = await connectIntegration(workspaceId, integrationId, config, publishMode);
      if (!saved.ok) {
        // Beside the form, not in a toast: it says what to change, and has to
        // stay readable while the person changes it.
        setTestResult({ ok: false, message: saved.error });
        return;
      }
      posthog.capture("cms_connected", {
        workspace_id: workspaceId,
        cms_type: config.type,
        publish_mode: publishMode,
      });
      if (config.type === "shopify" && config.clientSecret) {
        // The secret is stored encrypted and never read back into a form;
        // this is the one acknowledgement the person gets that it went in.
        toast.success("Shopify connected. Client secret saved; it will not be shown again.");
      } else {
        toast.success(`${tabLabel(cmsType)} connected.`, saved.data.note ? { description: saved.data.note, duration: 12_000 } : undefined);
      }
      onOpenChange(false);
      onboarding?.completeStep("connect-cms");
      onConnected?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to connect CMS");
    } finally {
      setPending(false);
    }
  }

  /**
   * The live test, before Save.
   *
   * connectIntegration already refuses to store a connection that fails its
   * test, but finding out should not take saving one. This runs the same test on the same
   * built config and leaves the vendor's exact words on screen. Nothing is
   * persisted; a passing test still needs Connect.
   */
  async function handleSendTest() {
    const form = document.getElementById("cms-connect-form") as HTMLFormElement | null;
    if (!form) return;
    // Empty required fields are a browser message, not a vendor round trip.
    if (!form.reportValidity()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const config = buildConfig(cmsType, new FormData(form));
      assertPickersDone(config);
      if (publishMode === "draft") {
        const support = draftSupport(config);
        if (!support.ok) {
          setTestResult({ ok: false, message: support.reason });
          return;
        }
      }
      if (!target) {
        setTestResult({ ok: false, message: "Add a workspace before connecting a CMS to it." });
        return;
      }
      const r = await testIntegrationConfig(target.id, config, publishMode);
      setTestResult(
        r.ok
          ? {
              ok: true,
              // What the test proved, not what one would like it to have
              // proved: most tests are a read, and saying otherwise is how a
              // read-only credential gets connected.
              message:
                TEST_PROVES[cmsType] === "write"
                  ? [`${tabLabel(cmsType)} accepted a test write.`, r.data.note, "Press Connect to save."].filter(Boolean).join(" ")
                  : `${tabLabel(cmsType)} answered a read request. That the credentials can also publish is not proven until the first publish. Press Connect to save.`,
            }
          : { ok: false, message: r.error },
      );
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  }

  const tabs: { value: CMSType; label: string }[] = [
    { value: "wordpress", label: "WordPress" },
    { value: "wordpress-plugin", label: "WordPress plugin" },
    { value: "shopify", label: "Shopify" },
    { value: "magento", label: "Magento" },
    { value: "webflow", label: "Webflow" },
    { value: "ghost", label: "Ghost" },
    { value: "framer", label: "Framer" },
    { value: "wix", label: "Wix" },
    { value: "notion", label: "Notion" },
    { value: "hubspot", label: "HubSpot" },
    { value: "woocommerce", label: "WooCommerce" },
    { value: "webhook", label: "Webhook" },
    { value: "git", label: "Git / static site" },
  ];
  const tabLabel = (t: CMSType) => tabs.find((tab) => tab.value === t)?.label ?? t;
  // Every door into this dialog - "New connection", the editor's "Connect
  // <Platform>", /connect?connect=<id>, a tile's Reconnect - lands here, so
  // this is where a platform nobody has verified stops being a form. Shopify
  // is set up with us even for an existing connection: there is no
  // credential form for it at all.
  const requestOnly =
    cmsType === "shopify" || !canOpenConnectForm(cmsType, connectedIds.includes(cmsType));
  const draftCheck =
    publishMode === "draft"
      ? draftSupport({ type: cmsType, statusProperty: notionStatusProperty } as CMSConfig)
      : ({ ok: true } as const);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Connect CMS"
      description="Link a content management system to publish directly."
      // Taller than a phone, and than a small laptop: without a scroll of its
      // own the Connect button sits below the screen and cannot be reached.
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
    >
        {/* CMS type tabs — scrollable */}
        <div className="flex gap-0 border-b border-line mb-4 -mx-5 px-5 overflow-x-auto scrollbar-none">
          {tabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setCmsType(tab.value)}
              className={`px-3 py-2 text-[13px] border-b-2 -mb-px cursor-pointer transition-colors whitespace-nowrap ${
                cmsType === tab.value
                  ? "text-ink border-b-ink font-medium"
                  : "text-ink-3 border-transparent hover:text-ink"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {requestOnly ? (
          <div className="flex flex-col gap-3" data-testid="connect-request-only">
            <p className="text-[13px] text-ink-2 leading-[1.5]">
              {cmsType === "shopify"
                ? "We connect Shopify stores with you: AltoRank installs as an app in your Shopify admin, and approved articles go to your store's blog."
                : `${tabLabel(cmsType)} connections are set up with you for now, until each connector has been checked.`}{" "}
              Send a request and we&apos;ll email you. Meanwhile every draft copies out as Markdown or HTML.
            </p>
            <RequestIntegrationButton integrationId={cmsType} integrationName={tabLabel(cmsType)} />
            <div className="flex justify-end pt-2">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </div>
          </div>
        ) : (
        <form id="cms-connect-form" onSubmit={handleSubmit} className="flex flex-col gap-3.5">
          {/* Shown, not chosen: the person still has to know which site they
              are handing credentials to, and switching sites is the sidebar's
              job. */}
          <label className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-medium text-ink-2">Workspace</span>
            <input type="hidden" name="workspace_id" value={target?.id ?? ""} />
            <div className="px-3 py-2 rounded-lg border border-line bg-panel text-[13px] text-ink-2">
              {target?.name ?? "No workspace"}
            </div>
          </label>

          {/*
            Limits before effort. What this platform needs and cannot do, from
            its own documentation or our adapter, stated before the person goes
            looking for a token. lib/cms/connector-notes.ts is the one source.
          */}
          <p className="text-[12px] text-ink-3 leading-[1.5] -mt-1 mb-1">
            {CONNECTOR_NOTES[cmsType].text}
            {CONNECTOR_NOTES[cmsType].docUrl && (
              <>
                {" "}
                <a
                  href={CONNECTOR_NOTES[cmsType].docUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-ink underline decoration-line underline-offset-[3px]"
                >
                  {CONNECTOR_NOTES[cmsType].docLabel ?? "Vendor documentation"}
                </a>
              </>
            )}
          </p>

          {cmsType === "wordpress-plugin" && (
            <>
              <label className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-medium text-ink-2">Site URL</span>
                <input
                  name="siteUrl"
                  type="url"
                  required
                  placeholder="https://example.com"
                  value={pluginSiteUrl}
                  onChange={(e) => setPluginSiteUrl(e.target.value)}
                  className={inputClass}
                />
              </label>
              <input type="hidden" name="token" value={pluginToken} />

              {/*
                The plugin is not on wordpress.org, so the install step is a
                download from this app and an upload into the site's own admin,
                not a directory search that would find nothing.
              */}
              <ol className="flex flex-col gap-3 text-[13px] text-ink-2 list-decimal pl-5">
                <li>
                  <a
                    href={PLUGIN_DOWNLOAD_PATH}
                    download="altorank.zip"
                    className="text-accent-ink underline decoration-line underline-offset-[3px]"
                  >
                    Download the AltoRank plugin
                  </a>
                  <span className="text-ink-3"> (altorank.zip).</span>
                </li>
                <li>
                  {siteHost(pluginSiteUrl) ? (
                    <a
                      href={pluginInstallUrl(pluginSiteUrl.trim())}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent-ink underline decoration-line underline-offset-[3px]"
                    >
                      Upload it on {siteHost(pluginSiteUrl)}
                    </a>
                  ) : (
                    <span className="text-ink-3">Upload it on your site (enter the site URL first)</span>
                  )}
                  <span className="text-ink-3">
                    {" "}
                    - Plugins → Add New → Upload Plugin, choose the zip, Install Now, then Activate. Already installed?
                    Skip to the next step.
                  </span>
                </li>
                <li>
                  <div className="flex flex-col gap-1.5">
                    <span>Paste this into Settings → AltoRank:</span>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={pluginToken}
                        aria-label="Integration token"
                        onFocus={(e) => e.currentTarget.select()}
                        className={`${inputClass} flex-1 font-mono text-[12px]`}
                      />
                      <Button
                        type="button"
                        size="sm"
                        onClick={async () => {
                          await navigator.clipboard.writeText(pluginToken);
                          setTokenCopied(true);
                          setTimeout(() => setTokenCopied(false), 2000);
                        }}
                      >
                        {tokenCopied ? "Copied" : "Copy"}
                      </Button>
                    </div>
                  </div>
                </li>
                <li>Save the plugin settings, then press Test connection &amp; save below.</li>
              </ol>
            </>
          )}

          {cmsType === "wordpress" && <WordPressFields />}

          {cmsType === "magento" && (
            <>
              <Field name="baseUrl" label="Base URL" placeholder="https://magento.example.com" />
              <Field name="adminToken" label="Admin token" type="password" />
            </>
          )}

          {cmsType === "webflow" && <WebflowPicker />}

          {cmsType === "ghost" && (
            <>
              <Field name="apiUrl" label="Ghost URL" placeholder="https://your-blog.ghost.io" />
              <Field name="adminApiKey" label="Admin API key" type="password" placeholder="id:secret" />
            </>
          )}

          {cmsType === "framer" && (
            <>
              <Field name="siteId" label="Site ID" />
              <Field name="collectionId" label="Collection ID" />
              <Field name="apiToken" label="Server API key" type="password" />
            </>
          )}

          {cmsType === "wix" && <WixPicker />}

          {cmsType === "notion" && (
            <>
              <Field name="databaseId" label="Database ID" placeholder="e.g. a1b2c3d4..." />
              <Field name="integrationToken" label="Integration token" type="password" placeholder="secret_..." />
              <label className="flex flex-col gap-1.5">
                <span className="text-[12.5px] font-medium text-ink-2">
                  Status property {publishMode === "draft" ? "" : "(optional)"}
                </span>
                <input
                  name="statusProperty"
                  type="text"
                  placeholder="Status"
                  value={notionStatusProperty}
                  onChange={(e) => setNotionStatusProperty(e.target.value)}
                  className={inputClass}
                />
                <span className="text-[11.5px] text-ink-3">
                  A Status-type property on the database. Drafts set it to
                  &ldquo;Draft&rdquo;, live publishes to &ldquo;Published&rdquo;; change the
                  option names below if yours differ.
                </span>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <Field name="draftStatus" label="Draft option" placeholder="Draft" required={false} />
                <Field name="publishedStatus" label="Published option" placeholder="Published" required={false} />
              </div>
            </>
          )}

          {cmsType === "hubspot" && (
            <>
              <Field name="accessToken" label="Access token" type="password" />
              <Field name="blogId" label="Blog ID (optional)" required={false} />
            </>
          )}

          {cmsType === "woocommerce" && (
            <>
              <Field name="siteUrl" label="Site URL" placeholder="https://shop.example.com" />
              <Field name="username" label="Username" />
              <Field name="applicationPassword" label="Application password" type="password" />
            </>
          )}

          {cmsType === "webhook" && (
            <>
              <Field name="url" label="Webhook URL" placeholder="https://your-api.com/publish" />
              <Field name="secret" label="Signing secret (optional)" type="password" required={false} />
            </>
          )}

          {cmsType === "git" && (
            <>
              <Field name="owner" label="Repo owner" placeholder="acme" />
              <Field name="repo" label="Repository" placeholder="website" />
              <Field name="branch" label="Branch" placeholder="main" />
              <Field
                name="contentPath"
                label="Content directory"
                placeholder="src/content/blog"
              />
              <Field
                name="token"
                label="GitHub token (contents:write)"
                type="password"
              />

              {/*
                The public URL is the half that used to be guessed. Detection
                reads it off the site's own sitemap, so what lands in the field
                is a prefix that real published posts already use - and the
                evidence line below says which ones.
              */}
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Field
                    name="publicBaseUrl"
                    label="Public URL of your blog"
                    placeholder="https://example.com/blog"
                    required={false}
                  />
                </div>
                <Button
                  type="button"
                  disabled={detecting}
                  onClick={async () => {
                    const form = document.getElementById(
                      "cms-connect-form",
                    ) as HTMLFormElement | null;
                    const field = form?.elements.namedItem(
                      "publicBaseUrl",
                    ) as HTMLInputElement | null;
                    const seed = field?.value?.trim();
                    if (!seed) {
                      toast.error("Enter your site URL first, e.g. https://example.com");
                      return;
                    }
                    setDetecting(true);
                    try {
                      const found = await deriveBlogUrl(seed);
                      if (!found) {
                        setDerivation(null);
                        toast.error(
                          "No posts found in that site's sitemap. Enter the blog URL by hand.",
                        );
                        return;
                      }
                      if (field) field.value = found.baseUrl;
                      setDerivation(found);
                    } catch {
                      toast.error("Could not read that site");
                    } finally {
                      setDetecting(false);
                    }
                  }}
                >
                  {detecting ? "Reading..." : "Detect"}
                </Button>
              </div>

              <input
                type="hidden"
                name="trailingSlash"
                value={String(derivation?.trailingSlash ?? false)}
              />

              {derivation && (
                <p
                  className={
                    derivation.confidence === "high"
                      ? "text-[12px] text-ink-3 -mt-1"
                      : "text-[12px] text-amber-600 -mt-1"
                  }
                >
                  {derivation.evidence}. Example: {derivation.samples[0]}
                </p>
              )}

              <p className="text-[11.5px] text-ink-3 leading-[1.5] -mt-1">
                Optional. Left empty, a published article carries no link at all: a
                commit tells us the file&apos;s path in your repository, not the address
                your site serves it at.
              </p>
            </>
          )}

          {/*
            What pressing Publish will do through this connection. Stated per
            platform, because "draft" is a WordPress status, a Webflow staging
            flag, a Shopify visibility bit and a git front-matter field, and a
            person deciding should know which they are getting.
          */}
          <fieldset className="flex flex-col gap-2 pt-1">
            <legend className="text-[12.5px] font-medium text-ink-2 mb-1.5">
              When an article is published
            </legend>
            <label
              className={`flex gap-2.5 items-start rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                publishMode === "draft" ? "border-ink bg-panel" : "border-line hover:border-ink-4"
              }`}
            >
              <input
                type="radio"
                name="publishMode"
                value="draft"
                checked={publishMode === "draft"}
                onChange={() => setPublishMode("draft")}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px] font-medium text-ink">
                  Save as a draft{" "}
                  <span className="font-normal text-ink-3">— safe default</span>
                </span>
                <span className="text-[12px] text-ink-3 leading-[1.45]">
                  {DRAFT_BEHAVIOUR[cmsType]} Nothing goes live until someone releases it there.
                </span>
              </span>
            </label>
            <label
              className={`flex gap-2.5 items-start rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                publishMode === "publish" ? "border-ink bg-panel" : "border-line hover:border-ink-4"
              }`}
            >
              <input
                type="radio"
                name="publishMode"
                value="publish"
                checked={publishMode === "publish"}
                onChange={() => setPublishMode("publish")}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px] font-medium text-ink">Publish live</span>
                <span className="text-[12px] text-ink-3 leading-[1.45]">
                  {LIVE_BEHAVIOUR[cmsType]}
                </span>
              </span>
            </label>
            {!draftCheck.ok && (
              <p role="alert" className="text-[12px] text-[var(--err)] leading-[1.45]">
                {draftCheck.reason}
              </p>
            )}
          </fieldset>

          {testResult && (
            <p
              // Mounts with each verdict, so the reason is never left below the fold.
              ref={scrollIntoView}
              role={testResult.ok ? "status" : "alert"}
              className={`text-[12px] leading-[1.45] whitespace-pre-wrap break-words rounded-lg border px-3 py-2 ${
                testResult.ok
                  ? "border-line text-ink-2 bg-panel"
                  : "border-[var(--err)] text-[var(--err)]"
              }`}
            >
              {testResult.ok ? "Test passed. " : ""}
              {testResult.message}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={testing || pending || !draftCheck.ok}
              onClick={handleSendTest}
              title="Ask the CMS to answer with these values. Nothing is saved here. WordPress gets an empty draft that is deleted again; a webhook gets a test payload."
            >
              {testing ? "Testing…" : "Send test"}
            </Button>
            <Button type="submit" variant="accent" disabled={pending || !draftCheck.ok}>
              {pending
                ? cmsType === "wordpress-plugin" ? "Testing..." : "Connecting..."
                : cmsType === "wordpress-plugin" ? "Test connection & save" : "Connect"}
            </Button>
          </div>
        </form>
        )}
    </Dialog>
  );
}

/** A ref callback, defined once so React runs it on mount and not on every render. */
function scrollIntoView(el: HTMLElement | null): void {
  el?.scrollIntoView?.({ block: "nearest" });
}

/**
 * The Webflow picker posts its ids through hidden inputs, which the browser's
 * required-field check never sees. Pressing Connect before loading the sites
 * would otherwise reach the server as an empty id and come back as a schema
 * error nobody typed; say what to do instead.
 */
function assertPickersDone(config: CMSConfig): void {
  if (config.type === "webflow" && (!config.siteId || !config.collectionId)) {
    throw new Error("Load your Webflow sites and choose a collection first, or enter the ids by hand.");
  }
}

// ---------------------------------------------------------------------------
// Config builder — extracts form data into typed CMSConfig
// ---------------------------------------------------------------------------

function buildConfig(type: CMSType, fd: FormData): CMSConfig {
  switch (type) {
    case "wordpress":
      return {
        type: "wordpress",
        siteUrl: normalizeSiteUrl(fd.get("siteUrl") as string),
        username: fd.get("username") as string,
        applicationPassword: fd.get("applicationPassword") as string,
      };
    case "wordpress-plugin":
      return {
        type: "wordpress-plugin",
        siteUrl: (fd.get("siteUrl") as string).trim(),
        token: fd.get("token") as string,
      };
    case "shopify": {
      // Chosen from the store's own list in the guide; absent means the
      // adapter's default, the first blog, as every connection did before.
      const blogId = (fd.get("blogId") as string | null)?.trim();
      // The handle the guide read off the store, kept so a published article
      // links to /blogs/{handle}/... rather than to the numeric id.
      const blogHandle = (fd.get("blogHandle") as string | null)?.trim();
      return {
        type: "shopify",
        storeUrl: (fd.get("storeUrl") as string).trim(),
        // The guide renders one credential mode's inputs at a time, so the
        // form carries exactly one credential; the server re-checks that.
        ...shopifyCredentialsFromForm(fd),
        ...(blogId ? { blogId } : {}),
        ...(blogHandle ? { blogHandle } : {}),
      };
    }
    case "magento":
      return {
        type: "magento",
        baseUrl: fd.get("baseUrl") as string,
        adminToken: fd.get("adminToken") as string,
      };
    case "webflow": {
      // The picker posts its map as JSON; a hand-entered connection posts
      // none and keeps the adapter's template slugs.
      let fieldMap: ReturnType<typeof parseWebflowFieldMap> = null;
      const raw = fd.get("fieldMap");
      if (typeof raw === "string" && raw) {
        try {
          fieldMap = parseWebflowFieldMap(JSON.parse(raw));
        } catch {
          fieldMap = null;
        }
      }
      // Where items come out on the live site. Webflow answers with no URL of
      // its own, so this is the only thing that can make a published link
      // resolve; absent, the connection claims no URL at all.
      const publicBaseUrl = (fd.get("publicBaseUrl") as string | null)?.trim();
      return {
        type: "webflow",
        siteId: (fd.get("siteId") as string).trim(),
        collectionId: (fd.get("collectionId") as string).trim(),
        apiToken: fd.get("apiToken") as string,
        ...(fieldMap ? { fieldMap } : {}),
        ...(publicBaseUrl ? { publicBaseUrl } : {}),
      };
    }
    case "ghost":
      return {
        type: "ghost",
        apiUrl: fd.get("apiUrl") as string,
        adminApiKey: fd.get("adminApiKey") as string,
      };
    case "framer":
      return {
        type: "framer",
        siteId: fd.get("siteId") as string,
        collectionId: fd.get("collectionId") as string,
        apiToken: fd.get("apiToken") as string,
      };
    case "wix":
      return {
        type: "wix",
        accountId: fd.get("accountId") as string,
        siteId: fd.get("siteId") as string,
        apiKey: fd.get("apiKey") as string,
      };
    case "notion": {
      const statusProperty = (fd.get("statusProperty") as string | null)?.trim();
      const draftStatus = (fd.get("draftStatus") as string | null)?.trim();
      const publishedStatus = (fd.get("publishedStatus") as string | null)?.trim();
      return {
        type: "notion",
        databaseId: fd.get("databaseId") as string,
        integrationToken: fd.get("integrationToken") as string,
        ...(statusProperty ? { statusProperty } : {}),
        ...(draftStatus ? { draftStatus } : {}),
        ...(publishedStatus ? { publishedStatus } : {}),
      };
    }
    case "hubspot":
      return {
        type: "hubspot",
        accessToken: fd.get("accessToken") as string,
        ...(fd.get("blogId") ? { blogId: fd.get("blogId") as string } : {}),
      };
    case "woocommerce":
      return {
        type: "woocommerce",
        siteUrl: fd.get("siteUrl") as string,
        username: fd.get("username") as string,
        applicationPassword: fd.get("applicationPassword") as string,
      };
    case "webhook":
      return {
        type: "webhook",
        url: fd.get("url") as string,
        ...(fd.get("secret") ? { secret: fd.get("secret") as string } : {}),
      };
    case "git": {
      const base = (fd.get("publicBaseUrl") as string | null)?.trim();
      return {
        type: "git",
        provider: "github",
        token: fd.get("token") as string,
        owner: fd.get("owner") as string,
        repo: fd.get("repo") as string,
        branch: fd.get("branch") as string,
        contentPath: fd.get("contentPath") as string,
        ...(base
          ? {
              publicBaseUrl: base,
              // Carried from detection rather than inferred here: whether a
              // site's post URLs end in "/" is a fact about the site, read off
              // its sitemap, and guessing it is what this change removed.
              trailingSlash: (fd.get("trailingSlash") as string) === "true",
            }
          : {}),
      };
    }
  }
}
