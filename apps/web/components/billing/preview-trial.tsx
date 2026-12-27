"use client";

import { createContext, Suspense, use, useContext, useEffect, useRef, useState } from "react";
import posthog from "posthog-js";
import { Dialog } from "@/components/ui/dialog";
import { TrialOffer } from "./trial-offer";
import { trackStep } from "@/lib/onboarding/track-step";
import { currentViewport, type PREVIEW_ACTIONS } from "@/lib/onboarding/step-props";
import { PLAN_PRICES, TRIAL_DAYS } from "@/lib/stripe";
import type { ReadyTopics } from "@/lib/onboarding/ready-topics";
import { NextTopicsList } from "./next-topics";

const prompts = {
  plan: ["Continue with AltoRank", "Keep writing, researching and publishing from this workspace."],
  draft: ["Write another article", "Your preview includes one draft. Start a trial to write more from your plan."],
  research: ["Research more keywords", "A trial unlocks fresh keyword ideas, search volume and difficulty. Your saved results stay free."],
  audit: ["Run a fresh site audit", "You have used this month's free audit. Start a trial to crawl the site again, or keep reading your saved report."],
  automate: ["Plan and automate articles", "Set a publishing schedule and generate more drafts during your trial."],
  rewrite: ["Rewrite with AI", "A trial unlocks AI editing and image generation. You can still edit and export by hand."],
  publish: ["Publish more articles", "Your preview includes one CMS delivery. Start a trial for further publishing."],
  report: ["Create more reports", "You have used this month's free reports. Start a trial to create more. The ones you have stay readable."],
  links: ["Scan for links again", "You have used today's free link scans. Start a trial to keep scanning, or try again tomorrow."],
  check: ["Check your pages again", "You have used today's free improvement checks. Start a trial to keep checking, or try again tomorrow."],
  improve: ["Improve an existing page", "A trial unlocks AI briefs and scheduled rewrites. You can still write a brief by hand."],
  invite: ["Invite more teammates", "You have reached the invites a free account can send for now. Start a trial to invite more."],
  visibility: ["Track your AI visibility", "A trial starts the weekly check of what ChatGPT, Gemini and Google AI Mode say about your site."],
  backlinks: ["Check your backlinks", "A trial unlocks backlink checks, and repeats them every week."],
  voice: ["Train your brand voice", "A trial unlocks voice training from your own writing. A trained voice stays yours to edit by hand."],
  topics: ["Have these written for you", "A trial writes your next articles. You review each one before it goes anywhere."],
  copied: ["Article copied", "Paste it into your website’s editor. It is yours to keep, with or without a trial."],
  downloaded: ["Article downloaded", "Add it to your website. It is yours to keep, with or without a trial."],
} as const;
type Action = keyof typeof prompts;
/** Offers nobody was refused anything for: opened by a click on the trial itself, or after an export that worked. */
const NOT_BLOCKED: readonly Action[] = ["plan", "topics", "copied", "downloaded"];
/** The offers about more articles, which name the ones that are ready. */
const NAMES_TOPICS: readonly Action[] = ["plan", "draft", "automate", "topics", "copied", "downloaded"];
type Exported = "copied" | "downloaded";
const PreviewTrial = createContext<((action: Action) => void) | null>(null);
export const usePreviewTrial = () => useContext(PreviewTrial);

const PreviewExported = createContext<((how: Exported) => boolean) | null>(null);
/**
 * Tell the preview an article was copied or downloaded. The first time on a
 * site, the owner is shown the trial; the export has already happened, so
 * nothing waits on it. Null outside the preview.
 */
export const usePreviewExported = () => useContext(PreviewExported);

const offeredKey = (site: string | undefined) => `altorank:export-offer:${site ?? ""}`;

function NamedTopics({ topics }: { topics: Promise<ReadyTopics> }) {
  const read = use(topics);
  return read.names.length > 0 ? <div className="mb-4"><NextTopicsList topics={read} /></div> : null;
}

