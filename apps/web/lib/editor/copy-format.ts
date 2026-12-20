import type { CopyFormat } from "@/lib/onboarding/step-props";

// Only a choice of format lives on this device. No article text or titles.
const key = (workspaceId: string) => "altorank:copy-format:" + workspaceId;
const changed = "altorank:copy-format-changed";

export function lastCopyFormat(workspaceId: string): CopyFormat | null {
  try {
    const value = window.localStorage.getItem(key(workspaceId));
    return value === "html" || value === "markdown" ? value : null;
  } catch {
    return null;
  }
}

export function rememberCopyFormat(workspaceId: string, format: CopyFormat) {
  try {
    window.localStorage.setItem(key(workspaceId), format);
    window.dispatchEvent(new Event(changed));
  } catch {
    // Storage may be disabled even after the clipboard write succeeded.
  }
}

export function subscribeToCopyFormat(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(changed, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(changed, refresh);
  };
}
