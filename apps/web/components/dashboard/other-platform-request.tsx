"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { sendIntegrationRequest } from "./request-integration-button";

/** The id the request route receives for a platform we do not list. */
export const OTHER_PLATFORM_ID = "other";

/**
 * "Other platform? Tell us" - the end of the list on /connect.
 *
 * The named platforms are the ones people ask for most; everything else (a
 * headless CMS, a site builder, a webhook into something in-house) is typed
 * here and goes to the same route as a tile's button, with the text as the
 * request's note. Short on purpose: the reply opens the conversation.
 */
export function OtherPlatformRequest() {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = text.trim();
    if (!note) return;
    setState("sending");
    try {
      await sendIntegrationRequest({
        integrationId: OTHER_PLATFORM_ID,
        integrationName: "Other platform",
        note,
      });
      setState("sent");
      setText("");
      toast.success("Sent. We reply by email.");
    } catch (err) {
      setState("idle");
      toast.error(err instanceof Error ? err.message : "Could not send that.");
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2" aria-label="Request another platform">
      <input
        name="note"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (state === "sent") setState("idle");
        }}
        maxLength={500}
        placeholder="Which platform does your site run on?"
        aria-label="Which platform does your site run on?"
        className="flex-1 px-3 py-2 rounded-lg border border-line bg-panel text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-accent transition-colors"
      />
      <Button type="submit" size="sm" disabled={state === "sending" || !text.trim()}>
        {state === "sending" ? "Sending…" : state === "sent" ? "Sent" : "Tell us"}
      </Button>
    </form>
  );
}
