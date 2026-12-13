// ---------------------------------------------------------------------------
// A signup who left for the code and never came back
// ---------------------------------------------------------------------------
//
// Signup makes the account and the site, sends one email with a code, and
// waits. Someone who did not enter it within the hour heard nothing more,
// ever: nothing selected an unconfirmed address, and the only place one
// showed was the admin users page (2026-12-11).
//
//   about an hour later   a new link, and what happens once it is pressed.
//   about a day later     the same, once more, and that it is the last.
//
// Each once per person (`sendOnce`), only to the owner of an account made in
// the last three days whose address is still unconfirmed. An account older
// than that when this shipped is past both windows and is not written to,
// and an invited teammate is not the owner of anything and is left to the
// person who invited them.
//
// A link, not a code: the code is typed on a page that remembers the address
// for thirty minutes (lib/auth/pending-signup.ts), and by now it has
// forgotten. The link works in any browser. Making it retires the code in
// the first email, which had already expired: nothing is sent inside the
// first hour.
//
// Run from the hourly cron (app/api/cron/publish). Never throws.

import type { SupabaseClient } from "@supabase/supabase-js";
import { signupLinkFor } from "./auth-emails";
import { emailButton, emailParagraph, EMAIL_INK } from "./layout";
import { describeSendOutcome, sendOnce, type RenderedEmail } from "./send-once";

export const SIGNUP_REMINDER_FIRST = "signup_reminder_first";
export const SIGNUP_REMINDER_LAST = "signup_reminder_last";

const HOUR_MS = 60 * 60 * 1000;
/** The first: from an hour after signup, when its code has expired, for half a day. */
export const FIRST_AFTER_MS = HOUR_MS;
export const FIRST_WITHIN_MS = 12 * HOUR_MS;
/** The last: from a day after, for two more. A cron that misses an hour does not miss the email. */
export const LAST_AFTER_MS = 24 * HOUR_MS;
export const LAST_WITHIN_MS = 72 * HOUR_MS;
/** At most this many reminders a run: a burst of signups is not a burst of mail from one request. */
export const SIGNUP_REMINDER_BATCH = 25;

export type ReminderKind = "first" | "last";

