// ---------------------------------------------------------------------------
// What a trial would write next, for the pages of a free account
// ---------------------------------------------------------------------------
//
// The free preview writes one article, and the topics chosen with it wait for
// the trial (./plan.ts `heldTopics`). The dashboard said "No more articles
// queued" over them and the calendar was a blank month, so somebody who had
// just been shown three topics could not find them again. Those screens name
// them now, from the same read the setup screen makes.
//
// One read per request, shared by the layout and the page under it. It never
// throws: a page without its next topics is still the page.

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { FREE_TIER_PACE } from "@/lib/content/pace";
import { heldTopics } from "./plan";
import { nextArticles } from "./next-articles";
import { latestRun } from "./run-store";

export interface ReadyTopics {
  /** How many topics are checked and waiting, the unnamed ones included. */
  count: number;
  /** The first few by name (`nextArticles`). */
  names: string[];
}

export const NO_READY_TOPICS: ReadyTopics = { count: 0, names: [] };

/** The site's latest run, read once per request: its `held` topics are the slow part, and the layout has read them already. */
export const siteRun = cache(async (workspaceId: string) => latestRun(await createClient(), workspaceId));

export const readyTopics = cache(async (workspaceId: string): Promise<ReadyTopics> => {
  try {
    const supabase = await createClient();
    const [{ data: site }, { data: entries }, { data: written }] = await Promise.all([
      supabase.from("workspaces").select("auto_generate_weekly_limit").eq("id", workspaceId).maybeSingle(),
      supabase
        .from("calendar_entries")
        .select("keyword, scheduled_date, article_id")
        .eq("workspace_id", workspaceId)
        .in("status", ["queue", "scheduled", "run"]),
      supabase.from("articles").select("keyword").eq("workspace_id", workspaceId),
    ]);
    // Until the free article has a row, the earliest topic is that article's,
    // which setup writes without a trial.
    if (!written?.length) return NO_READY_TOPICS;
    // A draft is linked to its day only once it is saved, so an entry whose
    // article is being written is told by its search.
    const taken = new Set((written ?? []).map((a) => String(a.keyword ?? "").trim().toLowerCase()).filter(Boolean));
    const dated = (entries ?? []).filter((e) => e.keyword && e.scheduled_date);
    const planned = dated
      .filter((e) => !e.article_id && !taken.has(String(e.keyword).trim().toLowerCase()))
      .map((e) => ({ term: e.keyword as string, date: e.scheduled_date as string }));
    const held = (await siteRun(workspaceId)).held ?? await heldTopics(
      supabase,
      workspaceId,
      (site?.auto_generate_weekly_limit as number | null | undefined) ?? FREE_TIER_PACE,
      dated.map((e) => e.scheduled_date as string),
    );
    return { count: planned.length + held.count, names: nextArticles(planned, held.topics, null) };
  } catch (err) {
    console.warn(`[ready topics] ${workspaceId}: ${err instanceof Error ? err.message : err}`);
    return NO_READY_TOPICS;
  }
});
