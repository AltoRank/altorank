"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Icons } from "@/components/ui";
import { ConnectCmsDialog, isCmsType } from "@/components/dashboard/connect-cms-dialog";
import { CONNECTABLE_CMS } from "@/lib/cms/connectable";
import type { Workspace, Integration } from "@/lib/types";

interface ConnectActionsProps {
  workspaces: Workspace[];
  integrations: Integration[];
  /** From `/connect?connect=<cms>`: open the dialog on this platform's tab. */
  initialCmsType?: string | null;
  /** Integration ids this workspace is connected to: their form stays open. */
  connectedIds?: readonly string[];
}

/**
 * The Integrations page's trigger for the CMS connection dialog.
 *
 * The form itself lives in ConnectCmsDialog, because the article editor mounts
 * the same dialog rather than sending a half-edited draft to this page just to
 * have it auto-open.
 */
export function ConnectActions({ workspaces, integrations, initialCmsType, connectedIds = [] }: ConnectActionsProps) {
  // A deep link lands on the right tab, so "Connect Webflow" in the editor
  // means Webflow and not a twelve-tab picker. Anything that is not a known
  // platform is ignored rather than trusted.
  const initial = isCmsType(initialCmsType) ? initialCmsType : null;
  const [open, setOpen] = useState(Boolean(initial));
  // A tile's Reconnect links to /connect?connect=<id> from /connect itself,
  // which is a client navigation: this component stays mounted and the
  // useState above never sees the new value, so the dialog did not open.
  // Follow the parameter during render (as the dialog does for its tab).
  const [lastInitial, setLastInitial] = useState(initial);
  if (initial !== lastInitial) {
    setLastInitial(initial);
    if (initial) setOpen(true);
  }
  const router = useRouter();

  return (
    <>
      {/* "New connection" opens a credential form, so it is only offered when
          some platform has one to show a new customer. While CONNECTABLE_CMS
          is empty the page's own platform list is the way in, and the
          dialog stays mounted for Reconnect and ?connect=<id>. */}
      {CONNECTABLE_CMS.size > 0 && (
        <Button
          variant="accent"
          onClick={() => setOpen(true)}
        >
          <Icons.plus size={14} />
          New connection
        </Button>
      )}

      <ConnectCmsDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // Closing a deep-linked dialog drops the parameter, or a refresh
          // would reopen it.
          if (!next && initial) router.replace("/connect");
        }}
        workspaces={workspaces}
        integrations={integrations}
        initialCmsType={initialCmsType}
        connectedIds={connectedIds}
        onConnected={() => router.refresh()}
      />
    </>
  );
}
