// ---------------------------------------------------------------------------
// When an account was last here, and what stops when nobody comes back
// ---------------------------------------------------------------------------
//
// An account without a plan keeps its dashboard, and the nightly jobs kept
// working for it for as long as the row existed: a Search Console and Bing pull
// every night, a crawl of the site every month. After IDLE_AFTER_DAYS without
// a visit that stops, and the next visit fetches the days that were missed.
// Accounts with a trial or a plan, self-host and operators are never idle.
//
// The visit is a day, not a log: one row per account, moved at most once a UTC
// day (account_visits, migration 128). "View as" is not a visit. Without the
// table, or when a read fails, everyone counts as here: the work goes on.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getQuota } from "@/lib/billing/quota";
import { catchUpAnalytics } from "@/lib/google/sync";

export const IDLE_AFTER_DAYS = 30;
const DAY_MS = 86_400_000;
/** Ids per request: an `in` list travels in the URL. */
const CHUNK = 100;

/**
 * Record that someone opened the dashboard today. Returns the previous visit
 * when this call is the one that moved the date, so what follows a return runs
 * once however many pages load at once; null otherwise. Never throws.
 */
export async function recordVisit(db: SupabaseClient, accountId: string, now: Date = new Date()): Promise<string | null> {
  try {
    const { data, error } = await db.from("account_visits").select("last_at").eq("account_id", accountId).maybeSingle();
    if (error) return null;
    if (!data) {
      await db.from("account_visits").insert({ account_id: accountId, last_at: now.toISOString() });
      return null;
    }
    const last = data.last_at as string;
    if (new Date(last).toISOString().slice(0, 10) >= now.toISOString().slice(0, 10)) return null;
    // Only from the value just read: of two loads at once, one moves it.
    const { data: moved } = await db
      .from("account_visits")
      .update({ last_at: now.toISOString() })
      .eq("account_id", accountId)
      .eq("last_at", last)
      .select("account_id");
    return moved?.length ? last : null;
  } catch {
    return null;
  }
}

/** Of these accounts, the ones with no plan that nobody has opened, or used a key of, for IDLE_AFTER_DAYS. */
export async function idleFreeAccounts(db: SupabaseClient, accountIds: readonly string[], now: Date = new Date()): Promise<Set<string>> {
  const idle = new Set<string>();
  const ids = [...new Set(accountIds.filter(Boolean))];
  const since = new Date(now.getTime() - IDLE_AFTER_DAYS * DAY_MS).toISOString();
  try {
    const quiet: string[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await db
        .from("account_visits")
        .select("account_id")
        .in("account_id", ids.slice(i, i + CHUNK))
        .lt("last_at", since);
      if (error) throw new Error(error.message);
      quiet.push(...(data ?? []).map((r) => r.account_id as string));
    }
    for (const id of quiet) {
      // Working through an API key or an AI assistant is being here too.
      const { data: keys, error } = await db.from("api_keys").select("id").eq("account_id", id).gte("last_used_at", since).limit(1);
      if (error) throw new Error(error.message);
      if (keys?.length) continue;
      if ((await getQuota(db, id, null)).reason === "no-plan") idle.add(id);
    }
  } catch (err) {
    console.warn(`[visits] could not tell which accounts are idle: ${err instanceof Error ? err.message : err}`);
  }
  return idle;
}

/** What a dashboard load does in the background: the day's visit, and after a long absence the missed Search Console days. */
export async function visited(db: SupabaseClient, accountId: string, now: Date = new Date()): Promise<void> {
  const previous = await recordVisit(db, accountId, now);
  if (!previous || now.getTime() - new Date(previous).getTime() < IDLE_AFTER_DAYS * DAY_MS) return;
  try {
    const { data: sites } = await db.from("workspaces").select("id").eq("account_id", accountId);
    for (const site of sites ?? []) await catchUpAnalytics(db, site.id as string, now);
  } catch (err) {
    console.error(`[visits] catching up account ${accountId}: ${err instanceof Error ? err.message : err}`);
  }
}
