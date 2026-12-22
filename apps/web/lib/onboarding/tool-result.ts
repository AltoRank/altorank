// ---------------------------------------------------------------------------
// The answer to the check a signup came for, about its own site
// ---------------------------------------------------------------------------
//
// Two sources, neither of them a paid call made for this:
//
//   metadata, crawlers   one free request to the owner's site, through the
//                        free tools' own guarded fetch and readers.
//   links, rankings      the numbers the setup run fetches from the data
//                        provider for its own use, read once it has stored
//                        them (`workspace_metrics`, lib/audit/domain-analysis.ts).
//
// An answer that cannot be had is `none` and the screen shows nothing: a
// refused homepage is said elsewhere, and this card is a courtesy.
//
// Server-only: the signup event is readable by the service role alone.

import type { SupabaseClient } from "@supabase/supabase-js";
import { AI_CRAWLERS } from "@/lib/audit/agent-readiness";
import { loadRobotsTxt, robotsVerdictFor } from "@/lib/public-tools/robots";
import { safeFetch, type SafeFetch } from "@/lib/public-tools/safe-fetch";
import { looksLikeChallenge } from "@/lib/public-tools/tools/ai-crawler-simulator";
import { analyseMetadata } from "@/lib/public-tools/tools/website-metadata-checker";
import { crawlersResult, linksResult, metadataResult, rankingsResult, toolOpeningFrom, type ToolCheck, type ToolOpening, type ToolResultAnswer } from "./tool-opening";

/** Past this the signup's tool is old news: a second site added next month is not about it. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_MS = 10_000;

/** The free tool this account's signup came from, when setup can answer it. Never throws. */
export async function loadToolOpening(admin: SupabaseClient, accountId: string, now = Date.now()): Promise<ToolOpening | null> {
  try {
    const { data } = await admin
      .from("system_events")
      .select("context")
      .eq("source", "signup")
      .eq("level", "info")
      .eq("account_id", accountId)
      .gte("created_at", new Date(now - RECENT_MS).toISOString())
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    return toolOpeningFrom((data?.context as Record<string, unknown> | null) ?? null);
  } catch {
    return null;
  }
}

const NONE: ToolResultAnswer = { state: "none" };

export async function loadToolResult(
  db: SupabaseClient,
  site: { id: string; domain: string },
  check: ToolCheck,
  fetch: SafeFetch = safeFetch,
): Promise<ToolResultAnswer> {
  if (check === "links" || check === "rankings") {
    const { data, error } = await db
      .from("workspace_metrics")
      .select("authority, traffic, referring_domains, ranking_keywords")
      .eq("workspace_id", site.id)
      .order("measured_on", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return { state: "waiting" };
    const row = data as { authority: number | null; traffic: number | null; referring_domains: number | null; ranking_keywords: number | null };
    const result = check === "links" ? linksResult(site.domain, row) : rankingsResult(site.domain, row);
    return result ? { state: "ready", result } : NONE;
  }

  const url = `https://${site.domain}/`;
  const signal = AbortSignal.timeout(FETCH_MS);
  try {
    if (check === "crawlers") {
      const robots = await loadRobotsTxt(url, fetch, { signal });
      // No answer is not a rule the owner wrote.
      if (robots.state === "unreachable") return NONE;
      const blocked = AI_CRAWLERS.filter((bot) => !robotsVerdictFor(robots, bot, url).allowed);
      return {
        state: "ready",
        result: crawlersResult(site.domain, {
          blocked,
          checked: AI_CRAWLERS.length,
          google: robotsVerdictFor(robots, "Googlebot", url).allowed,
          sitemap: robots.parsed.sitemaps.length > 0,
        }),
      };
    }
    const page = await fetch(url, { signal });
    // An error or a bot-challenge page has a title too, and it is not the owner's.
    if (page.status < 200 || page.status >= 300 || looksLikeChallenge(page) || !/html/i.test(page.headers["content-type"] ?? "html")) return NONE;
    return { state: "ready", result: metadataResult(site.domain, analyseMetadata(page.body, page.url, page.headers).items) };
  } catch {
    return NONE;
  }
}
