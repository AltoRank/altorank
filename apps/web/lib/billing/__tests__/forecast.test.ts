import { describe, it, expect } from "vitest";
import {
  forecastWorkspace,
  forecastAll,
  jobForSpend,
  measuredRates,
  measuredRatesFromGroups,
  DEFAULT_RATES,
  TRACK_CAP,
} from "../forecast";

const base = {
  id: "w", domain: "x.test", trackedKeywords: 0, autoGenerate: false, weeklyLimit: null,
  geoTracking: false, enabledPrompts: 0, needsFirstLook: false,
};

describe("forecastWorkspace", () => {
  it("costs nothing but the weekly backlink sync when nothing is switched on", () => {
    const f = forecastWorkspace(base);
    expect(f.monthly.serp).toBe(0);
    expect(f.monthly.generate).toBe(0);
    expect(f.monthly.geo).toBe(0);
    expect(f.monthly.backlinks).toBeCloseTo(0.05 * 4.35, 6);
  });

  it("tracks at the standard-queue rate, daily, capped like the cron", () => {
    const f = forecastWorkspace({ ...base, trackedKeywords: 1000 });
    // $0.0012 a keyword since 2026-12-21, the check for a made-up page included.
    expect(f.monthly.serp).toBeCloseTo(TRACK_CAP * 0.0012 * 30.4, 6);
  });

  it("uses the cron's default of two drafts a week when the limit is unset", () => {
    const on = forecastWorkspace({ ...base, autoGenerate: true, weeklyLimit: null });
    const per = DEFAULT_RATES.dfsPerArticle + DEFAULT_RATES.modelPerArticle;
    expect(on.monthly.generate).toBeCloseTo(2 * 4.35 * per, 6);
    // Off means off, whatever the limit says.
    expect(forecastWorkspace({ ...base, autoGenerate: false, weeklyLimit: 20 }).monthly.generate).toBe(0);
  });

  it("charges GEO only when opted in AND prompts exist, three surfaces x samples per prompt", () => {
    expect(forecastWorkspace({ ...base, geoTracking: true, enabledPrompts: 0 }).monthly.geo).toBe(0);
    const f = forecastWorkspace({ ...base, geoTracking: true, enabledPrompts: 10 });
    expect(f.monthly.geo).toBeCloseTo(10 * 3 * 5 * 0.0012 * 4.35, 6);
    const more = forecastWorkspace({ ...base, geoTracking: true, enabledPrompts: 10, geoSamples: 20 });
    expect(more.monthly.geo).toBeCloseTo(10 * 3 * 20 * 0.0012 * 4.35, 6);
  });

  it("reports the first look as a one-off, outside the monthly total", () => {
    const f = forecastWorkspace({ ...base, needsFirstLook: true });
    expect(f.oneOff).toBe(DEFAULT_RATES.firstLook);
    expect(f.total).toBeCloseTo(f.monthly.backlinks, 6);
  });
});

describe("forecastAll", () => {
  it("flags a GEO backlog when opt-ins exceed what one weekly run serves", () => {
    const ws = Array.from({ length: 5 }, (_, i) => ({ ...base, id: String(i), geoTracking: true, enabledPrompts: 1 }));
    expect(forecastAll(ws).geoBacklog).toBe(2);
  });
});

describe("jobForSpend", () => {
  const op = (provider: string, operation: string) => jobForSpend({ provider, operation });

  it("files a row under the cron that bought it, when the row says", () => {
    expect(jobForSpend({ provider: "anthropic", operation: "claude-sonnet-5", job: "cron.refresh", hasArticle: true })).toBe("refresh");
    expect(jobForSpend({ provider: "anthropic", operation: "claude-sonnet-5", job: "cron.generate", hasArticle: true })).toBe("generate");
    expect(jobForSpend({ provider: "dataforseo", operation: "/serp/google/organic/task_post", job: "cron.serp" })).toBe("serp");
    expect(jobForSpend({ provider: "dataforseo", operation: "/backlinks/backlinks/live", job: "cron.serp" })).toBe("backlinks");
    expect(jobForSpend({ provider: "dataforseo", operation: "/dataforseo_labs/google/ranked_keywords/live", job: "cron.analyze" })).toBe("analyze");
  });

  it("keeps a public tool's calls out of every scheduled job", () => {
    expect(jobForSpend({ provider: "dataforseo", operation: "/backlinks/backlinks/live", job: "public-tool.backlink-checker" })).toBeNull();
    expect(jobForSpend({ provider: "dataforseo", operation: "/serp/google/organic/live/advanced", job: "public-tool.google-rank-checker" })).toBeNull();
  });

  it("files setup's spend under the first look, never under the writer", () => {
    expect(jobForSpend({ provider: "anthropic", operation: "onboarding/business-profile", job: "onboarding" })).toBe("analyze");
    expect(jobForSpend({ provider: "dataforseo", operation: "/serp/google/organic/live/advanced", job: "onboarding" })).toBe("analyze");
    // A row from before `job`, made under a first look's budget.
    expect(jobForSpend({ provider: "anthropic", operation: "claude-sonnet-5", stage: "draft", hasArticle: true })).toBe("analyze");
  });

  it("files the editor and other unscheduled work under no cron", () => {
    expect(jobForSpend({ provider: "anthropic", operation: "editor/rewrite", job: "editor", hasArticle: true })).toBeNull();
    expect(jobForSpend({ provider: "anthropic", operation: "editor/rewrite", hasArticle: true })).toBeNull();
    expect(jobForSpend({ provider: "anthropic", operation: "claude-sonnet-5", job: "cron.publish" })).toBeNull();
  });

  describe("a row from before the job was recorded", () => {
    it("routes the queued SERP flow, including its free GETs, to serp", () => {
      expect(op("dataforseo", "/serp/google/organic/task_post")).toBe("serp");
      expect(op("dataforseo", "/serp/google/organic/tasks_ready")).toBe("serp");
      expect(op("dataforseo", "/serp/google/organic/task_get/regular/{id}")).toBe("serp");
    });
    it("routes article research and an article's model calls to generate, probes to geo", () => {
      expect(op("dataforseo", "/serp/google/organic/live/advanced")).toBe("generate");
      expect(jobForSpend({ provider: "anthropic", operation: "claude-sonnet-5", hasArticle: true })).toBe("generate");
      expect(op("dataforseo", "/ai_optimization/chat_gpt/llm_responses/live")).toBe("geo");
      expect(op("dataforseo", "/ai_optimization/chat_gpt/llm_scraper/task_post")).toBe("geo");
      expect(op("dataforseo", "/serp/google/ai_mode/task_get/advanced/{id}")).toBe("geo");
    });
    it("leaves a model call bought for no article unassigned: it was not the writer's", () => {
      expect(op("anthropic", "claude-sonnet-5")).toBeNull();
    });
    it("leaves discovery and on-demand calls unassigned", () => {
      expect(op("dataforseo", "/dataforseo_labs/google/ranked_keywords/live")).toBeNull();
      expect(op("dataforseo", "/serp/google/organic/live/regular")).toBeNull();
    });
  });
});

