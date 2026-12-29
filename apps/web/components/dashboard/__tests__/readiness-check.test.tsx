import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/app/actions/readiness", () => ({ checkReadiness: vi.fn() }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { ReadinessSummary } from "../readiness-check";
import type { ReadinessReport } from "@/lib/audit/readiness-report";

const report = {
  domain: "acme.example",
  result: {
    domain: "acme.example",
    score: 78,
    findings: [
      { check: "robots_reachable", passed: false, severity: "medium", detail: "server returned 403 for /robots.txt, not conclusive", inconclusive: true },
      { check: "ai_crawlers_allowed", passed: false, severity: "high", detail: "crawler rules are unknown", inconclusive: true },
      { check: "entity_schema", passed: false, severity: "high", detail: "no Organization schema" },
      { check: "single_h1", passed: false, severity: "low", detail: "2 h1 elements" },
      { check: "title_meta", passed: true, severity: "low", detail: "title and meta description present" },
    ],
  },
  proposals: [],
  notes: [],
  artifacts: [],
} satisfies ReadinessReport;

describe("the result of a readiness check", () => {
  const html = renderToStaticMarkup(<ReadinessSummary report={report} />);
  /** The text under each heading of the card. */
  const lists = Object.fromEntries(
    html.split("<h4").slice(1).map((part) => {
      const [title, list] = part.slice(part.indexOf(">") + 1).split("</h4>");
      return [title, list.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()];
    }),
  );

  it("lists a file it could not read apart from what failed and what is in place", () => {
    expect(lists).toEqual({
      "To fix": "• entity_schema no Organization schema",
      Minor: "2 h1 elements",
      "Could not be checked": "server returned 403 for /robots.txt, not conclusive crawler rules are unknown",
      "Already in place": "title and meta description present",
    });
  });

  it("counts only the checks it could decide", () => {
    expect(html).toContain("1/3");
    expect(html).not.toContain("1/5");
  });

  it("shows no number and no verdict when there is no score", () => {
    const unscored = renderToStaticMarkup(
      <TooltipProvider>
        <ReadinessSummary report={{ ...report, result: { ...report.result, score: null } }} />
      </TooltipProvider>,
    );
    expect(unscored).toContain("Not scored");
    expect(unscored).not.toMatch(/\/100|Good|Poor|null/);
  });
});
