// ---------------------------------------------------------------------------
// What the Dashboard shows first, and what waits in the fold
// ---------------------------------------------------------------------------
//
// The page used to stack ten cards. The daily loop is three questions: what
// needs a yes (Next up), what to do next (Recommended actions), what was
// written (Recent articles). Those, with the stat strip, are always open.
// Search performance joins them once Search Console is connected, because it
// is the one chart that answers "is any of this working". Everything else is
// analysis someone opens on purpose, so it sits in one fold, shut by default,
// named by what is inside it.
//
// Without Search Console the four Search Console cards are not rendered at
// all: the Recommended actions strip carries the single "connect" card, which
// says what connecting unlocks. Nothing is removed, only ordered and folded.
//
// Pure, so a test can pin the order without rendering the server page.

export type DashboardSection =
  | "stats"
  | "next-up"
  | "recommended-actions"
  | "recent-articles"
  | "search-performance"
  | "workspaces"
  | "best-articles"
  | "index-coverage"
  | "cannibalization"
  | "keyword-sources";

export interface DashboardLayoutInput {
  gscConnected: boolean;
  /** One site in scope. The Search Console blocks are per site. */
  scoped: boolean;
  /** The index coverage inventory was loaded (per site only). */
  hasCoverage: boolean;
  /** Keyword source yields were loaded (per site only). */
  hasYields: boolean;
}

export interface DashboardLayout {
  /** In page order, always open. */
  open: DashboardSection[];
  /** In page order, inside the fold. Empty means no fold is rendered. */
  folded: DashboardSection[];
  /** The fold's one-line summary: the names of what is inside it. */
  foldLabel: string;
}

const LABEL: Partial<Record<DashboardSection, string>> = {
  "best-articles": "best articles",
  "index-coverage": "index coverage",
  cannibalization: "cannibalization",
  "keyword-sources": "keyword sources",
};

export function dashboardLayout(input: DashboardLayoutInput): DashboardLayout {
  const open: DashboardSection[] = ["stats", "next-up", "recommended-actions", "recent-articles"];
  if (input.gscConnected) open.push("search-performance");
  // The roster only means something across sites.
  if (!input.scoped) open.push("workspaces");

  const folded: DashboardSection[] = [];
  if (input.gscConnected && input.scoped && input.hasCoverage) {
    folded.push("best-articles", "index-coverage", "cannibalization");
  }
  if (input.hasYields) folded.push("keyword-sources");

  const names = folded.map((s) => LABEL[s]!).filter(Boolean);
  const foldLabel = names.length
    ? names.length === 1
      ? capitalise(names[0])
      : capitalise(`${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`)
    : "";
  return { open, folded, foldLabel };
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
