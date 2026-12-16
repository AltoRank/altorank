import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { checkToolRateLimit } from "@/lib/tools/rate-limit";
import { buildGrowthPlan, normalizeDomain, DOMAIN_PATTERN, type GrowthPlan } from "@/lib/growth-plan/build";
import { json, preflight, clientIp } from "@/lib/growth-plan/http";

import { toolAccess } from "@/lib/public-tools/viewer";
import { reserveSpend } from "@/lib/public-tools/spend";
import { denied } from "@/lib/public-tools/errors";
import { withSpendJob } from "@/lib/billing/spend-scope";

// Includes the quick analysis, ranking and competitor lookups.
const GROWTH_PLAN_CENTS = 30;
export const maxDuration = 60;

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;


export async function OPTIONS(request: NextRequest) {
  return preflight(request.headers.get("origin"));
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");

  let raw = "";
  try {
    const body = (await request.json()) as { domain?: unknown };
    raw = typeof body.domain === "string" ? body.domain : "";
  } catch {
    return json({ error: "Send JSON: { \"domain\": \"example.com\" }" }, 400, origin);
  }

  const domain = normalizeDomain(raw);
  if (!DOMAIN_PATTERN.test(domain)) {
    return json({ error: "That does not look like a domain. Try example.com." }, 400, origin);
  }

  const reject = (code: Parameters<typeof denied>[0]) => {
    const { body, status, headers } = denied(code);
    return json(body, status, origin, headers);
  };
  const viewer = await toolAccess(request);
  if (typeof viewer === "string") return reject(viewer);
  const supabase = createServiceClient();

  // Cache first, before the rate limit: a cached answer costs nothing, so it
  // should not count against anyone.
  const { data: cached } = await supabase
    .from("growth_plans")
    .select("plan, created_at")
    .eq("domain", domain)
    .maybeSingle();
  if (cached && Date.now() - new Date(cached.created_at).getTime() < CACHE_TTL_MS) {
    return json({ ...(cached.plan as GrowthPlan), cached: true }, 200, origin);
  }

  if (!checkToolRateLimit("growth-plan", clientIp(request.headers), RATE_LIMIT, RATE_WINDOW_MS)) {
    return json({ error: `That is ${RATE_LIMIT} plans in an hour from this connection. Try again later.` }, 429, origin);
  }

  const decision = await reserveSpend("growth-plan", GROWTH_PLAN_CENTS, viewer, clientIp(request.headers));
  if (decision !== "allowed") return reject(decision);

  let plan: GrowthPlan;
  try {
    plan = await withSpendJob("public-tool.growth-plan", () => buildGrowthPlan(domain));
  } catch (err) {
    console.error("[growth-plan]", domain, err);
    return json({ error: "Could not build a plan for that domain right now." }, 502, origin);
  }

  // Cache a partial plan when the *site* is the reason (blocks crawlers, no
  // rank history): that is true again in an hour and retrying costs the same.
  // Do not cache when the *provider* is the reason: the first evening live,
  // DataForSEO answered 402 on an empty balance, and caching that would have
  // served a readiness-only plan for every domain for 24 hours after topping
  // up. A failed rank layer is the provider's failure; an empty one is not.
  const providerFailed = plan.layers.some((l) => l.id === "ranked" && !l.ok);
  if (!providerFailed) {
    await supabase.from("growth_plans").upsert({ domain, plan, created_at: new Date().toISOString() });
  }

  return json(plan, 200, origin);
}
