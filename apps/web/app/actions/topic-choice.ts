"use server";

// ---------------------------------------------------------------------------
// "Write this one": the owner picks the first article's topic
// ---------------------------------------------------------------------------
//
// Who may: an owner or an admin of the site's account, on their own session,
// never an operator viewing as them. What it does is in
// lib/onboarding/topic-choice.ts.

import { createServiceClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/require-auth";
import { refusedWhileViewingAs } from "@/lib/auth/impersonation";
import { askMoreTime, chooseTopic, type ChooseAnswer, type MoreTimeAnswer } from "@/lib/onboarding/topic-choice";

/** The person picking, or why they may not. */
async function picker(workspaceId: string): Promise<{ ok: true; userId: string } | { ok: false; message: string }> {
  let auth: Awaited<ReturnType<typeof requireAuth>>;
  try {
    auth = await requireAuth(undefined, { workspaceId });
  } catch {
    return { ok: false, message: "Sign in again to continue." };
  }
  if (auth.role !== "owner" && auth.role !== "admin") return { ok: false, message: "Only the account's owner or an admin can choose the topic." };
  const viewing = await refusedWhileViewingAs("Choosing the first article's topic");
  if (viewing) return { ok: false, message: viewing };
  return { ok: true, userId: auth.user.id };
}

export async function chooseFirstTopic(workspaceId: string, term: string): Promise<ChooseAnswer> {
  const who = await picker(workspaceId);
  if (!who.ok) return who;
  if (typeof term !== "string" || !term) return { ok: false, message: "Pick one of the topics." };
  return chooseTopic(createServiceClient(), { workspaceId, term, userId: who.userId });
}

/** "I need more time": the run waits longer before it starts on its own pick. */
export async function moreTimeToChoose(workspaceId: string): Promise<MoreTimeAnswer> {
  const who = await picker(workspaceId);
  if (!who.ok) return who;
  return askMoreTime(createServiceClient(), { workspaceId, userId: who.userId });
}
