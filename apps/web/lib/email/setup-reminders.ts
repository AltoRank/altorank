// ---------------------------------------------------------------------------
// Two people nothing else writes to, reminded once
// ---------------------------------------------------------------------------
//
// Every other email about a signup starts from something the person did: an
// address left unconfirmed (./signup-reminders.ts), a first look that failed
// (lib/onboarding/run-store.ts), a dashboard opened with a draft in it
// (./gate-followups.ts). Two kinds of signup did none of those and heard
// nothing more (2026-12-24):
//
//   never started     confirmed the address, and no first look ever ran: the
//                     tab was closed during the site read, or the account was
//                     made without a site.
//   never opened      the first article was written, the "draft ready" email
//                     went out, and nobody has opened it since. The two
//                     follow-ups count from the first visit, so without one
//                     they never begin.
//
// Each once, about a day after, and only inside a window: a signup from
// before this shipped is past it and is not written to. Owners only, and only
// while the account is before its trial. Both can be unsubscribed from.
//
// `setup_unfinished` (./schedule-events.ts) is the neighbour of the first
// one. It says "you left setup at the CMS step", which is not what happened
// to somebody whose setup never ran, so it stands down for a site told here,
// and this stands down for an account it has told.
//
// Run from the generate cron, before that sweep. Neither can fail the run.

import type { SupabaseClient } from "@supabase/supabase-js";
import { accountTrialGate } from "@/lib/billing/body-lock";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { setupFinishedElsewhere } from "@/lib/onboarding/setup-state";
import { STEP_EVENT_SOURCE } from "@/lib/onboarding/step-names";
import { accountOwnerRecipients } from "./account-recipients";
import { ARTICLE_DRAFTED, articleUrl, beforeTrialLine, emailHeader, esc, trialGateUrl } from "./article-emails";
import { gateFollowupFacts } from "./gate-followups";
import { emailButton, emailParagraph } from "./layout";
import { describeSendOutcome, sendOnce, type RenderedEmail } from "./send-once";

export const SETUP_NOT_STARTED = "setup_not_started";
export const DRAFT_UNOPENED = "draft_unopened";

const HOUR_MS = 60 * 60 * 1000;
/** Both: from a day after, for three more. A cron that misses a morning does not miss the email. */
export const REMIND_AFTER_MS = 24 * HOUR_MS;
export const REMIND_WITHIN_MS = 96 * HOUR_MS;
/** An address can be confirmed up to this long after signup and still be reminded (the last signup reminder's window). */
const CONFIRM_WITHIN_MS = 72 * HOUR_MS;
/** At most this many of each a run. */
export const SETUP_REMINDER_BATCH = 25;

/** `setupFinishedElsewhere` leaves one site out; no site has this id, so every site is asked about. */
const NO_SITE = "00000000-0000-0000-0000-000000000000";

/** Whether something that happened at `at` is due its reminder now. Pure. */
export function remindDue(at: number, now: number): boolean {
  const age = now - at;
  return age >= REMIND_AFTER_MS && age <= REMIND_WITHIN_MS;
}

/** The address is confirmed and no first look ever ran. `domain` null: the account has no site. */
export function renderSetupNotStarted(domain: string | null): RenderedEmail {
  const card = freePreviewEnabled()
    ? " You can edit and export it without a card."
    : " No card is asked for until you have seen your first article's title, outline and sources.";
  const footerNote = "Sent once, because you created an AltoRank account and setup has not run yet. This is the only reminder about it.";
  if (!domain) {
    return {
      subject: "Add your website to get your first article",
      preheader: "Your account is ready, but it has no website yet.",
      footerNote,
      html:
        emailHeader("AltoRank", "Your account has no website yet") +
        emailParagraph(`Your account is ready. Add your website and we read it, look for a topic and write your first article. It takes a few minutes.${card}`) +
        emailButton(trialGateUrl(), "Add my website"),
    };
  }
  return {
    subject: `Your first article for ${domain} has not been started`,
    preheader: "Your account is ready. Setup takes a few minutes.",
    footerNote,
    html:
      emailHeader(domain, "Your first article has not been started") +
      emailParagraph(`Your account is ready, but setup for <strong>${esc(domain)}</strong> has not run yet. Open it and we read your site, look for a topic and write your first article. It takes a few minutes.${card}`) +
      emailButton(trialGateUrl(), "Start my first article"),
  };
}

