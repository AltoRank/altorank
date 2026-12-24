"use client";

import { createContext, useContext, useEffect, useState } from "react";
import posthog from "posthog-js";
import { Dialog } from "@/components/ui/dialog";
import { TrialOffer } from "./trial-offer";
import { trackStep } from "@/lib/onboarding/track-step";
import { currentViewport } from "@/lib/onboarding/step-props";
import { PLAN_PRICES, TRIAL_DAYS } from "@/lib/stripe";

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
} as const;
type Action = keyof typeof prompts;
const PreviewTrial = createContext<((action: Action) => void) | null>(null);
export const usePreviewTrial = () => useContext(PreviewTrial);

/** The dashboard stays mounted behind checkout. The client never grants access. */
export function PreviewTrialProvider({ children, enabled, canBuy, site, taxAdded = false, solo = false, included }: {
  children: React.ReactNode; enabled: boolean; canBuy: boolean; site?: string;
  /** What the preview holds, from the limits themselves (lib/billing/free-limits.ts). */
  included: string;
  /** VAT is switched on for checkout (STRIPE_TAX_ENABLED), read on the server. */
  taxAdded?: boolean;
  /** Solo is on sale here (lib/stripe.ts soloOnSale), read on the server. */
  solo?: boolean;
}) {
  const [prompt, setPrompt] = useState<{ action: Action; returnTo: string } | null>(null);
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
    if (action !== "plan") trackStep("preview_action_blocked", { workspaceId: site, props: { action } });
    posthog.capture(action === "plan" ? "preview_trial_viewed" : "preview_action_blocked", { action, workspace_id: site });
    setPrompt({ action, returnTo: location.pathname + location.search });
  };
  return (
    <PreviewTrial.Provider value={enabled ? ask : null}>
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
          {canBuy ? <TrialOffer returnTo={prompt.returnTo} compact surface="preview" taxAdded={taxAdded} solo={solo} /> :
            <p className="text-sm">Ask the account owner to start the trial.</p>}
          <button type="button" className="mt-4 text-sm text-ink-2 underline underline-offset-2" onClick={() => setPrompt(null)}>
            Keep exploring for free
          </button>
        </Dialog>
      )}
    </PreviewTrial.Provider>
  );
}
