"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * Five tabs in one row. Business and Content change the site the sidebar
 * switcher is on; Account, Billing and Developers change the account. Each
 * tab's subtitle says which.
 *
 * The URLs the old twelve tabs used (/settings/audience, /settings/team, ...)
 * redirect to the section that now holds them (next.config.ts), so a bookmark
 * or an email link still lands on the right control. Developers keeps
 * /settings/api-keys, which is where `?blog=` and the Agent API page live.
 */
export const SETTINGS_TABS = [
  { label: "Business", href: "/settings", exact: true },
  { label: "Content", href: "/settings/content" },
  { label: "Account", href: "/settings/account" },
  { label: "Billing", href: "/settings/billing" },
  { label: "Developers", href: "/settings/api-keys" },
] as const;

type Tab = { label: string; href: string; exact?: boolean };

export function settingsTabActive(pathname: string, tab: Tab): boolean {
  return tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
}

export function SettingsTabs() {
  const pathname = usePathname() ?? "";
  return (
    <div className="border-b border-line bg-bg">
      <nav className="px-8 flex items-center overflow-x-auto" aria-label="Settings">
        {SETTINGS_TABS.map((tab) => {
          const active = settingsTabActive(pathname, tab);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "px-3.5 py-2.5 text-[13px] border-b-2 -mb-px transition-colors whitespace-nowrap",
                active ? "text-ink border-b-ink font-medium" : "text-ink-3 border-transparent hover:text-ink",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
