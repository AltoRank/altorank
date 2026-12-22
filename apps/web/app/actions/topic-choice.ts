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
import { chooseTopic, type ChooseAnswer } from "@/lib/onboarding/topic-choice";

export async function chooseFirstTopic(workspaceId: string, term: string): Promise<ChooseAnswer> {
  let auth: Awaited<ReturnType<typeof requireAuth>>;
  try {
    auth = await requireAuth(undefined, { workspaceId });
  } catch {
    return { ok: false, message: "Sign in again to continue." };
  }
  if (auth.role !== "owner" && auth.role !== "admin") return { ok: false, message: "Only the account's owner or an admin can choose the topic." };
  const viewing = await refusedWhileViewingAs("Choosing the first article's topic");
  if (viewing) return { ok: false, message: viewing };
  if (typeof term !== "string" || !term) return { ok: false, message: "Pick one of the topics." };
  return chooseTopic(createServiceClient(), { workspaceId, term, userId: auth.user.id });
}
