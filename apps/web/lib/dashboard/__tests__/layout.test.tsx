import { describe, expect, it, vi } from "vitest";

// The Plan card's button needs the app router; the strip's markup is what is under test.
vi.mock("@/components/dashboard/plan-month-button", () => ({ PlanMonthButton: () => null }));
import { renderToStaticMarkup } from "react-dom/server";
import { dashboardLayout, type DashboardLayoutInput } from "../layout";
import { recommendedActions } from "../recommended-actions";
import { RecommendedActionsStrip } from "@/components/dashboard/recommended-actions-strip";

const GSC_SECTIONS = ["search-performance", "best-articles", "index-coverage", "cannibalization"] as const;

const site = (over: Partial<DashboardLayoutInput> = {}): DashboardLayoutInput => ({
  gscConnected: false,
  scoped: true,
  hasCoverage: true,
  hasYields: true,
  ...over,
});

describe("dashboardLayout", () => {
  it("keeps the daily loop above the fold, in order, whatever is connected", () => {
    for (const gscConnected of [false, true]) {
      const { open } = dashboardLayout(site({ gscConnected }));
      expect(open.slice(0, 4)).toEqual(["stats", "next-up", "recommended-actions", "recent-articles"]);
    }
  });

  it("without Search Console renders no Search Console card, open or folded", () => {
    const { open, folded } = dashboardLayout(site());
    for (const s of GSC_SECTIONS) {
      expect(open).not.toContain(s);
      expect(folded).not.toContain(s);
    }
    expect(folded).toEqual(["keyword-sources"]);
  });

  it("with Search Console keeps the chart open and folds the analysis", () => {
    const { open, folded, foldLabel } = dashboardLayout(site({ gscConnected: true }));
    expect(open).toContain("search-performance");
    expect(folded).toEqual(["best-articles", "index-coverage", "cannibalization", "keyword-sources"]);
    expect(foldLabel).toBe("Best articles, index coverage, cannibalization and keyword sources");
  });

  it("labels the fold by what is in it, and renders no fold when it would be empty", () => {
    expect(dashboardLayout(site()).foldLabel).toBe("Keyword sources");
    const empty = dashboardLayout(site({ hasYields: false }));
    expect(empty.folded).toEqual([]);
    expect(empty.foldLabel).toBe("");
  });

  it("keeps the workspace grid for the all-sites view only", () => {
    expect(dashboardLayout(site({ scoped: false, hasCoverage: false, hasYields: false })).open).toContain("workspaces");
    expect(dashboardLayout(site()).open).not.toContain("workspaces");
  });

  it("places every section exactly once", () => {
    const { open, folded } = dashboardLayout(site({ gscConnected: true }));
    const all = [...open, ...folded];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("the one Search Console card", () => {
  const state = { cmsConnected: false, pendingReviews: 0, scheduledCount: 0, keywordCount: 3, setupUnfinished: false };

  it("is shown exactly once when Search Console is not connected, and says what connecting unlocks", () => {
    const actions = recommendedActions({ ...state, gscConnected: false });
    const gsc = actions.filter((a) => a.id === "connect-gsc");
    expect(gsc).toHaveLength(1);
    expect(gsc[0].consequence).toMatch(/best articles, index coverage/);

    const html = renderToStaticMarkup(<RecommendedActionsStrip actions={actions} />);
    expect(html.match(/Search Console not connected/g)).toHaveLength(1);
  });

  it("is gone once Search Console is connected", () => {
    expect(recommendedActions({ ...state, gscConnected: true }).some((a) => a.id === "connect-gsc")).toBe(false);
  });
});
