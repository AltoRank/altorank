"use client";

import Image from "next/image";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn, plural } from "@/lib/utils";
import { APP_NAME, DASHBOARD_NAV, type NavItem } from "@/lib/constants";
import { Icons } from "@/components/ui/icons";
import { AccountMenu } from "@/components/dashboard/account-menu";
import { WorkspaceSwitcher } from "@/components/dashboard/workspace-switcher";
import { ThemeToggle } from "@/components/dashboard/theme-toggle";
import { useOnboarding } from "@/components/onboarding/use-onboarding";
import type { SiteAllowance } from "@/lib/workspaces/slots";

const iconMap: Record<string, (p?: { size?: number }) => React.ReactNode> = Icons;

type SidebarProps = {
  badges?: Record<string, number>;
  /**
   * Nav ids to leave out, decided from real rows by the layout rather than
   * from a flag in here. A feature reappears on its own the moment it has
   * something to show, so nothing has to be remembered and switched back on.
   */
  hidden?: string[];
  userName?: string;
  userInitials?: string;
  userId?: string;
  userEmail?: string;
  userProfileName?: string;
  memberCount?: number;
  /** From account_members. Null hides the line rather than asserting "Owner". */
  role?: string | null;
  /** Metered article usage. Null (unmetered) renders no bar. */
  /**
   * The month's counter, already rendered by `usageLine` (lib/billing/usage-line.ts).
   *
   * `figure` and `fraction` arrive computed rather than as `used`/`limit`,
   * because this meter used to do the arithmetic itself and got it wrong in
   * exactly the way that file exists to prevent: a downgrade keeps the month's
   * real count while the included volume drops, so an account that wrote 150
   * under Agency and moved to Managed read "150 / 100" here - on every screen -
   * beside a Billing page that had already learned to say what happened.
   */
  quota?: {
    figure: string;
    fraction: number;
    noPlan: boolean;
    /** Had its trial, holds no plan or its card failed: drafts nothing, so no free count to show. */
    planEnded?: boolean;
    /** May start the seven-day trial: the CTA says so instead of "Choose a plan". */
    trialEligible?: boolean;
    /** "Trial ends in 3 days", while the plan is a trial. */
    trialLabel?: string | null;
    /** "Trial: 3 days left", for the phone's top bar. */
    trialShort?: string | null;
    limit: number;
  } | null;
  /** How many sites the plan allows, for the switcher's Add row. Null renders a dash. */
  siteAllowance?: SiteAllowance;
};

