import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONNECTABLE_CMS,
  REQUESTABLE_PLATFORMS,
  UNIMPLEMENTED_INTEGRATIONS,
  canOpenConnectForm,
  cmsTileAction,
  isRequestable,
  notConnectableMessage,
} from "../connectable";
import { resolveCMSAdapter } from "../adapter";

/**
 * Two lists decide what a person can reach. CONNECTABLE_CMS draws Connect or
 * "Request integration" on the tile; CMS_TYPES in connect-cms-dialog.tsx
 * decides whether the dialog opens at all. The invariant is a subset, not
 * equality: the dialog may open for more than the tiles advertise (an existing
 * connection's Reconnect, a hand-held onboarding link), but a tile must never
 * offer Connect for something the dialog will refuse to open.
 */
function dialogCmsTypes(): string[] {
  const src = readFileSync(
    join(__dirname, "../../../components/dashboard/connect-cms-dialog.tsx"),
    "utf8",
  );
  const block = src.match(/const CMS_TYPES: CMSType\[\] = \[([\s\S]*?)\];/);
  if (!block) throw new Error("CMS_TYPES not found in connect-cms-dialog.tsx");
  return [...block[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
}

describe("connectable", () => {
  it("never advertises Connect for a platform the dialog will not open", () => {
    const dialog = new Set(dialogCmsTypes());
    for (const id of CONNECTABLE_CMS) expect(dialog).toContain(id);
  });

  it("advertises nothing while no connector has been watched working live", () => {
    // Deliberate, and the one line to change when that stops being true.
    // See the note on CONNECTABLE_CMS.
    expect(CONNECTABLE_CMS.size).toBe(0);
  });

  it("keeps every adapter reachable, so existing connections still publish", () => {
    // Withdrawing the advertisement must not withdraw the capability: these
    // resolve for a connection made before this change, and for a reconnect.
    expect(() =>
      resolveCMSAdapter({ type: "framer", siteId: "s", collectionId: "c", apiToken: "t" }),
    ).not.toThrow();
    expect(dialogCmsTypes()).toContain("framer");
    expect(dialogCmsTypes()).toContain("wordpress");
  });

  it("asks for Shopify by request in the dialog too, with no credential form", () => {
    // Shopify is set up with us even for an existing connection: its tab is
    // always the request panel, and never the custom-app guide.
    const src = readFileSync(join(__dirname, "../../../components/dashboard/connect-cms-dialog.tsx"), "utf8");
    expect(src).toMatch(/cmsType === "shopify" \|\| !canOpenConnectForm\(/);
    expect(src).not.toContain("<ShopifyGuide");
  });

  it("offers a request for anything with no adapter and no OAuth flow of its own", () => {
    for (const id of ["ahrefs", "slack", "zapier", "framer"]) {
      expect(isRequestable(id, false)).toBe(true);
    }
  });

  it("offers a request for every CMS while the connectable set is empty", () => {
    for (const id of dialogCmsTypes()) expect(isRequestable(id, false)).toBe(true);
  });

  it("never offers a request for something connectable, or with its own flow", () => {
    for (const id of CONNECTABLE_CMS) expect(isRequestable(id, false)).toBe(false);
    // Google and Bing render their own buttons; the page passes hasOwnFlow.
    for (const id of ["gsc", "ga4", "bing"]) expect(isRequestable(id, true)).toBe(false);
  });

  it("keeps Test and Reconnect on a tile that is already connected", () => {
    // The tile used to need both a connection and a place in CONNECTABLE_CMS,
    // so emptying the set took the controls off live connections.
    for (const id of dialogCmsTypes()) expect(cmsTileAction(id, true)).toBe("manage");
  });

  it("asks for a request on an unconnected tile while nothing is connectable", () => {
    for (const id of dialogCmsTypes()) expect(cmsTileAction(id, false)).toBe("request");
    for (const id of CONNECTABLE_CMS) expect(cmsTileAction(id, false)).toBe("connect");
  });

  it("defaults an unknown integration to a request rather than a dead button", () => {
    expect(isRequestable("some-cms-added-to-the-db-tomorrow", false)).toBe(true);
  });

  it("defaults an unknown integration to a request rather than a dead button", () => {
    expect(isRequestable("some-cms-added-to-the-db-tomorrow", false)).toBe(true);
  });
});

/**
 * Every door into a credential form. CONNECTABLE_CMS is the one switch: a
 * platform outside it gets a form only to re-enter a connection the site
 * already has, from any of these places, and the server agrees.
 */
describe("the connect gate", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "../../..", rel), "utf8");

  it("opens a form for an existing connection, or a connectable platform, and nothing else", () => {
    for (const id of dialogCmsTypes()) {
      expect(canOpenConnectForm(id, true), id).toBe(true);
      expect(canOpenConnectForm(id, false), id).toBe(CONNECTABLE_CMS.has(id));
    }
  });

  it("agrees with the tile: Connect exactly where a new form may open", () => {
    for (const id of dialogCmsTypes()) {
      expect(cmsTileAction(id, false) === "connect", id).toBe(canOpenConnectForm(id, false));
    }
  });

  it("the dialog decides form-or-request with the gate, so every door that mounts it follows", () => {
    const dialog = read("components/dashboard/connect-cms-dialog.tsx");
    expect(dialog).toContain('import { canOpenConnectForm } from "@/lib/cms/connectable"');
    expect(dialog).toMatch(/requestOnly =[\s\S]{0,80}canOpenConnectForm\(cmsType, connectedIds\.includes\(cmsType\)\)/);
    // The form is only rendered on the other side of requestOnly.
    const formAt = dialog.indexOf('<form id="cms-connect-form"');
    const gateAt = dialog.indexOf("{requestOnly ? (");
    expect(gateAt).toBeGreaterThan(-1);
    expect(formAt).toBeGreaterThan(gateAt);
    expect(dialog).toContain("<RequestIntegrationButton integrationId={cmsType}");
  });

  it("every place that opens the dialog goes through that same component", () => {
    // /connect ("New connection", ?connect=<id>, Reconnect) and the editor's
    // "Connect <Platform>" prompt. A second credential form elsewhere would
    // be a door this gate does not see.
    expect(read("components/dashboard/connect-actions.tsx")).toContain("<ConnectCmsDialog");
    expect(read("components/dashboard/editor/article-editor.tsx")).toContain("<ConnectCmsDialog");
    expect(read("components/dashboard/connect-actions.tsx")).toContain("connectedIds={connectedIds}");
    expect(read("app/(dashboard)/connect/page.tsx")).toContain("connectedIds={[...connectionRowIds.keys()]}");
  });

  it("offers New connection only when some platform is connectable", () => {
    expect(read("components/dashboard/connect-actions.tsx")).toMatch(
      /\{CONNECTABLE_CMS\.size > 0 && \([\s\S]{0,200}New connection/,
    );
  });

  it("the server action asks the gate before testing or saving", () => {
    const action = read("app/actions/integrations.ts");
    const gate = action.indexOf("canOpenConnectForm(integrationId");
    expect(gate).toBeGreaterThan(-1);
    const fn = action.indexOf("export async function connectIntegration(");
    expect(gate).toBeGreaterThan(fn);
    expect(gate).toBeLessThan(action.indexOf("adapter.testConnection()", fn));
  });

  it("names the request path in its refusal", () => {
    expect(notConnectableMessage("framer")).toMatch(/framer.*Request integration/);
  });
});

describe("what /connect lists", () => {
  it("hides the rows nothing implements", () => {
    expect([...UNIMPLEMENTED_INTEGRATIONS].sort()).toEqual(["ahrefs", "slack", "zapier"]);
    for (const id of UNIMPLEMENTED_INTEGRATIONS) expect(dialogCmsTypes()).not.toContain(id);
  });

  it("names only platforms with an adapter, each once, and keeps the list short", () => {
    const dialog = new Set(dialogCmsTypes());
    for (const id of REQUESTABLE_PLATFORMS) expect(dialog, id).toContain(id);
    expect(new Set(REQUESTABLE_PLATFORMS).size).toBe(REQUESTABLE_PLATFORMS.length);
    expect(REQUESTABLE_PLATFORMS.length).toBeLessThanOrEqual(8);
  });
});
