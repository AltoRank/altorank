"use client";

import { Button } from "@/components/ui/button";
import { TRIAL_DAYS } from "@/lib/stripe";
import type { ReadyTopics } from "@/lib/onboarding/ready-topics";
import { NextTopicsList } from "./next-topics";
import { usePreviewTrial } from "./preview-trial";

/** Opens the trial offer over the page. Nothing outside the free preview. */
export function SeeTrialButton({ label = `See the ${TRIAL_DAYS}-day trial`, size = "sm" }: { label?: string; size?: "sm" | "md" }) {
  const ask = usePreviewTrial();
  if (!ask) return null;
  return (
    <Button size={size} variant="accent" onClick={() => ask("topics")}>
      {label}
    </Button>
  );
}

/** The calendar's line about the topics that wait for the trial. */
export function NextTopicsCard({ topics }: { topics: ReadyTopics }) {
  if (topics.names.length === 0) return null;
  return (
    <section aria-label="Ready to write" className="mb-4 flex flex-col gap-4 rounded-[10px] border border-line bg-panel px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <NextTopicsList topics={topics} />
        <p className="m-0 mt-2 text-[12.5px] leading-[1.5] text-ink-2">These topics are ready. A {TRIAL_DAYS}-day trial starts writing them, at the pace your plan sets.</p>
      </div>
      <div className="shrink-0">
        <SeeTrialButton />
      </div>
    </section>
  );
}
