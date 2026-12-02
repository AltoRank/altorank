"use client";

import { usePathname } from "next/navigation";
import { PageHead } from "@/components/ui";
import { SubtitleSkeleton } from "@/components/ui/skeleton";

/**
 * The title of the Settings tab being loaded, from the pathname.
 *
 * `settings/loading.tsx` is the nearest Suspense boundary for every Settings
 * route; a tab's title is known from its URL, so the skeleton shows it as text
 * rather than a bar, the same way `SettingsTabs` picks the active tab.
 *
 * Longest match wins, so `/settings/api-keys/agent-api` is not answered by
 * `/settings/api-keys`.
 */
const TITLES: ReadonlyArray<readonly [string, string]> = [
  ["/settings/api-keys/agent-api", "Agent API"],
  ["/settings/api-keys", "Developers"],
  ["/settings/content", "Content"],
  ["/settings/account", "Account"],
  ["/settings/billing", "Billing"],
  // `/settings` is Business, the fallback below.
];

export function settingsLoadingTitle(pathname: string): string {
  for (const [href, title] of TITLES) if (pathname.startsWith(href)) return title;
  return "Business";
}

export function SettingsLoadingHead() {
  return <PageHead title={settingsLoadingTitle(usePathname() ?? "")} subtitle={<SubtitleSkeleton width="w-72" />} />;
}
