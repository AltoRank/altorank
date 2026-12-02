export const APP_NAME = "AltoRank";
export const APP_DESCRIPTION =
  "SEO and AI-search content that nothing publishes without you. Keyword research, drafting, and review, a workspace per site or per client.";

export type NavGroup = {
  /**
   * The group's name. Structural, not a caption: the sidebar stopped drawing
   * these as uppercase heading rows on 2026-09-07 (four labels above fourteen
   * links was more chrome than nav) and now separates groups with spacing and
   * a hairline instead. The string stays because it is still the group's key,
   * and because it is what the group is announced as to a screen reader
   * (`aria-label` on the group in components/dashboard/sidebar.tsx). Renaming
   * one changes what assistive tech reads out, so it is not free text.
   */
  group: string;
  items: readonly NavItem[];
};

export type NavItem = {
  id: string;
  label: string;
  href: string;
  icon: string;
  badge?: number;
  tagNew?: boolean;
  /** Built but not ready to be relied on: shown, labelled, not clickable. */
  soon?: boolean;
  /** Active only on this exact path, not on paths beneath it. */
  exact?: boolean;
  /** Further path prefixes this item is active on (a detail route kept elsewhere). */
  also?: readonly string[];
  /**
   * Sub-items rendered indented under this one, expanded by default and
   * collapsible (the shape Outrank uses for its Articles group). The parent
   * row toggles; its href is where the collapsed rail sends a click.
   */
  children?: readonly NavItem[];
  /**
   * With `children`: starts folded, and opens on a click or when one of its
   * pages is on screen. For the pages a person reaches for now and then.
   */
  defaultClosed?: boolean;
};

export const DASHBOARD_NAV: NavGroup[] = [
  // The daily loop, flat: see what needs a yes, plan, read, pick keywords,
  // connect the site. Until 2026-12-02 this was fourteen rows under four
  // groups, nine of which a new account had no use for in its first week
  // (empty until Search Console, a CMS or a few weeks of data existed).
  // Everything else is one click further away under "More", not removed.
  {
    group: "Main",
    items: [
      { id: "dashboard", label: "Dashboard", href: "/dashboard", icon: "dashboard" },
      // Exact, because /content/<id> is the article editor, which belongs to
      // the list below rather than to the calendar.
      { id: "calendar", label: "Content planner", href: "/content", icon: "calendar", exact: true },
      // Its badge counts the drafts waiting for a yes, not every article
      // (app/(dashboard)/layout.tsx).
      { id: "articles", label: "Articles", href: "/articles", icon: "articles", also: ["/content/"] },
      { id: "keywords", label: "Keywords", href: "/keywords", icon: "keywords" },
      { id: "integrations", label: "Integrations", href: "/connect", icon: "integrations" },
    ],
  },
  {
    group: "More",
    items: [
      {
        id: "more",
        label: "More",
        href: "/improvements",
        icon: "sparkle",
        defaultClosed: true,
        children: [
          // Rewrites of pages that already rank, each waiting for a yes.
          { id: "improvements", label: "Improvements", href: "/improvements", icon: "refresh" },
          { id: "voice", label: "Brand voice", href: "/voice", icon: "voice" },
          { id: "linking", label: "Linking", href: "/linking", icon: "link" },
          { id: "audits", label: "Site audits", href: "/audits", icon: "search" },
          { id: "readiness", label: "Agent readiness", href: "/readiness", icon: "sparkle" },
          { id: "geo", label: "AI visibility", href: "/geo", icon: "trend" },
          { id: "reports", label: "Reports", href: "/reports", icon: "reports" },
          // Hidden by the layout while there is nothing to show.
          { id: "backlinks", label: "Backlinks", href: "/backlinks", icon: "backlinks" },
          // The roster is account management, not a daily section: the
          // sidebar switcher is where a workspace is chosen.
          { id: "workspaces", label: "Workspaces", href: "/workspaces", icon: "clients" },
        ],
      },
    ],
  },
  {
    group: "Account",
    items: [
      // One door to every settings tab, Article settings included
      // (settings-tabs.tsx), so it is active on all of /settings.
      { id: "settings", label: "Settings", href: "/settings", icon: "settings" },
    ],
  },
  // Its own group, so an operator can see at a glance that this is staff
  // tooling and not something a customer is looking at. The whole group
  // disappears for everyone else, and /admin 404s rather than trusting the
  // nav to hide it (2026-09-02).
  {
    group: "Admin only",
    items: [{ id: "admin", label: "Operations", href: "/admin", icon: "trend" }],
  },
];

export const STATUS_META: Record<string, { label: string; cls: string }> = {
  live: { label: "Live", cls: "s-ok" },
  review: { label: "In review", cls: "s-warn" },
  // Signed off, not yet sent. Both are article states the database allows
  // (migration 013) that had no label, so the pill printed the raw value.
  approved: { label: "Approved", cls: "s-ok" },
  archived: { label: "Archived", cls: "s-idle" },
  drafting: { label: "Drafting", cls: "s-run" },
  scheduled: { label: "Scheduled", cls: "s-idle" },
  error: { label: "Failed", cls: "s-err" },
  draft: { label: "Draft", cls: "s-draft" },
  on: { label: "Publishing", cls: "s-ok" },
  paused: { label: "Paused", cls: "s-draft" },
  setup: { label: "Setup", cls: "s-idle" },
  done: { label: "Published", cls: "s-ok" },
  run: { label: "Drafting", cls: "s-run" },
  queue: { label: "Queued", cls: "s-idle" },
  pending: { label: "Pending", cls: "s-warn" },
  negotiating: { label: "Negotiating", cls: "s-run" },
  lost: { label: "Lost", cls: "s-err" },
  new: { label: "New", cls: "s-idle" },
  stored: { label: "Stored", cls: "s-draft" },
  planned: { label: "Planned", cls: "s-idle" },
  shipped: { label: "Shipped", cls: "s-ok" },
};

export const AVATAR_COLORS = [
  "av-c1", "av-c2", "av-c3", "av-c4",
  "av-c5", "av-c6", "av-c7", "av-c8",
] as const;

export type AvatarColor = (typeof AVATAR_COLORS)[number];

// Mirrors OSS_REPO_PUBLIC / OSS_REPO_URL in src/constants.ts of
// AltoRank/altorank-marketing,
// which is the source of truth and carries the history. Flipped true
// 2026-08-30 when github.com/AltoRank/altorank went public. Change both.
export const OSS_REPO_PUBLIC = true;
export const OSS_REPO_URL = "https://github.com/AltoRank/altorank";
export const MARKETING_URL = "https://altorank.co";