describe("measuredRates", () => {
  it("swaps in a unit only after three observations", () => {
    const two = [1, 2].map(() => ({ provider: "dataforseo", operation: "/backlinks/backlinks/live", costUsd: 0.03 }));
    expect(measuredRates(two).measured).toEqual([]);
    const three = [...two, two[0]];
    const r = measuredRates(three);
    expect(r.measured).toEqual(["backlinksSync"]);
    expect(r.rates.backlinksSync).toBeCloseTo(0.03, 9);
  });

  // One post carries up to a hundred keywords and has one price; each keyword
  // is then read back on its own, for free.
  it("prices a queued keyword at what the posts cost over the results read", () => {
    const post = { provider: "dataforseo", operation: "/serp/google/organic/task_post", costUsd: 0.0036 };
    const read = { provider: "dataforseo", operation: "/serp/google/organic/task_get/regular/{id}", costUsd: 0 };
    expect(measuredRates([post, read, read]).measured).toEqual([]);
    const r = measuredRates([post, read, read, read]);
    expect(r.measured).toEqual(["serpQueued"]);
    expect(r.rates.serpQueued).toBeCloseTo(0.0012, 9);
    // Reads whose post is not in the rows say nothing about the price.
    expect(measuredRates([read, read, read]).measured).toEqual([]);
  });

  // DataForSEO doubled a results page on 2026-12-21. Averaged since the first
  // recorded call, the new price would have taken months to show.
  describe("after a provider changes its price", () => {
    // One night's keywords, posted together and read back one by one.
    const queued = (recent: boolean, keywords: number, each: number) => [
      { provider: "dataforseo", operation: "/serp/google/organic/task_post", hasArticle: false, recent, priced: 1, usd: keywords * each },
      { provider: "dataforseo", operation: "/serp/google/organic/task_get/regular/{id}", hasArticle: false, recent, priced: keywords, usd: 0 },
    ];

    it("goes by the last 30 days, however many calls came before", () => {
      const { rates, measured } = measuredRatesFromGroups([...queued(false, 5000, 0.0006), ...queued(true, 3, 0.0012)], 0);
      expect(measured).toEqual(["serpQueued"]);
      expect(rates.serpQueued).toBeCloseTo(0.0012, 9);
    });

    it("goes by every recorded call while the last 30 days hold fewer than three", () => {
      const { rates } = measuredRatesFromGroups([...queued(false, 8, 0.0006), ...queued(true, 2, 0.0012)], 0);
      expect(rates.serpQueued).toBeCloseTo((8 * 0.0006 + 2 * 0.0012) / 10, 9);
    });

    it("keeps the model cost per article on every recorded call, as its articles are counted", () => {
      const model = (recent: boolean, usd: number) => ({ provider: "anthropic", operation: "claude-sonnet-5", hasArticle: true, recent, priced: 3, usd });
      expect(measuredRatesFromGroups([model(false, 0.9), model(true, 0.3)], 4).rates.modelPerArticle).toBeCloseTo(1.2 / 4, 9);
    });
  });

  it("derives the model cost per article from distinct articles, not rows", () => {
    const rows = ["a", "a", "b", "c"].map((id) => ({ provider: "anthropic", operation: "claude-sonnet-5", costUsd: 0.1, articleId: id }));
    const r = measuredRates(rows);
    // 0.4 over three articles.
    expect(r.rates.modelPerArticle).toBeCloseTo(0.4 / 3, 9);
  });

  it("leaves the editor's rewrites and the scheduled refresh out of the model cost per article", () => {
    const written = ["a", "b", "c"].map((id) => ({ provider: "anthropic", operation: "claude-sonnet-5", costUsd: 0.3, articleId: id }));
    // Twenty whole-article rewrites pressed on those drafts, quick rewrites,
    // a refresh rewrite, and a fourth article only the editor ever touched.
    const after = [
      ...Array.from({ length: 20 }, () => ({ provider: "anthropic", operation: "editor/rewrite", costUsd: 0.6, articleId: "a", job: "editor" })),
      { provider: "anthropic", operation: "editor/micro", costUsd: 0.01, articleId: "d", job: "editor" },
      { provider: "anthropic", operation: "claude-sonnet-5", costUsd: 0.5, articleId: "b", job: "cron.refresh" },
    ];
    const r = measuredRates([...written, ...after]);
    expect(r.rates.modelPerArticle).toBeCloseTo(0.3, 9);
  });
});