/** The first article is written and nobody has opened it. */
export function renderDraftUnopened(a: { domain: string | null; title: string; articleId: string }): RenderedEmail {
  const site = a.domain ?? "your site";
  const preview = freePreviewEnabled();
  return {
    subject: `Your first article for ${site} is waiting`,
    preheader: `“${a.title}” is written.${preview ? " You can read it without a card." : ""}`,
    footerNote: `Sent once, because we wrote an article for ${site} and it has not been opened yet. This is the only reminder about it.`,
    html:
      emailHeader(site, a.title) +
      emailParagraph(
        `This is the first article we wrote for <strong>${esc(site)}</strong>. ` +
          (preview ? "You can read it, edit it and export it without a card. Nothing publishes until you approve it." : esc(beforeTrialLine(1))),
      ) +
      emailButton(preview ? articleUrl(a.articleId) : trialGateUrl(), preview ? "Read the article" : "See your first article"),
  };
}

type AuthAdmin = { getUserById: (id: string) => Promise<{ data: { user: { email?: string | null; email_confirmed_at?: string | null } | null }; error: unknown }> };

/** The person's address and when it was confirmed; null when they cannot be read. */
type ReadUser = (userId: string) => Promise<{ email: string | null; confirmedAt: string | null } | null>;

async function readUser(supabase: SupabaseClient, userId: string): ReturnType<ReadUser> {
  const { data, error } = await (supabase as unknown as { auth: { admin: AuthAdmin } }).auth.admin.getUserById(userId);
  if (error || !data?.user) return null;
  return { email: data.user.email ?? null, confirmedAt: data.user.email_confirmed_at ?? null };
}

/** Whether a first look ever ran for this person, on any account they belong to. Throws when it cannot be read. */
async function everRan(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data: memberships, error } = await supabase.from("account_members").select("account_id").eq("user_id", userId);
  if (error) throw new Error(`could not read the person's accounts: ${error.message}`);
  const { count, error: runsError } = await supabase
    .from("onboarding_runs")
    .select("id", { count: "exact", head: true })
    .in("account_id", (memberships ?? []).map((m) => m.account_id as string));
  if (runsError) throw new Error(`could not count the person's first looks: ${runsError.message}`);
  return (count ?? 0) > 0;
}

/**
 * Remind the owners whose setup never ran. Returns one line per person
 * written to, for the cron's answer. Never throws: someone who cannot be read
 * is left for the next sweep, inside the same window.
 */
export async function sweepNeverStarted(supabase: SupabaseClient, now: Date = new Date(), deps: { user?: ReadUser } = {}): Promise<string[]> {
  const lines: string[] = [];
  const userOf = deps.user ?? ((userId: string) => readUser(supabase, userId));
  try {
    const { data: accounts, error } = await supabase
      .from("accounts")
      .select("id")
      .gte("created_at", new Date(now.getTime() - REMIND_WITHIN_MS - CONFIRM_WITHIN_MS).toISOString())
      .lt("created_at", new Date(now.getTime() - REMIND_AFTER_MS).toISOString());
    if (error) throw new Error(error.message);
    const made = (accounts ?? []).map((a) => a.id as string);
    if (!made.length) return lines;

    const [runs, sent, owners, sites] = await Promise.all([
      supabase.from("onboarding_runs").select("account_id").in("account_id", made),
      supabase.from("sent_emails").select("account_id").in("email_type", [SETUP_NOT_STARTED, "setup_unfinished"]).in("account_id", made),
      supabase.from("account_members").select("account_id, user_id").in("account_id", made).eq("role", "owner"),
      supabase.from("workspaces").select("id, account_id, domain, status, created_at").in("account_id", made).order("created_at", { ascending: true }),
    ]);
    // Not knowing whether a setup ran, or was written about, is no reason to write.
    for (const read of [runs, sent, owners, sites]) if (read.error) throw new Error(read.error.message);
    const leave = new Set([...(runs.data ?? []), ...(sent.data ?? [])].map((r) => r.account_id as string));
    // The site the person typed last: the one a second attempt corrected to.
    const siteOf = new Map((sites.data ?? []).map((s) => [s.account_id as string, s]));

    let written = 0;
    for (const owner of owners.data ?? []) {
      if (written >= SETUP_REMINDER_BATCH) break;
      const accountId = owner.account_id as string;
      const userId = owner.user_id as string;
      const site = siteOf.get(accountId) ?? null;
      if (leave.has(accountId) || site?.status === "paused") continue;
      try {
        const user = await userOf(userId);
        // Unconfirmed is ./signup-reminders.ts's person, not this one's.
        if (!user?.email || !user.confirmedAt || !remindDue(Date.parse(user.confirmedAt), now.getTime())) continue;
        if ((await accountTrialGate(supabase, accountId, null)) !== "gated") continue;
        // About the person: a teammate, or a second account made by a second
        // submit, has a working setup somewhere else.
        if ((await everRan(supabase, userId)) || (await setupFinishedElsewhere(supabase, accountId, NO_SITE))) continue;
        const domain = (site?.domain as string | null | undefined) ?? null;
        const out = await sendOnce(
          supabase,
          [user.email],
          { type: SETUP_NOT_STARTED, subjectId: userId, category: "product", accountId, workspaceId: (site?.id as string | undefined) ?? null },
          () => renderSetupNotStarted(domain),
        );
        if (out.sent > 0) written += 1;
        const line = describeSendOutcome(out);
        if (line !== "nobody to email") lines.push(`${domain ?? accountId}: setup not started, ${line}`);
      } catch (err) {
        console.error(`[setup-reminders] ${accountId}: ${err instanceof Error ? err.message : err}`);
      }
    }
  } catch (err) {
    console.error(`[setup-reminders] never started: ${err instanceof Error ? err.message : err}`);
  }
  return lines;
}

