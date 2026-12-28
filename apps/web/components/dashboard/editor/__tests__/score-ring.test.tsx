import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ScoringCheck } from "@/lib/seo/scoring";

// The tooltip's text is only in the page once it is open, which takes a
// browser. Rendered in place here, so what it says can be read.
vi.mock("@/components/ui/tooltip", () => {
  const Plain = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Tooltip: Plain, TooltipTrigger: Plain, TooltipContent: ({ children }: { children?: ReactNode }) => <aside>{children}</aside> };
});

import { ScoreRing } from "../score-ring";

const BASIS = "Weighted from keyword placement and length.";
const ring = (value: number | null, checks: ScoringCheck[] | null) => renderToStaticMarkup(<ScoreRing value={value} label="SEO" caption="On-page" checks={checks} basis={BASIS} />);

describe("ScoreRing", () => {
  it("says on hover how many of the checks behind its number ran", () => {
    const checks: ScoringCheck[] = [
      { name: "keywordInTitle", passed: true, score: 1 },
      { name: "titleLength", passed: true, score: 1 },
      { name: "readability", passed: false, score: 0, unverified: true },
    ];
    expect(ring(100, checks)).toContain("<aside>100/100. 2 of 3 checks ran, and all 2 passed. Not run: Readability.</aside>");
    expect(ring(100, checks.slice(0, 2))).toContain(`<aside>100/100. All 2 checks passed. ${BASIS}</aside>`);
  });

  it("shows a dash, not a zero, for a score nobody has", () => {
    expect(ring(null, null)).toMatch(/>—<[\s\S]*Not scored yet/);
  });
});