export function Sidebar({ badges, hidden = [], userName = "Account", userInitials = "A", userId, userEmail, userProfileName, memberCount, role, quota, siteAllowance = null }: SidebarProps) {
  const pathname = usePathname();
  // Null if the provider is ever absent; the button just does not render.
  const onboarding = useOnboarding();

  const [rail, saveRail] = useSidebarPreference("sidebar_collapsed");
  const collapsedPref = rail === "1";

  // Below `md` the sidebar is a slide-over opened from the top bar. A drawer
  // is never a rail: the collapsed preference is a desktop preference and
  // stays put for when the window is wide again.
  const [mobileOpen, setMobileOpen] = useState(false);
  const collapsed = collapsedPref && !mobileOpen;
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  function closeDrawer() {
    setMobileOpen(false);
    openButton.current?.focus();
  }
  useEffect(() => {
    if (!mobileOpen) return;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closeDrawer();
    };
    // Crossing back to the desktop layout with the drawer open would leave a
    // static sidebar rendered in its drawer state.
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => {
      if (mq.matches) setMobileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    mq.addEventListener("change", onChange);
    return () => {
      document.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onChange);
    };
  }, [mobileOpen]);

  const [savedGroups, saveGroups] = useSidebarPreference("sidebar_closed_groups");
  const toggledGroups = readGroups(savedGroups);

  // Deep links reveal their section. The user can still fold that section
  // until they navigate again, without changing its saved preference.
  const [foldedPath, setFoldedPath] = useState<string | null>(null);
  if (foldedPath !== null && foldedPath !== pathname) setFoldedPath(null);

  function toggleGroup(id: string) {
    const next = toggledGroups.includes(id) ? toggledGroups.filter((g) => g !== id) : [...toggledGroups, id];
    saveGroups(JSON.stringify(next));
  }

  function toggleCollapsed() {
    saveRail(collapsedPref ? "0" : "1");
  }

  // Groups that have something left to show once `hidden` has been applied.
  // Resolved before rendering so the separator between groups can be decided
  // from the rendered order: an empty group must leave no trace at all now
  // that a hairline, not a caption, is what marks a boundary.
  const visibleGroups = DASHBOARD_NAV.map((group) => ({
    group: group.group,
    items: group.items
      .map((item) => (item.children ? { ...item, children: item.children.filter((c) => !hidden.includes(c.id)) } : item))
      .filter((item) => !hidden.includes(item.id) && !(item.children && item.children.length === 0)),
  })).filter((group) => group.items.length > 0);

  return (
    <TooltipProvider>
    {/* Mobile top bar: the site switcher and the way into the drawer. Gone
        from md up, where the sidebar itself carries both. */}
    <div className="md:hidden h-[var(--topbar-h)] shrink-0 flex items-center gap-2 border-b border-line bg-panel px-3">
      <button
        type="button"
        ref={openButton}
        onClick={() => setMobileOpen(true)}
        aria-label="Open menu"
        aria-expanded={mobileOpen}
        aria-controls="dashboard-sidebar"
        className="w-11 h-11 -ml-1 rounded-[6px] text-ink-2 grid place-items-center hover:bg-panel-2 hover:text-ink"
      >
        <Icons.menu size={18} />
      </button>
      <div className="w-[26px] h-[26px] rounded-[7px] bg-mark grid place-items-center relative shrink-0">
        <Image src="/brand/altorank-mark-white.svg" alt="" width={15} height={15} priority />
        <span className="absolute -right-[3px] -bottom-[3px] w-2 h-2 rounded-full bg-accent border-2 border-panel" />
      </div>
      <div className="flex-1 min-w-0">
        <WorkspaceSwitcher inline allowance={siteAllowance} />
      </div>
      {/* The trial's days left. The line that says it sits in the drawer,
          which a phone keeps shut. */}
      {quota?.trialShort && (
        <Link
          href="/settings/billing"
          aria-label={quota.trialLabel ?? quota.trialShort}
          className="inline-flex min-h-11 shrink-0 items-center text-[12px] font-medium text-accent-ink"
        >
          {quota.trialShort}
        </Link>
      )}
    </div>
    {mobileOpen && (
      <div className="md:hidden fixed inset-0 z-[200] bg-black/30" onClick={closeDrawer} />
    )}
    <aside
      id="dashboard-sidebar"
      className={cn(
        "bg-panel border-r border-line flex flex-col min-h-0 duration-150",
        // Slide-over below md; the static column from md up.
        "fixed inset-y-0 left-0 z-[201] w-[var(--sidebar-w)] transition-transform md:static md:translate-x-0 md:transition-[width]",
        mobileOpen ? "translate-x-0" : "-translate-x-full invisible md:visible",
        collapsed ? "md:w-[56px]" : "md:w-[var(--sidebar-w)]",
      )}
    >
      {/* Brand */}
      <div
        className={cn(
          "h-[var(--topbar-h)] flex items-center border-b border-line",
          // Collapsed there is 56px of room. The old header asked for 94: two
          // 26px controls, a gap and px-4 either side, so the mark itself was
          // the thing squeezed out - the one element that should never go.
          collapsed ? "px-0 justify-center" : "px-4 gap-2.5",
        )}
      >
        {collapsed ? (
          // The mark IS the control when collapsed. A separate button has
          // nowhere to sit, and clicking the logo to open a collapsed rail is
          // the behaviour people already expect.
          <Tooltip delayDuration={200}>
            <TooltipTrigger asChild>
              <button
                onClick={toggleCollapsed}
                aria-label="Expand sidebar"
                aria-expanded={false}
                className="w-[26px] h-[26px] rounded-[7px] bg-mark grid place-items-center relative hover:opacity-80"
              >
                <Image
                  src="/brand/altorank-mark-white.svg"
                  alt=""
                  width={15}
                  height={15}
                  priority
                />
                <span className="absolute -right-[3px] -bottom-[3px] w-2 h-2 rounded-full bg-accent border-2 border-panel" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Expand sidebar</TooltipContent>
          </Tooltip>
        ) : (
          <>
            <div className="w-[26px] h-[26px] rounded-[7px] bg-mark grid place-items-center relative shrink-0">
              {/* The real mark, shipped by scripts/generate-brand.mjs. */}
              <Image
                src="/brand/altorank-mark-white.svg"
                alt=""
                width={15}
                height={15}
                priority
              />
              <span className="absolute -right-[3px] -bottom-[3px] w-2 h-2 rounded-full bg-accent border-2 border-panel" />
            </div>
            <span className="font-semibold tracking-[-0.01em] text-[15px]">{APP_NAME}</span>
            <Tooltip delayDuration={200}>
              <TooltipTrigger asChild>
                <button
                  onClick={toggleCollapsed}
                  aria-label="Collapse sidebar"
                  aria-expanded
                  className="ml-auto w-[26px] h-[26px] rounded-[6px] text-ink-3 hidden md:grid place-items-center hover:bg-panel-2 hover:text-ink"
                >
                  {/* An arrow pointing at the edge it collapses toward. The
                      caretUpDown that was here reads as "switch", which is what
                      it originally meant on the workspace picker. */}
                  <Icons.arrowLeft size={14} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">Collapse sidebar</TooltipContent>
            </Tooltip>
            <button
              type="button"
              ref={closeButton}
              onClick={closeDrawer}
              aria-label="Close menu"
              className="ml-auto w-11 h-11 rounded-[6px] text-ink-3 grid md:hidden place-items-center hover:bg-panel-2 hover:text-ink"
            >
              <Icons.x size={14} />
            </button>
          </>
        )}
      </div>

      <nav
        className="flex-1 overflow-y-auto px-2 pt-2 pb-3 scroll"
        // Any link in the drawer is a navigation, and the drawer has no reason
        // to outlive one.
        onClick={(e) => {
          if (mobileOpen && (e.target as HTMLElement).closest("a")) setMobileOpen(false);
        }}
      >
        <div className="hidden md:block">
          <WorkspaceSwitcher collapsed={collapsed} allowance={siteAllowance} />
        </div>
        {visibleGroups.map((group, gi) => (
          /* The uppercase captions - Overview, Content, Growth, Account - are
             gone (2026-09-07). Four heading rows above fourteen links was more
             chrome than navigation, and every one of them named something the
             links underneath already said.

             The grouping is not gone with them: a hairline and a little air
             keep the clusters apart, which is the whole job the captions were
             doing. `role="group"` + `aria-label` keeps each cluster announced
             by name to a screen reader, so dropping the visible text does not
             drop the label - it stops drawing it. */
          <div
            key={group.group}
            role="group"
            aria-label={group.group}
            className={cn(
              "pb-1 px-1.5",
              // Index into the groups that actually rendered, not into
              // DASHBOARD_NAV: hiding the first group must not leave a divider
              // above whatever is now at the top.
              gi === 0 ? "pt-2.5" : "mt-2 border-t border-line-soft pt-2.5",
            )}
          >
            {group.items.map((item) => {
              if (item.children) {
                const childActive = item.children.some((c) => isActivePath(pathname, c));
                // Collapsed there is no room for a tree: the children become
                // the rail, so every page stays one click away and the
                // parent's icon does not pretend to be a page.
                if (collapsed) {
                  // A folded-by-default group would crowd the
                  // rail; its one icon expands the sidebar instead.
                  if (item.defaultClosed) {
                    const RailIcon = iconMap[item.icon];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.label}
                        title={item.label}
                        onClick={() => {
                          if (childActive) setFoldedPath(null);
                          else if (!toggledGroups.includes(item.id)) toggleGroup(item.id);
                          toggleCollapsed();
                        }}
                        className={cn(
                          "flex w-full items-center justify-center rounded-[6px] py-[7px] text-ink-2",
                          "hover:bg-panel-2 hover:text-ink [&:hover_.ic-wrap]:text-ink-2",
                          childActive && "bg-accent-soft [&_.ic-wrap]:text-accent-ink",
                        )}
                      >
                        <span className="ic-wrap text-ink-3 shrink-0">{RailIcon ? RailIcon({ size: 16 }) : null}</span>
                      </button>
                    );
                  }
                  return item.children.map((child) => (
                    <NavLeaf key={child.id} item={child} pathname={pathname} collapsed badge={badges?.[child.id] ?? child.badge} />
                  ));
                }
                const open = childActive ? foldedPath !== pathname : toggledGroups.includes(item.id) === Boolean(item.defaultClosed);
                const IconFn = iconMap[item.icon];
                const childBadge = item.children.reduce((n, c) => n + (badges?.[c.id] ?? c.badge ?? 0), 0);
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (childActive) setFoldedPath(open ? pathname : null);
                        else toggleGroup(item.id);
                      }}
                      aria-expanded={open}
                      aria-controls={open ? `nav-${item.id}` : undefined}
                      className={cn(
                        "flex min-h-11 md:min-h-0 w-full items-center gap-2.5 rounded-[6px] px-2.5 py-[7px] text-[13.5px] text-ink-2",
                        "hover:bg-panel-2 hover:text-ink [&:hover_.ic-wrap]:text-ink-2",
                        childActive && !open && "bg-accent-soft text-accent-ink font-medium",
                      )}
                    >
                      <span className="ic-wrap text-ink-3 shrink-0">{IconFn ? IconFn({ size: 16 }) : null}</span>
                      <span className="flex-1 text-left">{item.label}</span>
                      {!open && childBadge > 0 && (
                        <span className="bg-ink text-bg font-mono font-medium text-center min-w-[20px] px-1.5 rounded-[10px] text-[10.5px]">
                          {childBadge}
                        </span>
                      )}
                      <span className={cn("text-ink-4 transition-transform", open ? "rotate-0" : "-rotate-90")}>
                        <Icons.caretDown size={12} />
                      </span>
                    </button>
                    {open && (
                      <div id={`nav-${item.id}`} className="ml-[13px] border-l border-line pl-2 mt-0.5 mb-1">
                        {item.children.map((child) => (
                          <NavLeaf key={child.id} item={child} pathname={pathname} collapsed={false} badge={badges?.[child.id] ?? child.badge} nested />
                        ))}
                      </div>
                    )}
                  </div>
                );
              }
              return <NavLeaf key={item.id} item={item} pathname={pathname} collapsed={collapsed} badge={badges?.[item.id] ?? item.badge} />;
            })}
          </div>
        ))}
      </nav>

      {/* Usage. The pricing page sells an included volume per month; this is
          the running count against it, always one glance away and linking to
          the page where the number can be changed. Hidden when unmetered:
          self-host and operator accounts have no ceiling to draw. */}
      {quota && !collapsed && (
        <Link
          href="/settings/billing"
          className="block border-t border-line px-4 py-2.5 hover:bg-panel-2"
        >
          <div className="flex items-baseline justify-between text-[11px] text-ink-3 mb-1.5">
            {/* Without a plan the meter is the month's free drafts, and the
                line is a button, not a status: "No active plan" told people
                something and asked nothing (the first outside signup left
                without ever seeing a plan). Pluralised off the limit, which
                went 1 -> 7 on 2026-09-06 and left this reading "Free draft"
                above "0 / 7". */}
            <span>{quota.planEnded ? "Articles drafted" : quota.noPlan ? plural(quota.limit, "free draft") : "Articles this month"}</span>
            <span className="font-mono tabular-nums">{quota.figure}</span>
          </div>
          <div className="h-1 rounded-full bg-panel-2 overflow-hidden">
            <div
              className={cn(
                "h-full rounded-full",
                quota.fraction >= 1 ? "bg-err" : "bg-accent",
              )}
              style={{ width: `${Math.min(100, quota.fraction * 100)}%` }}
            />
          </div>
          {quota.noPlan && (
            <div className="mt-2 rounded-[6px] bg-accent px-2.5 py-1.5 text-center text-[11.5px] font-medium text-white">
              {quota.trialEligible ? "Start 7-day trial" : "Choose a plan"}
            </div>
          )}
          {quota.trialLabel && (
            <div className="mt-1.5 text-[11px] text-ink-3">{quota.trialLabel}</div>
          )}
        </Link>
      )}

      {/* Footer: the account block opens upward into the account menu, which
          took over the guide, settings and sign-out icon buttons that used to
          sit unlabelled beside the name. */}
      <div
        className={cn(
          "border-t border-line py-2 flex items-center",
          collapsed ? "flex-col gap-1" : "pr-2",
        )}
      >
        <div className="flex-1 min-w-0">
          <AccountMenu
            userName={userName}
            userInitials={userInitials}
            userId={userId}
            userEmail={userEmail}
            userProfileName={userProfileName}
            subtitle={
              [
                role ? role.charAt(0).toUpperCase() + role.slice(1) : null,
                typeof memberCount === "number" ? plural(memberCount, "member") : null,
              ]
                .filter(Boolean)
                .join(" · ") || null
            }
            collapsed={collapsed}
            openGuide={onboarding?.openGuide}
          />
        </div>
        {/* Light or dark. Persisted per browser; the root layout's inline
            script applies it before paint (lib/theme.ts). */}
        <ThemeToggle />
      </div>
    </aside>
    </TooltipProvider>
  );
}

