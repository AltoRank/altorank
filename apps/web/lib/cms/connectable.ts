// ---------------------------------------------------------------------------
// Which integrations have a working connect flow, and which take a request
// ---------------------------------------------------------------------------
//
// Every tile on /connect used to end in one of two buttons: "Connect", or a
// disabled "Connect" for the ones with no flow behind them (Ahrefs, Slack,
// Zapier). The disabled button is honest but it is a dead end - it tells
// someone we do not support their stack and gives them nowhere to go, and it
// tells us nothing about what they wanted.
//
// So the second state is now "Request integration", which emails us. That
// makes the tile useful to the person (they have said what they need) and
// useful to us (we find out which connectors people actually ask for before
// building one). Nothing here changes what a connected integration does.
//
// The list is a constant rather than a database column on purpose: whether a
// connector works is a fact about the code in this repository, so it belongs
// next to the code and moves in the same commit as the adapter that changes
// it. A column would let the two drift, and the failure mode of that drift is
// a Connect button that dead-ends.

/**
 * CMSs whose tile offers a self-serve Connect button.
 *
 * A connector gets in once it has been run end to end - connect, draft, live,
 * update, images, structured data, SEO fields, a wrong credential, a blocked
 * API, disconnect - because a Connect button that fails costs more than a
 * request form that succeeds. Everything else asks instead of offering.
 *
 * `wordpress` is the application-password path. It was run against real
 * WordPress installs on 2026-12-26, on a local machine: hosting companies,
 * CDNs and paid security plugins put things in front of a site that a local
 * install does not have.
 *
 * **To add one:** put its id here in the commit that proves it, and the tile
 * changes by itself. Its id must already be in CMS_TYPES in
 * connect-cms-dialog.tsx - `connectable.test.ts` fails otherwise, because a
 * Connect button whose dialog will not open is the worst of both.
 *
 * This does not touch connections that already exist: their tiles keep Test
 * and Reconnect, the dialog still opens from `/connect?connect=<id>`, and the
 * adapters are untouched.
 */
export const CONNECTABLE_CMS = new Set<string>(["wordpress"]);

/**
 * Integrations whose tile offers "Request integration" instead of "Connect".
 *
 * Anything on the page that is not connectable and is not one of the two
 * OAuth flows (Google, Bing) lands here by subtraction, so a tile added to the
 * database without an adapter gets the request button rather than a dead one.
 * That default is the point: the page cannot silently grow a button that does
 * nothing.
 */
/**
 * What a CMS tile on /connect offers, once Google and Bing have drawn their
 * own buttons.
 *
 * An existing connection is checked first, and the connectable set never
 * enters into it. The page used to require both, so when the set was emptied
 * on 2026-09-07 every connected tile lost Test and Reconnect and offered
 * "Request integration" for a platform the workspace was already publishing
 * to - the opposite of the promise on CONNECTABLE_CMS above.
 */
export type CmsTileAction = "manage" | "connect" | "request";

export function cmsTileAction(integrationId: string, hasConnection: boolean): CmsTileAction {
  if (hasConnection) return "manage";
  if (CONNECTABLE_CMS.has(integrationId)) return "connect";
  return "request";
}

export function isRequestable(integrationId: string, hasOwnFlow: boolean): boolean {
  return !hasOwnFlow && !CONNECTABLE_CMS.has(integrationId);
}

// ---------------------------------------------------------------------------
// The one gate every connect door goes through
// ---------------------------------------------------------------------------
//
// The tile was never the only way in. "New connection" on /connect, the
// editor's "Connect <Platform>" prompt and a hand-typed /connect?connect=<id>
// all opened the full credential form, so emptying CONNECTABLE_CMS withdrew a
// button and left three doors open. They now all ask this function, and so
// does the server action that saves a connection.

/**
 * Whether a credential form may be shown, and saved, for this platform.
 *
 * A connection that already exists may always be re-entered: those tiles
 * offer Reconnect, and a workspace publishing through a platform must be able
 * to rotate its credentials. Anything else needs a place in CONNECTABLE_CMS.
 */
export function canOpenConnectForm(integrationId: string, hasConnection: boolean): boolean {
  return hasConnection || CONNECTABLE_CMS.has(integrationId);
}

/** What the server says when someone reaches the save without the form. */
export function notConnectableMessage(integrationId: string): string {
  return `New ${integrationId} connections are set up on request for now. Use "Request integration" on the Integrations page and we will set it up with you.`;
}

/**
 * Rows in the `integrations` table with no implementation anywhere in this
 * repository. They were seeded as tiles and never built, so the page hides
 * them rather than advertising them; the rows stay, so nothing that reads the
 * table has to change. Remove an id from here in the commit that builds it.
 */
export const UNIMPLEMENTED_INTEGRATIONS: ReadonlySet<string> = new Set(["slack", "zapier", "ahrefs"]);

/**
 * The publishing platforms /connect lists by name with a Request button, in
 * the order people ask for them. Everything else that is not connected goes
 * to the "Other platform" box, which keeps the page short.
 */
export const REQUESTABLE_PLATFORMS: readonly string[] = [
  "wordpress", "shopify", "webflow", "wix", "woocommerce", "ghost", "framer", "hubspot",
];
