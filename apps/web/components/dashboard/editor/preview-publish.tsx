"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { publishPreviewArticle } from "@/app/actions/publish";
import { usePreviewTrial } from "@/components/billing/preview-trial";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { Destination } from "@/lib/publishing/destinations";
import type { Article } from "@/lib/types";

export type PreviewDelivery = "available" | "pending" | "uncertain" | "live" | "draft" | "unavailable";

export function PreviewPublish({ article, destinations, disabled, connect, delivery }: {
  article: Article; destinations: Destination[]; disabled: boolean; connect: () => void; delivery: PreviewDelivery;
}) {
  const ask = usePreviewTrial();
  const router = useRouter();
  const [selected, setSelected] = useState(destinations[0]?.id);
  const target = destinations.find((d) => d.id === selected) ?? destinations[0];
  const [confirm, setConfirm] = useState<{ target: Destination; version: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const draft = target?.publishMode === "draft";

  async function send() {
    if (!confirm || pending || disabled || confirm.version !== article.updated_at) return;
    setPending(true);
    setError("");
    try {
      const result = await publishPreviewArticle({
        articleId: article.id, destinationId: confirm.target.id, mode: confirm.target.publishMode,
        version: confirm.version, confirmed: true,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast.success(result.held ? "Saved as a CMS draft" : "Article published");
    } catch {
      setError("Delivery could not be confirmed. Check your CMS before trying again.");
    } finally {
      setPending(false);
      setConfirm(null);
      router.refresh();
    }
  }

  return (
    <div className="space-y-3 text-sm text-ink-2">
      {error && <p role="alert" className="text-err-ink">{error}</p>}
      {delivery === "pending" || delivery === "uncertain" ? (
        <p role="status">Delivery is unconfirmed. Check your CMS or contact support. We won’t send another copy.</p>
      ) : delivery === "unavailable" ? (
        <p>We couldn’t verify your publication allowance. Reload the page to try again.</p>
      ) : delivery !== "available" || article.status === "live" ? (
        <>
          <p>{delivery === "draft" ? "Sent to your CMS as a draft." : "Your free CMS delivery has been used."}</p>
          <Button size="sm" onClick={() => ask?.("publish")}>Publish more articles</Button>
        </>
      ) : article.held_by || article.status !== "review" ? (
        <p>The draft must be in review and off hold before you can publish.</p>
      ) : !target ? (
        <>
          <p>Request CMS setup for one free delivery, or export the article now. You’ll confirm before anything is sent.</p>
          <Button size="sm" onClick={connect}>Request CMS setup</Button>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1">
            Destination
            <select className="w-full rounded-md border border-line bg-panel p-2" value={target.id} onChange={(e) => setSelected(e.target.value)}>
              {destinations.map((d) => <option key={d.id} value={d.id}>{d.label} · {d.publishMode === "draft" ? "Draft" : "Live"}</option>)}
            </select>
          </label>
          <p>{draft ? "Send one draft to your CMS for free. It stays unpublished." : "Publish this article once for free. No schedule will start."}</p>
          <Button size="sm" variant="accent" disabled={disabled || pending} onClick={() => setConfirm({ target, version: article.updated_at })}>
            {draft ? "Review CMS delivery" : "Review publication"}
          </Button>
        </>
      )}
      {confirm && (
        <Dialog open title={confirm.target.publishMode === "draft" ? "Approve and send as a draft?" : "Approve and publish now?"}
          onOpenChange={(open) => { if (!pending && !open) setConfirm(null); }}>
          <p className="mb-2 font-medium">{article.title}</p>
          <p className="mb-4 text-sm">
            {confirm.target.publishMode === "draft"
              ? `Send the saved version to ${confirm.target.label} as an unpublished draft.`
              : `Publish the saved version on ${confirm.target.label} now. It may be visible to everyone immediately.`}
            {" "}This uses your one free CMS delivery.
          </p>
          {confirm.version !== article.updated_at && <p role="alert">The article changed. Close this window and review it again.</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={pending} onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="accent" disabled={disabled || pending || confirm.version !== article.updated_at} onClick={send}>
              {pending ? "Sending…" : confirm.target.publishMode === "draft" ? "Approve and send draft" : "Approve and publish now"}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