/**
 * Whether a recorded step says somebody has seen the article: opened, copied
 * or approved it, or was on the setup screen when it ended with one.
 * `preview_opened` is not here: it is kept once per site, so it may be from
 * before the article. A visit after it is in `gate_visits`. Pure.
 */
export function sawArticle(context: { step?: unknown; ending?: unknown } | null): boolean {
  const step = context?.step;
  return step === "article_opened" || step === "article_copied" || step === "article_approved" || step === "preview_draft_saved" || (step === "setup_ending_shown" && context?.ending === "article");
}

/**
 * Remind the owners of a first article nobody has opened, a day after the
 * email that said it was ready. Returns one line per site. Never throws.
 */
export async function sweepUnopenedDrafts(supabase: SupabaseClient, now: Date = new Date()): Promise<string[]> {
  const lines: string[] = [];
  try {
    // From the "draft ready" email, which a batch claims for each article too
    // (./draft-batch.ts): an owner never told about the draft is not reminded.
    const { data: told, error } = await supabase
      .from("sent_emails")
      .select("workspace_id, account_id, subject_id")
      .eq("email_type", ARTICLE_DRAFTED)
      .gte("sent_at", new Date(now.getTime() - REMIND_WITHIN_MS).toISOString())
      .lt("sent_at", new Date(now.getTime() - REMIND_AFTER_MS).toISOString());
    if (error) throw new Error(error.message);
    const sites = new Map<string, { accountId: string; articles: Set<string> }>();
    for (const t of told ?? []) {
      if (!t.workspace_id || !t.account_id) continue;
      const held = sites.get(t.workspace_id as string) ?? { accountId: t.account_id as string, articles: new Set<string>() };
      held.articles.add(t.subject_id as string);
      sites.set(t.workspace_id as string, held);
    }
    if (!sites.size) return lines;

    const ids = [...sites.keys()];
    const [visits, sent, steps] = await Promise.all([
      supabase.from("gate_visits").select("workspace_id").in("workspace_id", ids),
      supabase.from("sent_emails").select("workspace_id").eq("email_type", DRAFT_UNOPENED).in("workspace_id", ids),
      supabase.from("system_events").select("workspace_id, context").eq("source", STEP_EVENT_SOURCE).in("workspace_id", ids),
    ]);
    // Not knowing whether it was opened is no reason to say it was not.
    for (const read of [visits, sent, steps]) if (read.error) throw new Error(read.error.message);
    const leave = new Set([...(visits.data ?? []), ...(sent.data ?? []), ...(steps.data ?? []).filter((s) => sawArticle(s.context as Record<string, unknown> | null))].map((r) => r.workspace_id as string));

    let written = 0;
    for (const [workspaceId, { accountId, articles }] of sites) {
      if (written >= SETUP_REMINDER_BATCH) break;
      if (leave.has(workspaceId)) continue;
      try {
        if ((await accountTrialGate(supabase, accountId, null)) !== "gated") continue;
        const { data: ws } = await supabase.from("workspaces").select("domain, status").eq("id", workspaceId).maybeSingle();
        if (!ws || ws.status === "paused") continue;
        const facts = await gateFollowupFacts(supabase, workspaceId, (ws.domain as string | null) ?? null);
        // The first article, the one the email was about, and not on their site already.
        if (!facts || facts.live || !articles.has(facts.articleId)) continue;
        const out = await sendOnce(
          supabase,
          await accountOwnerRecipients(supabase, accountId),
          { type: DRAFT_UNOPENED, subjectId: workspaceId, category: "drafts", accountId, workspaceId },
          () => renderDraftUnopened(facts),
        );
        if (out.sent > 0) written += 1;
        const line = describeSendOutcome(out);
        if (line !== "nobody to email") lines.push(`${facts.domain ?? workspaceId}: draft not opened, ${line}`);
      } catch (err) {
        console.error(`[setup-reminders] ${workspaceId}: ${err instanceof Error ? err.message : err}`);
      }
    }
  } catch (err) {
    console.error(`[setup-reminders] unopened drafts: ${err instanceof Error ? err.message : err}`);
  }
  return lines;
}
