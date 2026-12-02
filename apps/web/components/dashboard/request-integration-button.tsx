"use client";

import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { markRequested, subscribeRequested, wasRequested } from "@/lib/integrations/requested-store";

/**
 * POST one request to /api/integration-request. Shared by the per-platform
 * button and the "Other platform" box, so both reach us the same way.
 */
export async function sendIntegrationRequest(body: {
  integrationId: string;
  integrationName: string;
  note?: string;
}): Promise<void> {
  const res = await fetch("/api/integration-request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? "Could not send that.");
  }
}

/**
 * The state of a platform with no verified connector: instead of a disabled
 * "Connect", ask whether you want one.
 *
 * One click, no form. A note field would collect better information and would
 * be pressed by far fewer people; what we need first is the count and the
 * platform, and the reply-to on the email opens the conversation for the rest.
 * (The "Other platform" box on /connect is the one place with a note.)
 *
 * "Requested" is remembered in this browser (lib/integrations/requested-store),
 * not on the server: the route writes nothing, so the label says only that
 * this person pressed it here.
 */
export function RequestIntegrationButton({
  integrationId,
  integrationName,
  size = "sm",
  className = "w-full justify-center",
  label = "Request integration",
}: {
  integrationId: string;
  integrationName: string;
  /** Shorter in a compact row, where the name has to fit beside it. */
  label?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  // Server snapshot is false, so the first paint matches the HTML and the
  // stored answer arrives on hydration.
  const remembered = useSyncExternalStore(
    subscribeRequested,
    () => wasRequested(integrationId),
    () => false,
  );

  async function request() {
    setState("sending");
    try {
      await sendIntegrationRequest({ integrationId, integrationName });
      markRequested(integrationId);
      setState("sent");
      toast.success(`Request for ${integrationName} sent. Replies come by email.`);
    } catch (err) {
      setState("idle");
      toast.error(err instanceof Error ? err.message : "Could not send that.");
    }
  }

  if (state === "sent" || remembered) {
    return (
      <Button size={size} variant="ghost" disabled className={className}>
        Requested
      </Button>
    );
  }

  return (
    <Button
      size={size}
      variant="ghost"
      className={className}
      disabled={state === "sending"}
      onClick={request}
      title={`Ask us to set up ${integrationName}`}
    >
      {state === "sending" ? "Sending…" : label}
    </Button>
  );
}
