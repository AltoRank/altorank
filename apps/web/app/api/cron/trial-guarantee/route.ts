import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { createServiceClient } from "@/lib/supabase/server";
import { observedCron } from "@/lib/observability/cron";
import { sweepTrialGuarantee } from "@/lib/billing/trial-guarantee";
import { billingEnabled } from "@/lib/stripe";

export const maxDuration = 300;

/**
 * Daily: every trial within three days of its first charge, held to the
 * articles it was promised (lib/billing/trial-guarantee.ts). The webhook asks
 * the same question on Stripe's reminder; this is the catch-up for an event
 * that never arrived. After the morning's drafts, so they are counted.
 */
async function run(request: Request): Promise<Response> {
  if (!isAuthorizedCron(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!billingEnabled) return NextResponse.json({ checked: 0, reason: "Billing is not configured on this install" });
  return NextResponse.json(await sweepTrialGuarantee(createServiceClient()));
}

export const GET = observedCron("cron.trial-guarantee", run);