/** Which reminder a signup is due, if any, from how long ago it was made. Pure. */
export function reminderDue(createdMs: number, now: number, sent: { first: boolean; last: boolean }): ReminderKind | null {
  const age = now - createdMs;
  if (!sent.last && age >= LAST_AFTER_MS && age <= LAST_WITHIN_MS) return "last";
  if (!sent.first && !sent.last && age >= FIRST_AFTER_MS && age <= FIRST_WITHIN_MS) return "first";
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderSignupReminder(url: string, email: string, opts: { domain: string | null; kind: ReminderKind; beforeTrial: boolean }): RenderedEmail {
  const site = opts.domain ?? "your site";
  return {
    subject: opts.kind === "first" ? `Your first article for ${site} is one click away` : `Still want your first article for ${site}?`,
    preheader: "Confirm your email and we start reading your site.",
    footerNote:
      `Sent to ${email} because an account was created on AltoRank with this address and it was never confirmed. ` +
      (opts.kind === "first" ? "We remind you once more tomorrow, and then stop." : "This is the last email about it.") +
      " If that was not you, ignore this email.",
    html:
      `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;color:${EMAIL_INK};">Pick up where you left off</h1>` +
      emailParagraph(`You started setting up AltoRank for <strong>${esc(site)}</strong>, and the code we sent has expired. This link confirms your email instead, on any device:`) +
      emailButton(url, "Confirm my email") +
      emailParagraph(
        `Once you are in, we read ${esc(site)} and write your first article. It takes a few minutes.` +
          (opts.beforeTrial ? " No card is asked for until you have seen your first article's title, outline and sources. The full text opens with the trial." : ""),
      ) +
      emailParagraph("The link expires in one hour. After that, enter your email on the signup page again and we send a new code."),
  };
}

type AuthAdmin = { getUserById: (id: string) => Promise<{ data: { user: { email?: string | null; email_confirmed_at?: string | null } | null }; error: unknown }> };

export interface ReminderDeps {
  /** A fresh confirmation link for an unconfirmed address; null when it was confirmed meanwhile. */
  link?: (email: string) => Promise<{ url: string; beforeTrial: boolean } | null>;
  /** The person's address and whether it is confirmed; null when they cannot be read. */
  user?: (userId: string) => Promise<{ email: string | null; confirmed: boolean } | null>;
}

async function readUser(supabase: SupabaseClient, userId: string): Promise<{ email: string | null; confirmed: boolean } | null> {
  const { data, error } = await (supabase as unknown as { auth: { admin: AuthAdmin } }).auth.admin.getUserById(userId);
  if (error || !data?.user) return null;
  return { email: data.user.email ?? null, confirmed: Boolean(data.user.email_confirmed_at) };
}

/**
 * Remind whoever is due. Returns one line per person written to, for the
 * cron's answer. Never throws: someone who cannot be read is left for the
 * next hour, which asks again inside the same window.
 */
export async function sweepSignupReminders(supabase: SupabaseClient, now: Date = new Date(), deps: ReminderDeps = {}): Promise<string[]> {
  const lines: string[] = [];
  const link = deps.link ?? ((email: string) => signupLinkFor(email, "/onboarding"));
  const userOf = deps.user ?? ((userId: string) => readUser(supabase, userId));
  try {
    const since = new Date(now.getTime() - LAST_WITHIN_MS).toISOString();
    const until = new Date(now.getTime() - FIRST_AFTER_MS).toISOString();
    const { data: accounts, error } = await supabase.from("accounts").select("id, created_at").gte("created_at", since).lt("created_at", until);
    if (error) throw new Error(error.message);
    const made = new Map((accounts ?? []).map((a) => [a.id as string, Date.parse(a.created_at as string)]));
    if (made.size === 0) return lines;

    const ids = [...made.keys()];
    const [{ data: owners, error: ownersError }, { data: sites }] = await Promise.all([
      supabase.from("account_members").select("account_id, user_id, role").in("account_id", ids).eq("role", "owner"),
      supabase.from("workspaces").select("id, account_id, domain, created_at").in("account_id", ids),
    ]);
    if (ownersError) throw new Error(ownersError.message);
    if (!owners?.length) return lines;
    const { data: sent, error: sentError } = await supabase
      .from("sent_emails")
      .select("subject_id, email_type")
      .in("email_type", [SIGNUP_REMINDER_FIRST, SIGNUP_REMINDER_LAST])
      .in("subject_id", owners.map((o) => o.user_id as string));
    // Not knowing what was sent is no reason to send it again.
    if (sentError) throw new Error(sentError.message);
    const told = new Set((sent ?? []).map((r) => `${r.subject_id}:${r.email_type}`));
    // The site the person typed last: the one a second attempt corrected to.
    const siteOf = new Map<string, { id: string; domain: string | null; at: number }>();
    for (const s of sites ?? []) {
      const at = Date.parse((s.created_at as string | null) ?? "") || 0;
      const held = siteOf.get(s.account_id as string);
      if (!held || at >= held.at) siteOf.set(s.account_id as string, { id: s.id as string, domain: (s.domain as string | null) ?? null, at });
    }

    let written = 0;
    for (const owner of owners ?? []) {
      if (written >= SIGNUP_REMINDER_BATCH) break;
      const accountId = owner.account_id as string;
      const userId = owner.user_id as string;
      const due = reminderDue(made.get(accountId) ?? NaN, now.getTime(), {
        first: told.has(`${userId}:${SIGNUP_REMINDER_FIRST}`),
        last: told.has(`${userId}:${SIGNUP_REMINDER_LAST}`),
      });
      if (!due) continue;
      try {
        const user = await userOf(userId);
        // Confirmed, gone, or unreadable: nobody to remind.
        if (!user?.email || user.confirmed) continue;
        const fresh = await link(user.email);
        if (!fresh) continue;
        const site = siteOf.get(accountId) ?? null;
        const out = await sendOnce(
          supabase,
          [user.email],
          { type: due === "first" ? SIGNUP_REMINDER_FIRST : SIGNUP_REMINDER_LAST, subjectId: userId, category: "auth", accountId, workspaceId: site?.id ?? null },
          (recipient) => renderSignupReminder(fresh.url, recipient, { domain: site?.domain ?? null, kind: due, beforeTrial: fresh.beforeTrial }),
        );
        if (out.sent > 0) written += 1;
        const line = describeSendOutcome(out);
        if (line !== "nobody to email") lines.push(`${site?.domain ?? accountId}: ${due} reminder, ${line}`);
      } catch (err) {
        console.error(`[signup-reminders] ${accountId}: ${err instanceof Error ? err.message : err}`);
      }
    }
  } catch (err) {
    console.error(`[signup-reminders] sweep: ${err instanceof Error ? err.message : err}`);
  }
  return lines;
}
