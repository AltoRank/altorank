// How many sites each plan covers. On its own, with no imports that reach the
// database, so the trial offer can say it in the browser
// (lib/billing/trial-offer.ts); lib/billing/workspaces.ts enforces it.

import type { PlanTier } from "@/lib/stripe";

/** null = unlimited. */
export const PLAN_WORKSPACE_LIMITS: Record<PlanTier | "none", number | null> = {
  none: 1,
  solo: 1,
  starter: 3,
  growth: null,
  scale: null,
};
