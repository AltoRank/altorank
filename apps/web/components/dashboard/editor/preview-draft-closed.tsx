"use client";

import Link from "next/link";
import { usePreviewTrial } from "@/components/billing/preview-trial";
import { Button } from "@/components/ui";
import { TRIAL_DAYS } from "@/lib/stripe";

/**
 * An article the free preview keeps closed for this person, in place of a
 * 404: the preview opens the first draft, for the account's owner. A teammate
 * is told who can open it; the owner, on any other article, is offered the
 * trial where they stand.
 */
export function PreviewDraftClosed({ owner }: { owner: boolean }) {
  const askTrial = usePreviewTrial();
  return (
    <section className="mx-auto flex w-full max-w-xl flex-col gap-3 px-6 py-16" data-testid="preview-draft-closed">
      <h2 className="m-0 text-xl font-semibold text-ink">
        {owner ? "This article opens with a trial" : "Only the account owner can open this draft"}
      </h2>
      <p className="m-0 text-sm leading-relaxed text-ink-2">
        {owner
          ? "Your free preview includes your first draft. Start a trial to open and edit the others."
          : "During the free preview the first draft opens for the account owner. Once they start a trial, every draft opens for the whole team."}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
        {owner && askTrial && <Button size="sm" onClick={() => askTrial("draft")}>View {TRIAL_DAYS}-day trial</Button>}
        <Link href="/articles" className="text-accent-ink underline underline-offset-2">Back to articles</Link>
      </div>
    </section>
  );
}
