"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button, Dialog } from "@/components/ui";
import { usePreviewTrial } from "@/components/billing/preview-trial";
import { createVoiceProfile, retrainVoice } from "@/app/actions/voice";
import { VoiceManualEditor } from "./voice-manual-editor";

interface VoiceCardButtonProps {
  /** Null until the profile exists; manual editing needs something to edit. */
  profileId?: string | null;
  rules?: Record<string, unknown> | null;
  workspaceId: string;
  trained: boolean;
  hasSample: boolean;
}

export function VoiceCardButton({ workspaceId, trained, hasSample, profileId, rules }: VoiceCardButtonProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const ask = usePreviewTrial();
  const router = useRouter();

  async function handleTrain(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    try {
      const fd = new FormData(e.currentTarget);
      const sampleText = fd.get("sample_text") as string;
      // Both calls here used to end at `console.error`, so a refusal - out of
      // free drafts, account paused, card past due - was a dialog that closed
      // on nothing. The billing outcome travels as data because a thrown
      // server-action message is a hex digest in production.
      const res = await createVoiceProfile(workspaceId, sampleText);
      if (!res.ok) {
        toast.error(res.error, { duration: 12_000 });
        return;
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Voice training failed.");
    } finally {
      setPending(false);
    }
  }

  async function handleRetrain() {
    setPending(true);
    try {
      const res = await retrainVoice(workspaceId);
      if (!res.ok) {
        toast.error(res.error, { duration: 12_000 });
        return;
      }
      router.refresh();
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Voice training failed.");
    } finally {
      setPending(false);
    }
  }

  if (trained) {
    return (
      <>
        <div className="flex gap-2">
          {profileId && rules && (
            <Button
              size="sm"
              className="flex-1 justify-center"
              onClick={() => setEditing(true)}
              disabled={pending}
            >
              Edit manually
            </Button>
          )}
          {/* Renamed. This button has always re-scraped the site and asked the
              model again; calling that "Edit voice" is why there was no way to
              correct a profile the model got wrong - the only control on offer
              re-ran the thing that got it wrong. */}
          <Button
            size="sm"
            className="flex-1 justify-center"
            onClick={() => ask ? ask("voice") : handleRetrain()}
            disabled={pending}
          >
            {pending ? "Retraining…" : "Retrain"}
          </Button>
        </div>

        {editing && profileId && rules && (
          <Dialog
            open
            onOpenChange={() => setEditing(false)}
            title="Edit voice"
            description="What the writer reads when it drafts for this workspace."
          >
            <VoiceManualEditor
              profileId={profileId}
              rules={rules}
              onDone={() => setEditing(false)}
            />
          </Dialog>
        )}
      </>
    );
  }

  return (
    <>
      <Button
        size="sm"
        className="w-full justify-center"
        onClick={() => ask ? ask("voice") : setOpen(true)}
      >
        Train voice
      </Button>

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Train brand voice"
        description="Paste a writing sample and we'll extract tone, style, and structure rules."
      >
        <form onSubmit={handleTrain} className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-medium text-ink-2">Writing sample</span>
            <textarea
              name="sample_text"
              required
              rows={6}
              placeholder="Paste 2-3 paragraphs of existing content…"
              className="px-3 py-2 rounded-lg border border-line bg-panel text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-accent transition-colors resize-none"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="accent" disabled={pending}>
              {pending ? "Training…" : "Train voice"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
