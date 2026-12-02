import Link from "next/link";
import { PageHead, Card, Button } from "@/components/ui";
import { SettingsTabs } from "./settings-tabs";

/**
 * What a tab changes: the site the sidebar switcher is on, or the whole
 * account. Said first in every subtitle, because the two look alike and only
 * the first is per site.
 */
export type SettingsScope = { site: string | null } | "account";

function scopeText(scope: SettingsScope): string {
  if (scope === "account") return "Whole account";
  return scope.site ? `This site: ${scope.site}` : "This site";
}

/** Head, tabs, and the scrolling column every Settings tab renders into. */
export function SettingsShell({
  title,
  scope,
  subtitle,
  actions,
  backHref,
  backLabel,
  children,
}: {
  title: string;
  scope?: SettingsScope;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <PageHead
        title={title}
        subtitle={
          scope ? (
            <span>
              <span className="font-medium text-ink-2" data-testid="settings-scope">
                {scopeText(scope)}
              </span>
              {subtitle ? <> · {subtitle}</> : null}
            </span>
          ) : (
            subtitle
          )
        }
        actions={actions}
        backHref={backHref}
        backLabel={backLabel}
      />
      <SettingsTabs />
      <div className="flex-1 overflow-y-auto px-8 py-6 scroll">
        <div className="max-w-[1140px] space-y-4">{children}</div>
      </div>
    </>
  );
}

/** What a workspace-scoped tab shows when the account has no workspace yet. */
export function NoWorkspaceCard() {
  return (
    <Card>
      <div className="px-2 py-8 text-center">
        <div className="mb-1 text-[13.5px] font-medium text-ink-2">No workspace to configure yet</div>
        <p className="mx-auto mb-4 max-w-[42ch] text-[12.5px] leading-relaxed text-ink-3">
          These settings belong to a workspace. Add your first one and the wizard fills most of them in from
          what it reads there.
        </p>
        <Link href="/workspaces">
          <Button size="sm">Add a workspace</Button>
        </Link>
      </div>
    </Card>
  );
}

/** `?open=<section>` from an old tab's URL, so the redirect lands on the section unfolded. */
export async function openSection(searchParams: Promise<{ open?: string | string[] }>): Promise<string | null> {
  const { open } = await searchParams;
  return typeof open === "string" ? open : null;
}
