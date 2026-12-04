// ---------------------------------------------------------------------------
// What a DataForSEO call can cost, before it is made
// ---------------------------------------------------------------------------
//
// Every response reports its own `cost`, which is what spend records. A first
// look's budget needs the number before the call (lib/billing/spend-scope.ts):
// it claims this estimate, and settles the reported cost once the call
// answers. So the estimate is meant to be at or above the bill - list prices,
// every row a task may return - and is corrected down at settle.
//
// List prices checked 2026-09-06 against DataForSEO's pricing pages and live
// calls (private notes, B-api-cost-efficiency): Labs $0.012 a task plus
// $0.00012 a returned row; Google Ads keyword data on the live queue $0.09 a
// task; a live organic results page $0.002 per ten results (doubled here: the
// founder's spec prices a top-10 page at $0.004); the standard queue $0.0006;
// backlinks $0.02 a call plus rows (the row rate from the 2026-10-01 bills);
// a rendered instant page $0.0051.

/** For an endpoint nobody listed here: dear enough that a first look notices. */
export const UNLISTED_TASK_USD = 0.1;

type Task = Record<string, unknown>;

const rows = (task: Task, fallback: number): number => {
  const limit = Number(task.limit);
  return Number.isFinite(limit) && limit > 0 ? limit : fallback;
};

function perTask(endpoint: string, task: Task): number {
  if (endpoint.startsWith("/dataforseo_labs/")) {
    // keyword_overview bills per keyword sent; the rest per row returned.
    const keywords = Array.isArray(task.keywords) ? task.keywords.length : 0;
    const items = endpoint.includes("/keyword_overview/") ? Math.max(1, keywords) : rows(task, 100);
    return 0.012 + 0.00012 * items;
  }
  if (endpoint.startsWith("/keywords_data/")) return endpoint.endsWith("/live") ? 0.09 : 0.06;
  if (endpoint.startsWith("/serp/")) {
    // resolve_poisoned_results is charged as one more results page, on every
    // task, whether or not Google poisoned it (dataforseo.com, 2026-11-16).
    const reference = task.resolve_poisoned_results === true ? 1 : 0;
    if (endpoint.includes("/task_post")) return 0.0012 * (1 + reference);
    const depth = Number(task.depth);
    const pages = (Number.isFinite(depth) && depth > 0 ? Math.ceil(depth / 10) : 1) + reference;
    // An asynchronous AI Overview is $0.002 more (refunded when absent), each
    // People Also Ask click $0.00015.
    const aio = task.load_async_ai_overview === true ? 0.002 : 0;
    const clicks = Number(task.people_also_ask_click_depth);
    return 0.004 * pages + aio + (Number.isFinite(clicks) && clicks > 0 ? 0.00015 * clicks : 0);
  }
  if (endpoint.startsWith("/backlinks/")) {
    const targets = task.targets && typeof task.targets === "object" ? Object.keys(task.targets as object).length : 0;
    // Billed $0.024036 for a summary and $0.031056 for 200 backlinks on the
    // proof runs of 2026-10-01: about $0.00005 a row over the $0.02, so
    // $0.00006 keeps the estimate above the bill.
    return 0.02 + 0.00006 * Math.max(rows(task, 100), targets);
  }
  if (endpoint.startsWith("/on_page/instant_pages")) return 0.006;
  // The ChatGPT and Gemini app scrapers (cron/geo): $0.0012 a task on the
  // standard queue, $0.004 live (dataforseo.com/pricing, 2026-11-04).
  if (endpoint.includes("/llm_scraper/")) return endpoint.includes("/task_post") ? 0.0012 : 0.004;
  return UNLISTED_TASK_USD;
}

/** The most `body` sent to `endpoint` should cost, in USD. */
export function estimateDataForSEOUsd(endpoint: string, body: readonly unknown[]): number {
  const tasks = (body.length ? body : [{}]).map((t) => (t && typeof t === "object" ? (t as Task) : {}));
  return tasks.reduce((sum, task) => sum + perTask(endpoint, task), 0);
}
