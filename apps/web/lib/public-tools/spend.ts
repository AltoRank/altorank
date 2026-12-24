import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { spendClient } from "@/lib/billing/default-spend";
import type { SupabaseClient } from "@supabase/supabase-js";
import { onFreeLimits } from "@/lib/billing/free-limits";
import type { Viewer } from "./viewer";

/**
 * What an account without a plan may run in a calendar month (UTC), on top of
 * the daily limits everyone has. Each run buys search data or a model call,
 * and three a day for ever was the one spend a free account could repeat.
 */
export const FREE_TOOL_RUNS_A_MONTH = 10;
export const FREE_GROWTH_PLANS_A_MONTH = 1;

export const DEFAULT_DAILY_CAP_CENTS = 100;
export function dailyCapCents(): number {
  const raw = process.env.PUBLIC_TOOLS_DAILY_CAP_CENTS?.trim();
  if (!raw) return process.env.STRIPE_SECRET_KEY ? DEFAULT_DAILY_CAP_CENTS : 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// Treat IPv6 privacy addresses on one /64 as one connection. URL canonicalizes
// alternate spellings and IPv4-mapped addresses before splitting the prefix.
export function networkBucket(ip: string): string {
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes("%")) return "unknown";
  const host = new URL("http://[" + ip + "]/").hostname.slice(1,-1);
  const [left, right] = host.split("::");
  const prefix = left ? left.split(":") : [];
  const suffix = right ? right.split(":") : [];
  const words = [...prefix, ...Array(8-prefix.length-suffix.length).fill("0"), ...suffix];
  if (words.slice(0,6).join(":") === "0:0:0:0:0:ffff") {
    return words.slice(6).flatMap(w => [parseInt(w,16) >> 8, parseInt(w,16) & 255]).join(".");
  }
  return words.slice(0,4).join(":");
}

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};
/** The database does not have the function yet (migration 128 not applied). */
const missing = (error: unknown) => ["PGRST202", "42883"].includes((error as { code?: string } | null)?.code ?? "");
const decisions = ["allowed", "month_cap", "month_plan_cap", "account_cap", "network_cap", "plan_cap", "daily_cap", "unavailable"] as const;
export type Decision = typeof decisions[number];

// The provider may bill a timeout or partial failure. Hold the reservation
// once execution starts. Validation failures and cache hits never reach here.
export async function reserveSpend(
  tool: string, estimateCents: number, viewer: Viewer, ip: string,
  client: RpcClient | null = spendClient() as RpcClient | null,
  free: (viewer: Viewer) => Promise<boolean> = (v) =>
    onFreeLimits(client as unknown as SupabaseClient, { accountId: v.accountId, userEmail: v.email ?? null }),
): Promise<Decision> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!client || !key) return "unavailable";
  try {
    const network = createHmac("sha256", key).update("public-tools:" + networkBucket(ip)).digest("hex");
    const run = {
      p_user: viewer.userId, p_account: viewer.accountId, p_network: network,
      p_tool: tool, p_estimate_cents: estimateCents, p_cap_cents: dailyCapCents(),
    };
    const monthly = await free(viewer);
    let { data, error } = await client.rpc("reserve_tool_run", {
      ...run, p_month_runs: monthly ? FREE_TOOL_RUNS_A_MONTH : null, p_month_plans: monthly ? FREE_GROWTH_PLANS_A_MONTH : null,
    });
    // Before migration 128: the daily limits alone, as they were.
    if (missing(error)) ({ data, error } = await client.rpc("reserve_verified_tool_run", run));
    if (!error && decisions.includes(data as Decision)) return data as Decision;
  } catch { /* Fail closed on database or configuration errors. */ }
  console.error("[public-tools] quota check unavailable", tool);
  return "unavailable";
}
