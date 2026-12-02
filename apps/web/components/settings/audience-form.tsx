"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button, Card } from "@/components/ui";
import { saveProfile } from "@/app/actions/onboarding-wizard";
import type { BusinessProfile } from "@/lib/onboarding/business-profile";
import { withAudience } from "@/lib/onboarding/profile-shape";
import { AudienceList, CompetitorList, OfferingList } from "./audience-fields";
import { AutocompleteButton } from "./autocomplete-button";

/**
 * Offerings, audiences and competitors, with one save. The rest of the
 * profile travels along unchanged: `saveProfile` writes the whole object, and
 * the person edited only these two lists.
 */
export function AudienceForm({ workspaceId, initial, bare = false }: { workspaceId: string; initial: BusinessProfile; bare?: boolean }) {
  const router = useRouter();
  const [profile, setProfile] = useState<BusinessProfile>(initial);
  const [pending, start] = useTransition();
  const patch = (p: Partial<BusinessProfile>) => setProfile((cur) => ({ ...cur, ...p }));
  // Only the three lists are this form's; the rest of the profile is saved
  // as last saved, so the profile card above on the same page is not undone.
  const toSave = withAudience(initial, profile);
  const dirty = JSON.stringify(toSave) !== JSON.stringify(initial);

  function save() {
    start(async () => {
      try {
        await saveProfile(workspaceId, toSave);
        toast.success("Saved. The next keyword research follows these.");
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not save.");
      }
    });
  }

  const autocomplete = <AutocompleteButton workspaceId={workspaceId} profile={profile} section="audience" onFilled={setProfile} />;
  const body = (
    <>
      <p className="m-0 mb-4 text-[12.5px] leading-relaxed text-ink-3">
        These steer which keywords are worth writing for. Autocomplete fills only an empty list.
      </p>
      <div className="mb-4 rounded-[10px] border border-line bg-panel p-4">
        <OfferingList profile={profile} patch={patch} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-[10px] border border-line bg-panel p-4">
          <AudienceList profile={profile} patch={patch} />
        </div>
        <div className="rounded-[10px] border border-line bg-panel p-4">
          <CompetitorList profile={profile} patch={patch} />
        </div>
      </div>
      <div className="mt-4 flex justify-end">
        <Button variant="accent" onClick={save} disabled={pending || !dirty}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </>
  );

  // `bare` inside a Settings fold, whose summary already names the section.
  if (bare) {
    return (
      <div>
        <div className="mb-2 flex justify-end">{autocomplete}</div>
        {body}
      </div>
    );
  }
  return (
    <Card title="Audience & Competitors" meta={autocomplete}>
      {body}
    </Card>
  );
}
