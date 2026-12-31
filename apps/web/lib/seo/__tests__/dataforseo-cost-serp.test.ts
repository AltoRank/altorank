import { describe, it, expect } from "vitest";
import { estimateDataForSEOUsd } from "@/lib/seo/dataforseo-cost";

const SERP = "/serp/google/organic/live/advanced";

describe("results page estimate", () => {
  it("prices a plain page at one page of ten", () => {
    expect(estimateDataForSEOUsd(SERP, [{ keyword: "x" }])).toBeCloseTo(0.004, 6);
  });

  it("adds the asynchronous AI Overview and each People Also Ask click", () => {
    // The estimate covers the worst case: $0.004 page (since 2026-12-21, the
    // check for a made-up page included) + $0.002 overview + $0.00015 click.
    const rich = estimateDataForSEOUsd(SERP, [{ keyword: "x", load_async_ai_overview: true, people_also_ask_click_depth: 1 }]);
    expect(rich).toBeCloseTo(0.00615, 6);
    expect(rich).toBeGreaterThanOrEqual(0.004 + 0.002 + 0.00015);
  });

  it("covers a rank check that asks for the real page, queued and live", () => {
    // Billed $0.0012 and $0.004 a keyword on 2026-12-27.
    const task = { keyword: "x", resolve_poisoned_results: true };
    expect(estimateDataForSEOUsd("/serp/google/organic/task_post", [task, task])).toBeGreaterThanOrEqual(2 * 0.0012);
    expect(estimateDataForSEOUsd("/serp/google/organic/live/regular", [task])).toBeGreaterThanOrEqual(0.004);
  });
});
