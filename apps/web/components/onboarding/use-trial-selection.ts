"use client";

import { useState, useSyncExternalStore } from "react";
import type { BillingInterval, SelfServePlan } from "@/lib/stripe";

type Selection = { plan: SelfServePlan; interval: BillingInterval };
const defaults: Selection = { plan: "starter", interval: "month" };

// Only these combinations can be selected in the price box. Never
// persist session IDs, credentials, prices, return URLs or payment details.
// Solo only while it is on sale: a choice kept from before it was taken off
// falls back to the default rather than opening a checkout with no price.
export function trialSelection(value: string | null, solo = false): Selection {
  switch (value) {
    case "solo:month": return solo ? { plan: "solo", interval: "month" } : defaults;
    case "solo:year": return solo ? { plan: "solo", interval: "year" } : defaults;
    case "starter:year": return { plan: "starter", interval: "year" };
    case "growth:month": return { plan: "growth", interval: "month" };
    case "growth:year": return { plan: "growth", interval: "year" };
    default: return defaults;
  }
}

function subscribe(change: () => void) {
  window.addEventListener("pageshow", change);
  return () => window.removeEventListener("pageshow", change);
}

/** Restore the offer for this tab and site after a hosted checkout round trip. */
export function useTrialSelection(workspaceId: string, solo = false) {
  const key = `altorank.trial-choice:${workspaceId}`;
  const saved = useSyncExternalStore(subscribe, () => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }, () => null);
  const [choice, setChoice] = useState<(Selection & { key: string }) | null>(null);
  const { plan, interval } = choice?.key === key ? choice : trialSelection(saved, solo);

  function choose(next: Selection) {
    setChoice({ key, ...next });
    try {
      sessionStorage.setItem(key, `${next.plan}:${next.interval}`);
    } catch {
      // The form still works in memory when the browser blocks storage.
    }
  }

  return {
    plan,
    interval,
    setPlan: (next: SelfServePlan) => choose({ plan: next, interval }),
    setInterval: (next: BillingInterval) => choose({ plan, interval: next }),
  };
}
