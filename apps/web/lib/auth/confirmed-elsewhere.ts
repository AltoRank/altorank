// ---------------------------------------------------------------------------
// Confirmed on another device
// ---------------------------------------------------------------------------
//
// The confirmation email carries a code and a link. A person who asked for
// the code on a laptop and tapped the link on their phone is confirmed, and
// the laptop's code page did not know (2026-12-11): the code, used up by the
// link, "did not work", and "send a new code" failed every time, because a
// confirmed address is refused a signup link. Nothing said the account was
// fine. The code page asks here, and offers a sign-in code instead.
//
// A read of one user by id, by the service role. It never throws: not
// knowing is "no", and the page behaves as it did.

import { createServiceClient } from "@/lib/supabase/server";

export async function confirmedElsewhere(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  try {
    const { data, error } = await createServiceClient().auth.admin.getUserById(userId);
    return !error && Boolean(data.user?.email_confirmed_at);
  } catch {
    return false;
  }
}
