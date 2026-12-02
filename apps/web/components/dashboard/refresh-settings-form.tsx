"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { setRefreshSettings } from "@/app/actions/refresh";

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const MAX_REFRESH_DAYS = 2;

/**
 * The per-site switch behind the Improvements page.
 *
 * Two weekdays at most, one rewrite each. Each rewrite is a model call and a
 * slot of the site's article pace, so the ceiling is stated rather than left
 * for the bill to explain. Nothing here publishes: a rewrite lands in review.
 *
 * `planMessage` is the reason the switch cannot be armed, or null when it can.
 * The server action refuses either way; this is so the page says why before
 * the click instead of after it. The sentence is composed server-side
 * (SCHEDULED_REWRITES_NEED_PLAN) because lib/billing/quota reaches
 * next/headers and cannot be imported into a client component.
 */
export function RefreshSettingsForm({
  workspaceId,
  domain,
  enabled: initialEnabled,
  days: initialDays,
  planMessage = null,
  bare = false,
}: {
  workspaceId: string;
  domain: string | null;
  enabled: boolean;
  days: number[];
  planMessage?: string | null;
  /** Inside a Settings fold, whose summary already names the section. */
  bare?: boolean;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [days, setDays] = useState<number[]>(initialDays);
  const [pending, startTransition] = useTransition();

  // Off is always allowed: a plan that lapsed must not leave a switch its
  // owner cannot reach. Only arming one is refused, and it says why.
  function toggleEnabled() {
    setEnabled((v) => {
      if (!v && planMessage) {
        toast.message(planMessage);
        return v;
      }
      return !v;
    });
  }

  function toggleDay(day: number) {
    setDays((prev) => {
      if (prev.includes(day)) return prev.filter((d) => d !== day);
      if (prev.length >= MAX_REFRESH_DAYS) {
        toast.message(`At most ${MAX_REFRESH_DAYS} days: one improvement per scheduled day.`);
        return prev;
      }
      return [...prev, day].sort();
    });
  }

  function save() {
    startTransition(async () => {
      try {
        await setRefreshSettings(workspaceId, { enabled, days });
        toast.success(
          enabled && days.length
            ? `Rewrites on ${days.map((d) => DAY_LABELS[d]).join(" and ")}`
            : enabled
              ? "Enabled, but no day is picked yet, so nothing will run"
              : "Scheduled rewrites are off for this workspace",
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not save");
      }
    });
  }

  const dirty = enabled !== initialEnabled || days.join() !== initialDays.join();

  return (
    <Frame bare={bare} domain={domain}>
      <p className="mb-4 text-[12.5px] leading-relaxed text-ink-3">
        One rewrite per scheduled day, from a slot of your article pace; it waits for your review and nothing
        reaches your site until you push it.
      </p>

      {planMessage ? (
        <p className="mb-4 rounded-md border border-line bg-panel-2 px-3 py-2 text-[12.5px] leading-relaxed text-ink-2">
          {planMessage}
        </p>
      ) : null}

      <div className="space-y-4 text-[13px]">
        <div className="flex items-center justify-between">
          <span className="text-ink-2">Enable</span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            onClick={toggleEnabled}
            className={`relative w-9 h-5 rounded-full transition-colors cursor-pointer ${enabled ? "bg-accent" : "bg-panel-2"}`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${enabled ? "translate-x-4" : "translate-x-0.5"}`}
            />
          </button>
        </div>

        <div>
          <span className="text-ink-3 text-[11px] uppercase tracking-[0.06em] block mb-2">
            Days (up to {MAX_REFRESH_DAYS})
          </span>
          <div className="flex gap-1.5 flex-wrap">
            {DAY_LABELS.map((label, i) => (
              <Chip key={label} label={label} active={days.includes(i)} onClick={() => toggleDay(i)} />
            ))}
          </div>
        </div>

        <Button size="sm" variant="accent" className="w-full justify-center" onClick={save} disabled={pending || !dirty}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </Frame>
  );
}

function Frame({ bare, domain, children }: { bare: boolean; domain: string | null; children: React.ReactNode }) {
  if (bare) return <div className="max-w-[560px]">{children}</div>;
  return (
    <Card className="p-5" flush>
      <h3 className="text-[13px] font-medium mb-1">Scheduled rewrites{domain ? ` for ${domain}` : ""}</h3>
      {children}
    </Card>
  );
}
