// ---------------------------------------------------------------------------
// "Requested", remembered in this browser
// ---------------------------------------------------------------------------
//
// The request route emails us and stores nothing (app/api/integration-request),
// so there is no server record to read back. Without one, "Requested" lasted
// until the next reload and the tile asked again, which reads as "your click
// was lost". localStorage keyed by integration id is enough to keep the
// person's own click visible to them; it claims nothing beyond this browser.
//
// Every access is wrapped: storage throws in some private modes and when site
// data is blocked, and the page must work exactly as before when it does.

const PREFIX = "altorank:integration-requested:";
const CHANGE_EVENT = "altorank:integration-requested";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function wasRequested(integrationId: string): boolean {
  try {
    return storage()?.getItem(PREFIX + integrationId) != null;
  } catch {
    return false;
  }
}

export function markRequested(integrationId: string, at: Date = new Date()): void {
  try {
    storage()?.setItem(PREFIX + integrationId, at.toISOString());
  } catch {
    // Full or blocked: the button still says "Requested" for this page's life.
  }
  try {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // No window (tests, server): nothing is listening anyway.
  }
}

/** For useSyncExternalStore: another tab, or another button on this page. */
export function subscribeRequested(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}