/** The dashboard stays mounted behind checkout. The client never grants access. */
export function PreviewTrialProvider({ children, enabled, canBuy, site, taxAdded = false, solo = false, endsAt, topics, included }: {
  children: React.ReactNode; enabled: boolean; canBuy: boolean; site?: string;
  /** What the preview holds, from the limits themselves (lib/billing/free-limits.ts). */
  included: string;
  /** VAT is switched on for checkout (STRIPE_TAX_ENABLED), read on the server. */
  taxAdded?: boolean;
  /** Solo is on sale here (lib/stripe.ts soloOnSale), read on the server. */
  solo?: boolean;
  /** When a trial started as the page was served would end, ISO. */
  endsAt?: string;
  /** What the trial would write next, still being read when the page is sent (lib/onboarding/ready-topics.ts). */
  topics?: Promise<ReadyTopics>;
}) {
  const [prompt, setPrompt] = useState<{ action: Action; returnTo: string; endsAt?: string } | null>(null);
  // The end date is the server's, moved on by however long this tab has been
  // open: a dashboard left open overnight would name yesterday's date.
  const servedAt = useRef<number | null>(null);
  useEffect(() => {
    servedAt.current = Date.now();
  }, [endsAt]);
  useEffect(() => {
    if (!enabled || !site) return;
    trackStep("preview_opened", { workspaceId: site });
    posthog.capture("preview_opened", { workspace_id: site });
  }, [enabled, site]);
  useEffect(() => {
    if (enabled && canBuy && prompt) {
      trackStep("offer_seen", { workspaceId: site, props: { viewport: currentViewport() } });
    }
  }, [enabled, canBuy, prompt, site]);
  const ask = (action: Action) => {
    if (!NOT_BLOCKED.includes(action)) trackStep("preview_action_blocked", { workspaceId: site, props: { action: action as (typeof PREVIEW_ACTIONS)[number] } });
    posthog.capture(NOT_BLOCKED.includes(action) ? "preview_trial_viewed" : "preview_action_blocked", { action, workspace_id: site });
    const open = servedAt.current === null ? 0 : Math.max(0, Date.now() - servedAt.current);
    setPrompt({ action, returnTo: location.pathname + location.search, ...(endsAt ? { endsAt: new Date(Date.parse(endsAt) + open).toISOString() } : {}) });
  };
  // Once per site in this browser; a browser that keeps nothing is asked once
  // per visit instead.
  const offered = useRef<string | null>(null);
  const exported = (how: Exported): boolean => {
    if (!canBuy || offered.current === offeredKey(site)) return false;
    offered.current = offeredKey(site);
    try {
      if (localStorage.getItem(offeredKey(site))) return false;
      localStorage.setItem(offeredKey(site), "1");
    } catch {
      // Shown this once; the ref holds it for the visit.
    }
    ask(how);
    return true;
  };
  return (
    <PreviewTrial.Provider value={enabled ? ask : null}>
    <PreviewExported.Provider value={enabled ? exported : null}>
      {enabled && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2 text-sm text-ink-2">
          <span><strong className="text-ink">Free preview</strong> · {included}.{canBuy && ` Plans from ${PLAN_PRICES[solo ? "solo" : "starter"]} a month.`}</span>
          {canBuy ? (
            <button type="button" className="font-medium text-accent-ink underline underline-offset-2" onClick={() => ask("plan")}>
              View {TRIAL_DAYS}-day trial
            </button>
          ) : <span>Ask your account owner to start a trial.</span>}
        </div>
      )}
      {children}
      {enabled && prompt && (
        <Dialog open onOpenChange={(open) => { if (!open) setPrompt(null); }} title={prompts[prompt.action][0]} description={prompts[prompt.action][1]}
          // The card form opens inside this box: taller than a short window, its title left the screen.
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          {topics && NAMES_TOPICS.includes(prompt.action) && (
            <Suspense fallback={null}>
              <NamedTopics topics={topics} />
            </Suspense>
          )}
          {canBuy ? <TrialOffer returnTo={prompt.returnTo} compact surface="preview" taxAdded={taxAdded} solo={solo} endsAt={prompt.endsAt} /> :
            <p className="text-sm">Ask the account owner to start the trial.</p>}
          <button type="button" className="mt-4 text-sm text-ink-2 underline underline-offset-2" onClick={() => setPrompt(null)}>
            {prompt.action === "copied" || prompt.action === "downloaded" ? "Not now" : "Keep exploring for free"}
          </button>
        </Dialog>
      )}
    </PreviewExported.Provider>
    </PreviewTrial.Provider>
  );
}
