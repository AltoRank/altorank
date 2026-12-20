"use client";

import Link from "next/link";
import { usePreviewTrial } from "@/components/billing/preview-trial";
import { useWorkspace } from "@/components/dashboard/workspace-context";
import { Button } from "@/components/ui";
import { TRIAL_DAYS } from "@/lib/stripe";

/** What the notice says, for whom. Pure, so the three cases are tested as words. */
export function closedDraftWords(owner: boolean, first: boolean): { heading: string; body: string } {
  if (owner) {
    return {
      heading: "This article opens with a trial",
      body: "Your free preview includes your first draft. Start a trial to open and edit the others.",
    };
  }
  // Only the first setup draft opens in the preview, and only for the owner
  // (lib/billing/body-lock.ts). Any other article is closed to the owner too,
  // so "only the owner can open this" would be false there.
  return first
    ? {
        heading: "Only the account owner can open this draft",
        body: "During the free preview the first draft opens for the account owner. Once they start a trial, every draft opens for the whole team.",
      }
    : {
        heading: "This article opens with a trial",
        body: "The free preview opens the first draft only. Once the account owner starts a trial, every article opens for the whole team.",
      };
}

/**
 * An article the free preview keeps closed for this person, in place of a
 * 404. A teammate is told who can open it, or that it waits for a trial; the
 * owner, on any article but their first draft, is offered the trial where
 * they stand.
 */
export function PreviewDraftClosed({ owner, first, workspaceId }: { owner: boolean; first: boolean; workspaceId: string }) {
  const askTrial = usePreviewTrial();
  const { active } = useWorkspace();
  const words = closedDraftWords(owner, first);
  // The trial box sells the trial of the account in scope. Until the scope
  // has moved to this article's site (ScopeFollow, on the page), that can be
  // another account of the same person: no button until they agree.
  const inScope = active?.id === workspaceId;
  return (
    <section className="mx-auto flex w-full max-w-xl flex-col gap-3 px-6 py-16" data-testid="preview-draft-closed">
      <h2 className="m-0 text-xl font-semibold text-ink">{words.heading}</h2>
      <p className="m-0 text-sm leading-relaxed text-ink-2">{words.body}</p>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
        {owner && askTrial && inScope && <Button size="sm" onClick={() => askTrial("draft")}>View {TRIAL_DAYS}-day trial</Button>}
        <Link href="/articles" className="text-accent-ink underline underline-offset-2">Back to articles</Link>
      </div>
    </section>
  );
}