function subscribeToSidebar(change: () => void) {
  window.addEventListener("storage", change);
  window.addEventListener("sidebar-preference", change);
  return () => {
    window.removeEventListener("storage", change);
    window.removeEventListener("sidebar-preference", change);
  };
}

// A null server snapshot keeps the first client render identical to the HTML.
// Keep controls usable for the current visit even if storage is blocked.
function useSidebarPreference(key: string) {
  const [temporary, setTemporary] = useState<string | null>(null);
  const stored = useSyncExternalStore(subscribeToSidebar, () => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }, () => null);

  function save(value: string) {
    try {
      localStorage.setItem(key, value);
      setTemporary(null);
      window.dispatchEvent(new Event("sidebar-preference"));
    } catch {
      setTemporary(value);
    }
  }
  return [temporary ?? stored, save] as const;
}

function readGroups(raw: string | null): string[] {
  try {
    const groups: unknown = raw && JSON.parse(raw);
    return Array.isArray(groups) ? groups.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function isActivePath(pathname: string, item: NavItem): boolean {
  if (item.also?.some((prefix) => pathname.startsWith(prefix))) return true;
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(item.href + "/");
}

/**
 * One nav row. Shared by top-level items and the children of an expandable
 * group so the two cannot drift in look or behaviour.
 */
function NavLeaf({
  item,
  pathname,
  collapsed,
  badge,
  nested = false,
}: {
  item: NavItem;
  pathname: string;
  collapsed: boolean;
  badge?: number;
  nested?: boolean;
}) {
  const IconFn = iconMap[item.icon];
  const isActive = isActivePath(pathname, item);

  // Listed so the shape of the product is visible, not clickable because it
  // does not work yet (2026-09-02).
  if (item.soon) {
    return (
      <div
        title="Being built. Listed so you know it is coming, not because it works yet."
        className="flex cursor-not-allowed items-center gap-2.5 rounded-[7px] px-2.5 py-[7px] text-[13px] text-ink-4"
      >
        <span className="ic-wrap shrink-0 text-ink-4">{IconFn ? IconFn({ size: 16 }) : null}</span>
        {!collapsed && (
          <>
            <span className="flex-1">{item.label}</span>
            <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-ink-4">soon</span>
          </>
        )}
      </div>
    );
  }

  const link = (
    <Link
      href={item.href}
      aria-label={collapsed ? item.label : undefined}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex min-h-11 md:min-h-0 items-center gap-2.5 rounded-[6px] text-ink-2 w-full relative",
        nested ? "py-[5px] text-[13px]" : "py-[7px] text-[13.5px]",
        collapsed ? "justify-center px-0" : "px-2.5",
        "hover:bg-panel-2 hover:text-ink [&:hover_.ic-wrap]:text-ink-2",
        isActive && "bg-accent-soft text-accent-ink font-medium [&_.ic-wrap]:text-accent-ink",
      )}
    >
      <span className="ic-wrap text-ink-3 shrink-0">{IconFn ? IconFn({ size: nested ? 14 : 16 }) : null}</span>
      {!collapsed && <span>{item.label}</span>}
      {badge != null && badge > 0 && (
        <span
          className={cn(
            "bg-ink text-bg font-mono font-medium text-center",
            collapsed
              // Collapsed there is no room for a count, so it becomes a dot:
              // still says "something here", without pretending to be legible
              // at 6px.
              ? "absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
              : "ml-auto min-w-[20px] px-1.5 rounded-[10px] text-[10.5px]",
          )}
        >
          {collapsed ? "" : badge}
        </span>
      )}
      {item.tagNew && !collapsed && (
        <span className="ml-auto px-1.5 py-px bg-accent-soft text-accent-ink rounded font-mono text-[9.5px] font-semibold tracking-[0.04em] uppercase">
          New
        </span>
      )}
    </Link>
  );

  // The label is the only thing that tells these icons apart, so collapsing
  // without a tooltip makes the nav unusable rather than compact. Radix gives
  // hover AND keyboard focus, which `title` never does.
  return collapsed ? (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">
        {item.label}
        {item.tagNew ? " · New" : ""}
      </TooltipContent>
    </Tooltip>
  ) : (
    link
  );
}
