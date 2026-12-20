// ---------------------------------------------------------------------------
// Which dashboard pages an account before its trial may still open
// ---------------------------------------------------------------------------
//
// By default only the connection flow opens. The optional preview permits
// browsing known product areas. Actions and body reads enforce access separately.
//
// This module has no imports on purpose: middleware.ts runs it on the edge.

/**
 * The request header the middleware sets to the path being served, so a
 * layout - which Next does not tell its own path - can ask `openBeforeTrial`.
 * Always overwritten by the middleware, so a client cannot choose its value.
 */
export const REQUEST_PATH_HEADER = "x-altorank-path";

/** The dashboard paths the wizard opens, and nothing else. */
const OPEN_BEFORE_TRIAL = ["/connect"];
const PREVIEW_PATHS = [
  ...OPEN_BEFORE_TRIAL, "/dashboard", "/articles", "/keywords", "/content",
  "/audits", "/reports", "/improvements", "/geo", "/readiness", "/voice",
  "/linking", "/backlinks", "/workspaces", "/settings", "/review",
];

/**
 * Whether a gated account may open this dashboard path. An unknown path
 * (no header, so the middleware did not run) is not one of them.
 */
export function openBeforeTrial(path: string | null | undefined, preview = false): boolean {
  if (!path) return false;
  return (preview ? PREVIEW_PATHS : OPEN_BEFORE_TRIAL).some((p) => path === p || path.startsWith(`${p}/`));
}
