// ---------------------------------------------------------------------------
// The lifecycle emails: what the product tells you when it does something
// ---------------------------------------------------------------------------
//
// Before this file the app sent eight emails and skipped twelve. What it
// skipped was, almost exactly, everything that happens *after* somebody starts
// paying: an article going live, a publish failing, a card being declined, a
// plan ending, a pause running out, a key being created. The product did the
// work and said nothing, so the only way to learn that a client's post had
// failed to publish was to open the dashboard and notice.
//
// Three rules hold for every send here, and they are enforced by `sendOnce`
// rather than by remembering:
//
//   once      claimed in `sent_emails` (migration 073) before it leaves, keyed
//             by (type, subject, recipient). A retried Stripe webhook, a cron
//             that runs four times a day and a double-submitted form all
//             produce one email.
//   scoped    work on a site goes to `accountRecipients(supabase, account,
//             workspace)`, which honours `account_members.workspace_ids`; money
//             goes to `accountBillingRecipients`, which is the owners - the
//             only role that can act on it - and a new API key to
//             `accountSecurityRecipients`, owners and admins. An editor scoped
//             to one client never learns about another, and never learns what
//             the account pays.
//   quiet on  every function returns an outcome instead of throwing. All of
//   failure   these announce work that is already done and recorded; a mail
//             provider being down must not turn a published article into a
//             failed cron run.
//
// The copy is the same voice as the rest: say what happened, say what it means
// for them, link to the one place they can act, and never claim a result we
// have not measured.

import { freePreviewEnabled } from "@/lib/billing/free-preview";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accountRecipients, accountBillingRecipients, accountOwnerRecipients, accountSecurityRecipients, userEmail } from "./account-recipients";
import { appLink } from "@/lib/app-url";
import { emailButton, emailParagraph, EMAIL_INK, EMAIL_INK_2, EMAIL_INK_3 } from "./layout";
import { formatGraceDate } from "@/lib/billing/dunning";
import { FREE_DRAFTS } from "@/lib/billing/quota";
import { TRIAL_DAYS } from "@/lib/stripe";
import { formatTrialDate } from "@/lib/billing/trial";
import { trialGuaranteeLine } from "@/lib/billing/trial-offer";
import { wizardStepPath } from "@/lib/onboarding/steps";
import { sendOnce, type RenderedEmail, type SendOnceOutcome } from "./send-once";
import type { RewriteFactCheck } from "@/lib/refresh/types";
import { operatorRecipients } from "@/lib/auth/operators";
import type { EmptyPool } from "@/lib/onboarding/events";
import { beforeTrialLine, trialGateUrl } from "./article-emails";
import { fullArticleOn } from "@/lib/onboarding/full-article-switch";

/** Every string below is user data: a domain, a title, a keyword, a name. */
const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

function heading(text: string): string {
  return `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:${EMAIL_INK};">${esc(text)}</h1>`;
}

function eyebrow(text: string): string {
  return `<p style="margin:0 0 4px;font-size:12px;color:${EMAIL_INK_3};">${esc(text)}</p>`;
}

/** A quoted error or URL, wrapped so a long one does not blow the column out. */
function quoted(text: string): string {
  return `<p style="margin:0 0 14px;padding:10px 12px;background:#FAF9F7;border-radius:7px;font-size:13px;line-height:1.55;color:${EMAIL_INK_2};word-break:break-word;">${esc(text)}</p>`;
}

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

// ---------------------------------------------------------------------------
// Article lifecycle
// ---------------------------------------------------------------------------

export type DraftApprovedEmail = {
  domain: string | null;
  title: string;
  keyword: string | null;
  articleId: string;
  /** Who pressed Approve, as they are known to the account. */
  approvedBy: string;
};

/**
 * Approval is the one moment a second person needs to know about: it is the
 * gate that separates this from a content farm, and after it the article ships
 * without anybody else being asked. A colleague who edited the draft should
 * learn that it was signed off, not discover it live on the client's site.
 */
//
// What happens next is said as the code does it. Approve writes `approved`
// (approveArticle in app/actions/publish.ts), and the publish cron reads only
// `scheduled` (app/api/cron/publish/route.ts, both phases). An approved draft
// therefore waits until somebody schedules it, adds it to the queue
// (app/actions/schedule.ts) or publishes it from its page. This used to say
// it "joins the publishing queue", or name a date the cron would never act on.
export function renderDraftApproved(a: DraftApprovedEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const when = `It is not scheduled yet: it publishes once somebody schedules it or publishes it from its page.`;
  return {
    subject: `Approved for ${site}: "${a.title}"`,
    preheader: `${a.approvedBy} approved it. Not scheduled yet.`,
    footerNote: `Sent because you have access to ${site} on AltoRank.`,
    html:
      eyebrow(site) +
      heading(a.title) +
      emailParagraph(`<strong>${esc(a.approvedBy)}</strong> approved this draft. ${esc(when)}`) +
      (a.keyword ? emailParagraph(`It was written for <strong>${esc(a.keyword)}</strong>.`) : "") +
      emailButton(appLink(`/content/${a.articleId}`), "Read what was approved") +
      emailParagraph(
        `Nothing is on the site yet. Sending it back for changes on that page clears the sign-off, and it will not publish until somebody approves it again.`,
      ),
  };
}

export type ArticlePublishedEmail = {
  domain: string | null;
  title: string;
  articleId: string;
  /** The address the CMS or the verified build reported. Never a guess. */
  url: string | null;
};

/**
 * The one email a customer would actually forward to their client. It carries
 * the live URL, and only a URL something confirmed: a git publish sends this
 * after the build is verified, not when the commit lands, because a link that
 * 404s is worse than no link (see cron/publish Phase 3).
 */
export function renderArticlePublished(a: ArticlePublishedEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  return {
    subject: `Published on ${site}: "${a.title}"`,
    preheader: a.url ? `It is live at ${a.url}` : "It is live.",
    footerNote: `Sent because you have access to ${site} on AltoRank.`,
    html:
      eyebrow(site) +
      heading(a.title) +
      emailParagraph(`This is live on the site now.`) +
      (a.url
        ? emailButton(a.url, "Open the live article") +
          quoted(a.url)
        : emailParagraph(
            `The CMS did not report a public address for it, so there is no link to give here. It is published on their side.`,
          )) +
      emailParagraph(
        `<a href="${esc(appLink(`/content/${a.articleId}`))}" style="color:${EMAIL_INK_2};">The draft and its history</a> stay in AltoRank. Ranking data for it appears once Search Console has something to report, which is usually days rather than hours.`,
      ),
  };
}

/**
 * Where the account stands, for the one line the found-live email adds:
 *
 *   paying         on a plan or trialing, an operator account, or self-hosted:
 *                  rank tracking runs, and nothing is asked
 *   trial-eligible has not started its trial: one line asking for it
 *   lapsed         had its trial or a plan and has none now: one line asking
 *                  for a plan
 *   unknown        the plan could not be read: say nothing about it rather than
 *                  ask a paying customer to pay
 */
export type AccountStanding = "paying" | "trial-eligible" | "lapsed" | "unknown";

export type ArticleFoundLiveEmail = {
  domain: string | null;
  title: string;
  articleId: string;
  /** The page the nightly check found the article on. */
  url: string;
  /**
   * The term rank tracking checks from tonight, or null when it does not
   * (no term, no plan, or a term cron/serp would not select).
   */
  keyword: string | null;
  /**
   * The term goes into tracking once the account has a plan: the trial or
   * plan line may say so. False when cron/serp would not select it anyway.
   */
  tracksAfterPlan?: boolean;
  standing: AccountStanding;
};

/**
 * "We found your article live at <url>."
 *
 * A customer copied one of our drafts onto their own site and the nightly
 * check found it. Plain on purpose: say what we found and where, what happens
 * next, and how to say it is not theirs. The page is the proof, so the link
 * is the button.
 */
export function renderArticleFoundLive(a: ArticleFoundLiveEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const tracking =
    a.standing === "paying" && a.keyword
      ? emailParagraph(
          `From tonight we check where it ranks for <strong>${esc(a.keyword)}</strong> once a day. The positions show on the Keywords page.`,
        )
      : "";
  const rest = a.tracksAfterPlan
    ? "the rest of this week's articles get written, and we start checking where this one ranks."
    : "the rest of this week's articles get written.";
  const ask =
    a.standing === "trial-eligible"
      ? emailParagraph(
          `<a href="${esc(trialGateUrl())}" style="color:${EMAIL_INK};">Start your ${TRIAL_DAYS}-day trial</a> to keep the week going: ${rest}`,
        )
      : a.standing === "lapsed"
        ? emailParagraph(
            `<a href="${esc(appLink("/settings/billing"))}" style="color:${EMAIL_INK};">Choose a plan</a> to keep the week going: ${rest}`,
          )
        : "";
  return {
    subject: `We found your article live on ${site}`,
    preheader: `"${a.title}" is at ${a.url}`,
    footerNote: `Sent because you own ${site} on AltoRank.`,
    html:
      eyebrow(site) +
      heading(a.title) +
      emailParagraph(
        `We found your article live at <a href="${esc(a.url)}" style="color:${EMAIL_INK};">${esc(a.url)}</a>. Our nightly check of your site compared the page with the draft we wrote, and it is the same text, so AltoRank now counts it as published.`,
      ) +
      emailButton(a.url, "Open the page") +
      tracking +
      ask +
      emailParagraph(
        `Not yours? <a href="${esc(appLink(`/content/${a.articleId}`))}" style="color:${EMAIL_INK_2};">Open the article</a> and choose "Not my article". We put it back the way it was and never match that page to it again.`,
      ),
  };
}

export type ArticleFoundLiveOpsEmail = ArticleFoundLiveEmail & {
  /** What the owner email did, in describeSendOutcome's words. */
  ownerEmail: string;
  /** Whether the article's keyword is now in the nightly rank check. */
  tracking: string;
  /** The account's plan in the operators' words: trialing, paying, no plan... */
  account: string;
};

/**
 * The operators' note: a customer published one of our drafts. Rare and the
 * one thing worth hearing about the same day, so it is its own email rather
 * than a line in the error digest.
 */
export function renderArticleFoundLiveOps(a: ArticleFoundLiveOpsEmail): RenderedEmail {
  const site = a.domain ?? "a site";
  return {
    subject: `Found live: ${site}`,
    preheader: a.url,
    footerNote: "Sent to the AltoRank operators (ADMIN_EMAILS).",
    html:
      eyebrow(site) +
      heading(a.title) +
      emailParagraph(`The nightly check found this draft live on the customer's site.`) +
      quoted(a.url) +
      emailParagraph(
        `Account: ${esc(a.account)}. Keyword: ${a.keyword ? esc(a.keyword) : "none"}. Rank tracking: ${esc(a.tracking)}. Owner email: ${esc(a.ownerEmail)}.`,
      ) +
      emailButton(appLink(`/content/${a.articleId}`), "Open the article"),
  };
}

export type PublishFailedEmail = {
  domain: string | null;
  title: string;
  articleId: string;
  /** The adapter's or the database's own message. Not a paraphrase. */
  reason: string;
  /** Which CMS it was going to, when a destination was resolved. */
  destination: string | null;
  /** True for the git case where the commit landed but the URL never resolved. */
  committed?: boolean;
};

/**
 * A failed publish is the one thing in this product that a customer must be
 * told about rather than shown, because the failure is silent everywhere else:
 * the article is marked Failed and the calendar simply has a gap.
 *
 * Marked Failed, not "back in review": both publish cron phases write
 * `status = error` on a failed publish (app/api/cron/publish/route.ts), which
 * the Articles list labels Failed (STATUS_META in lib/constants.ts) and which
 * is outside the review queue. Retry is on the article's page
 * (retryPublishCore in lib/publishing/retry.ts).
 *
 * The reason is quoted verbatim. A paraphrase would send somebody looking at
 * the wrong thing, and these messages come from the CMS - "401 Unauthorized",
 * "category does not exist" - and say exactly what to fix.
 */
export function renderPublishFailed(a: PublishFailedEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const where = a.destination ? ` to ${a.destination}` : "";
  return {
    subject: `Could not publish to ${site}: "${a.title}"`,
    // A committed-but-unconfirmed git publish is the one case that does go
    // back to Review (the verify phase of app/api/cron/publish/route.ts).
    preheader: `${a.committed ? "Back in review." : "Marked Failed."} ${a.reason.slice(0, 90)}`,
    footerNote: `Sent because you have access to ${site} on AltoRank.`,
    html:
      eyebrow(site) +
      heading(`Publishing failed`) +
      emailParagraph(
        a.committed
          ? `<strong>${esc(a.title)}</strong> was committed to the repository, but the published address never resolved, so we cannot say where it is.`
          : `<strong>${esc(a.title)}</strong> could not be published${esc(where)}. It is marked Failed in Articles, and Retry is on its page. Nothing partial was left on the site.`,
      ) +
      emailParagraph(`What the ${a.destination ? esc(a.destination) : "connection"} said:`) +
      quoted(a.reason) +
      emailButton(appLink(`/content/${a.articleId}`), "Open the article and retry") +
      emailParagraph(
        a.committed
          ? `The content is in the repository either way. Check that the site built, and that the blog URL on the connection matches where posts actually appear, then publish again.`
          : `Retry is on that page and goes back through the same connection. If the message is about credentials, <a href="${esc(appLink("/connect"))}" style="color:${EMAIL_INK_2};">the connection settings</a> are where to fix it. Nothing else in the queue is blocked by this.`,
      ),
  };
}

export type RefreshReadyEmail = {
  domain: string | null;
  pageTitle: string;
  pageUrl: string | null;
  executionId: string;
  /** Blocks the model changed, out of the blocks it looked at. */
  changed: number;
  hunks: number;
  /** Structural checks flagged on the proposed text: headings, links, images, length (lib/refresh/validate.ts). */
  checks: number;
  /** The fact check of the proposed text: its verdict and the claims it asks a person to act on. */
  factCheck: RewriteFactCheck | null;
};

/** The fact check's result in one sentence that says what was and was not checked. */
function refreshFactCheckSentence(fc: RewriteFactCheck | null): string {
  if (!fc) return "No fact check result was stored for this rewrite, so check its figures on the review page.";
  const n = fc.flagged;
  switch (fc.verdict) {
    case "high_risk":
      return `The fact check found ${n} ${n === 1 ? "claim" : "claims"} to correct or remove before this can go live; ${n === 1 ? "it is" : "they are"} listed on the review page.`;
    case "review":
      return `The fact check found ${n} ${n === 1 ? "claim" : "claims"} to verify against ${n === 1 ? "its source" : "their sources"}; ${n === 1 ? "it is" : "they are"} listed on the review page.`;
    case "clean":
      return "The fact check verified every claim in the proposed text against the page it cites.";
    case "unchecked":
      return fc.unchecked === "nothing_to_check"
        ? "The proposed text states no figure and names no regulator or insurer, so the fact check had nothing to check."
        : "The fact check does not read this site's language, so nothing in the proposed text was checked. Check its figures by hand.";
  }
}

/**
 * A refresh proposal is a diff waiting for a person. Nothing reaches the CMS
 * until somebody accepts hunks and presses push, which is why this says
 * "proposed" everywhere and never "updated".
 *
 * The fact check and the structural checks are two different things and are
 * worded as such: the count the cron has is the structural lint, and it used
 * to be reported as "flagged by the fact check".
 */
export function renderRefreshReady(a: RefreshReadyEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const checks =
    a.checks > 0
      ? `${a.checks} structural ${a.checks === 1 ? "check was" : "checks were"} flagged (headings, links, images, length).`
      : "The structural checks (headings, links, images, length) flagged nothing.";
  const issues = `${refreshFactCheckSentence(a.factCheck)} ${checks}`;
  return {
    subject: `Improvement proposed for ${site}: "${a.pageTitle}"`,
    preheader: `${a.changed} of ${a.hunks} blocks rewritten, waiting for review.`,
    footerNote: `Sent because scheduled improvements are on for ${site}. Turn them off in that workspace's settings and these stop.`,
    html:
      eyebrow(site) +
      heading(a.pageTitle) +
      emailParagraph(
        `An existing page was reviewed against what Search Console shows it ranking for, and a rewrite is proposed: ` +
          `<strong>${a.changed} of ${a.hunks}</strong> ${a.hunks === 1 ? "block" : "blocks"} changed. ${esc(issues)}`,
      ) +
      emailParagraph(
        `Nothing has been sent to the site. The diff is block by block - accept the ones you want and leave the rest.`,
      ) +
      emailButton(appLink(`/improvements/${a.executionId}`), "Review the proposed changes") +
      (a.pageUrl
        ? emailParagraph(
            `The page as it stands today: <a href="${esc(a.pageUrl)}" style="color:${EMAIL_INK_2};">${esc(a.pageUrl)}</a>`,
          )
        : ""),
  };
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

export type PaymentFailedEmail = {
  accountName: string | null;
  planLabel: string;
  /** End of the 7-day window from lib/billing/dunning.ts. Same date the banner shows. */
  graceEndsAt: string;
  /** Formatted amount, when Stripe gave one. Never invented. */
  amount: string | null;
  /**
   * The charge that ends the trial failed (lib/billing/dunning.ts,
   * firstChargeFailed). There is no grace window, so `graceEndsAt` is not
   * quoted and nothing promises the plan keeps working.
   */
  firstCharge?: boolean;
};

/**
 * Dunning, once per failed renewal - not once per Stripe retry.
 *
 * Says the same thing the in-app banner says, from the same `payment_failed_at`
 * and the same GRACE_DAYS, because a customer who reads "your plan is on until
 * December 8" in the app and "your account is suspended" in their inbox has
 * been told two things by one company.
 *
 * No threat and no urgency device. The facts are plain enough: the card was
 * declined, the plan keeps working for a week, and here is the one button that
 * fixes it.
 */
export function renderPaymentFailed(a: PaymentFailedEmail): RenderedEmail {
  const who = a.accountName ? `${a.accountName}'s ` : "your ";
  if (a.firstCharge) {
    return {
      subject: `Your card was declined — the ${a.planLabel} plan is on hold`,
      preheader: `The trial has ended and its first charge did not go through. Update the card to start the plan.`,
      footerNote: `Sent because you manage billing for this AltoRank account.`,
      html:
        heading("The first payment did not go through") +
        emailParagraph(
          `The trial has ended, and the card on file was declined${a.amount ? ` for ${esc(a.amount)}` : ""}, so ${esc(who)}${esc(a.planLabel)} plan has not started.`,
        ) +
        emailParagraph(
          `Until the card is updated, nothing new is drafted and approving and publishing wait for the plan. The workspaces, articles, keywords and history all stay, and nothing is deleted.`,
        ) +
        emailButton(appLink("/settings/billing"), "Update the card") +
        emailParagraph(`Your bank may retry on its own; if it goes through, the plan starts and you can ignore this email.`),
    };
  }
  // `formatGraceDate` rather than this file's own formatter, so the string in
  // the inbox is character-for-character the string in the dunning banner.
  const ends = formatGraceDate(a.graceEndsAt);
  return {
    subject: `Your card was declined — ${a.planLabel} stays on until ${ends}`,
    preheader: `Update the card and nothing changes. Writing and publishing continue meanwhile.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading("The renewal payment did not go through") +
      emailParagraph(
        `The card on file was declined${a.amount ? ` for ${esc(a.amount)}` : ""}, so ${esc(who)}${esc(a.planLabel)} plan did not renew.`,
      ) +
      emailParagraph(
        `<strong>Nothing has stopped.</strong> Drafting, approving and publishing all keep working until ` +
          `<strong>${esc(ends)}</strong>. Your bank may retry on its own in that time; if it goes through, this resolves itself and you can ignore this email.`,
      ) +
      emailButton(appLink("/settings/billing"), "Update the card") +
      emailParagraph(
        `If it is still unpaid after ${esc(ends)} the account goes back to the free tier: the workspaces, articles, keywords and history all stay, and approving and publishing stop until the card is updated. Nothing is deleted at any point.`,
      ),
  };
}

export type SubscriptionCancelledEmail = {
  accountName: string | null;
  planLabel: string;
  /** When the plan actually stops, from Stripe. Null when Stripe gave no date. */
  endsAt: string | null;
  /**
   * A trial cancelled before its first charge. Drafting stops at the cancel,
   * not at `endsAt` (lib/billing/trial-hold.ts), so "until then everything
   * works as it does now" would be false for it.
   */
  trial?: boolean;
};

/**
 * The cancellation confirmation, sent from the webhook so it covers both doors:
 * our own Cancel dialog and the Stripe portal, which the Billing page links
 * straight into.
 *
 * No win-back offer here. The cancel dialog makes its one offer before the
 * confirmation (lib/billing/winback.ts), once per account; asking again in
 * the email that confirms the decision is the behaviour the one-star reviews
 * in this category are about.
 */
export function renderSubscriptionCancelled(a: SubscriptionCancelledEmail): RenderedEmail {
  if (a.trial && a.endsAt) {
    return {
      subject: `Your trial is cancelled; nothing will be charged`,
      preheader: "No new drafts from now. What was written stays readable until the trial ends.",
      footerNote: `Sent because you manage billing for this AltoRank account.`,
      html:
        heading("Your trial is cancelled") +
        emailParagraph(`The card on file will not be charged. The ${esc(a.planLabel)} trial ends on ${esc(dateLabel(a.endsAt))}.`) +
        emailParagraph(
          `Nothing new is drafted from now on. The drafts already written stay readable until ${esc(dateLabel(a.endsAt))}.`,
        ) +
        emailButton(appLink("/settings/billing"), "Keep the plan instead") +
        emailParagraph(
          `That button undoes the cancellation: drafting starts again, and the first charge is on ${esc(dateLabel(a.endsAt))}. If you meant to cancel, there is nothing else to do.`,
        ),
    };
  }
  const until = a.endsAt
    ? `You keep the ${a.planLabel} plan until ${dateLabel(a.endsAt)}.`
    : `You keep the ${a.planLabel} plan until the end of the period you have paid for.`;
  return {
    subject: a.endsAt ? `Your plan ends on ${dateLabel(a.endsAt)}` : "Your plan is set to end",
    preheader: "Nothing is deleted. Your articles and history stay readable.",
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading("Your plan is set to end") +
      emailParagraph(`${esc(until)} It will not renew after that.`) +
      emailParagraph(
        `Until then everything works as it does now. Afterwards the account goes to the free tier: every workspace, article, keyword and report stays and stays readable and exportable, and drafting and publishing stop.`,
      ) +
      emailButton(appLink("/settings/billing"), "Keep the plan instead") +
      emailParagraph(
        `That button undoes the cancellation and the plan renews as before. If you meant to do this, there is nothing else to do - you will not hear from us about it again.`,
      ),
  };
}

export type AccountPausedEmail = {
  accountName: string | null;
  /** YYYY-MM-DD, the same value written to workspaces.paused_until. */
  pausedUntil: string;
  workspaceCount: number;
};

export function renderAccountPaused(a: AccountPausedEmail): RenderedEmail {
  const until = dateLabel(`${a.pausedUntil}T00:00:00Z`);
  return {
    subject: `Paused until ${until}`,
    preheader: "Billing and writing stop. Everything you have is kept.",
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`Your account is paused until ${until}`) +
      emailParagraph(
        `${a.workspaceCount === 1 ? "Your workspace" : `All ${a.workspaceCount} of your workspaces`} stopped drafting and publishing, and Stripe will not collect again until that date.`,
      ) +
      emailParagraph(
        `Your articles, keywords, connections and settings are all kept exactly as they are. Nothing is written and nothing is charged while the pause runs.`,
      ) +
      emailButton(appLink("/settings/billing"), "End the pause early") +
      emailParagraph(
        `On ${esc(until)} the workspaces go back to drafting on their own schedule and billing resumes. We will send one reminder a few days before that happens.`,
      ),
  };
}

export type PauseEndingEmail = {
  accountName: string | null;
  pausedUntil: string;
  daysLeft: number;
};

/**
 * The reminder that matters most: a pause ends by itself, both here and at
 * Stripe, so the first sign of it for a customer who forgot would be a charge.
 * Sent a few days early so ending it or extending it is still a choice.
 */
export function renderPauseEnding(a: PauseEndingEmail): RenderedEmail {
  const until = dateLabel(`${a.pausedUntil}T00:00:00Z`);
  const days = a.daysLeft === 1 ? "tomorrow" : `in ${a.daysLeft} days`;
  return {
    subject: `Your pause ends ${days}`,
    preheader: `Writing and billing resume on ${until}.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`Your pause ends on ${until}`) +
      emailParagraph(
        `On that date your workspaces start drafting again on their own schedule, and Stripe collects the next invoice. That is ${esc(days)}.`,
      ) +
      emailParagraph(
        `If that is what you want, there is nothing to do. If it is not, the billing page is where to pause for longer or end the plan - either one is better done before the date than after it.`,
      ) +
      emailButton(appLink("/settings/billing"), "Open billing"),
  };
}

export type PlanChangedEmail = {
  fromLabel: string;
  toLabel: string;
  /** Included articles a month on the new tier; null for a plan with no ceiling. */
  articleLimit: number | null;
  upgrade: boolean;
  /**
   * The switch happened during the card trial. Nothing has been charged, so
   * there is no difference to bill and no unused part to credit.
   */
  trialing?: boolean;
  /** Articles a week that sites at Solo's own pace were raised to, when the change moved any. */
  raisedTo?: number | null;
};

/**
 * The money sentence said "Stripe has charged the difference" on an upgrade.
 * The switch is prorated onto the NEXT invoice (`create_prorations`), so
 * nothing was charged then, and during a trial nothing is charged at all.
 * The downgrade line promised that a site writing above the new pace "will
 * slow to it" when nothing changed the pace; the webhook now does
 * (paceOnDowngrade), and the sentence says so.
 */
function planChangeMoney(a: PlanChangedEmail): string {
  if (a.trialing) {
    return `Nothing has been charged: your trial carries on, and its first charge is at the ${a.toLabel} price. The new allowance applies from now.`;
  }
  return a.upgrade
    ? `The difference for the rest of this billing period, prorated, is added to your next invoice, and the new allowance applies from now.`
    : `The unused part of the old price is credited against your next invoice. The new allowance applies from now.`;
}

export function renderPlanChanged(a: PlanChangedEmail): RenderedEmail {
  const allowance =
    a.articleLimit === null
      ? `There is no metered article ceiling on ${a.toLabel}.`
      : `That is ${a.articleLimit} articles a month.`;
  const slowed = a.upgrade
    ? a.raisedTo
      ? ` Any workspace still at ${a.fromLabel}'s own pace now writes up to ${a.raisedTo} articles a week; you can change that number in its settings.`
      : ""
    : ` Any workspace that was set to write faster than ${a.toLabel} includes has been slowed to fit it.`;
  return {
    subject: `Your plan is now ${a.toLabel}`,
    preheader: `Changed from ${a.fromLabel}. ${allowance}`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`You are on ${a.toLabel}`) +
      emailParagraph(
        `The plan changed from <strong>${esc(a.fromLabel)}</strong> to <strong>${esc(a.toLabel)}</strong>. ${esc(allowance)}`,
      ) +
      emailParagraph(esc(planChangeMoney(a) + slowed)) +
      emailButton(appLink("/settings/billing"), "See what is included") +
      (a.trialing
        ? ""
        : emailParagraph(`The change shows on your next invoice, in the Stripe billing portal linked from that page.`)),
  };
}

export type TrialStartedEmail = {
  planLabel: string;
  /** What the card is charged on day eight: "€69", or "€690 for the year" (planChargeLabel). */
  planPrice: string;
  /** ISO end of the trial. */
  endsAt: string;
  /**
   * The webhook has handed the rest of this week to the writer
   * (lib/plan/resume-week.ts): the checkout started a trial, the install can
   * hand drafts off, and a site is set to write automatically and is not
   * paused. Until the trial nothing past the first article is drafted
   * (lib/billing/trial-hold.ts), so this is the news the email leads with.
   *
   * It is the hand-off, not the drafts. The email goes out in the webhook's
   * request, before any draft has started, so it cannot say one is being
   * written; whether each lands is the drafts' own email to tell. Without the
   * flag the email says only what the plan opens.
   */
  weekHandedOff?: boolean;
};

/**
 * The card was taken. Says the one thing that matters about a card trial -
 * the date of the first charge - and where to stop it before then. Sent from
 * the checkout webhook, once per subscription. When the trial is what lifts
 * the hold and the week goes to the writer, it leads with that.
 */
export function renderTrialStarted(a: TrialStartedEmail): RenderedEmail {
  const ends = formatTrialDate(a.endsAt);
  return {
    subject: `Your ${TRIAL_DAYS}-day trial of ${a.planLabel} has started`,
    preheader: a.weekHandedOff
      ? `The rest of this week goes to the writer now. First charge on ${ends} unless you cancel before then.`
      : `First charge on ${ends} unless you cancel before then.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`You are on ${a.planLabel}, free until ${ends}`) +
      (a.weekHandedOff
        ? emailParagraph(
            `<strong>The rest of this week goes to the writer now.</strong> The articles planned for it are drafted next, not on their own days, and each lands in your review queue as it finishes. We email you when they are there. The rest of the month follows on its scheduled days.`,
          )
        : "") +
      emailParagraph(
        `Approve and publish are open, and the schedule keeps writing at the plan's pace. Your card is on file and <strong>the first charge, ${esc(a.planPrice)}, is on ${esc(ends)}</strong>.`,
      ) +
      emailParagraph(
        `${esc(trialGuaranteeLine())} It happens by itself.`,
      ) +
      emailParagraph(
        `If you would rather not be charged, cancel from the Billing page before that date. It takes one confirmation, nothing is charged, and your articles stay readable.`,
      ) +
      emailButton(appLink("/articles?status=review"), "Open my drafts") +
      emailParagraph(`We will email you three days before the trial ends.`),
  };
}

export type TrialEndingEmail = {
  planLabel: string;
  planPrice: string;
  /** ISO end of the trial, or null when Stripe did not say. */
  endsAt: string | null;
};

/**
 * Three days out. Stripe's `customer.subscription.trial_will_end`, relayed
 * in our words: the date, the amount, and the button that stops it. Not sent
 * when a cancellation is already scheduled.
 */
export function renderTrialEnding(a: TrialEndingEmail): RenderedEmail {
  const ends = a.endsAt ? formatTrialDate(a.endsAt) : "in three days";
  return {
    subject: `Your trial ends ${a.endsAt ? `on ${ends}` : ends}`,
    preheader: `${a.planPrice} on ${ends} unless you cancel first.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`${a.planLabel} starts billing ${a.endsAt ? `on ${ends}` : ends}`) +
      emailParagraph(
        `Your trial is nearly over. On ${esc(ends)} the card on file is charged <strong>${esc(a.planPrice)}</strong> and the plan continues as it is now.`,
      ) +
      emailParagraph(
        `To keep going there is nothing to do. To stop, cancel from the Billing page before then: one confirmation, no charge, and everything already written stays readable.`,
      ) +
      emailButton(appLink("/settings/billing"), "Open billing"),
  };
}

export type TrialExtendedEmail = {
  planLabel: string;
  planPrice: string;
  /** ISO, the trial's new end. */
  endsAt: string;
  days: number;
};

/**
 * Confirms the extra trial days taken in the cancel dialog: the new date,
 * what is charged then, and that cancelling is still one click away. The
 * reminder three days before still comes (Stripe's `trial_will_end`).
 */
export function renderTrialExtended(a: TrialExtendedEmail): RenderedEmail {
  const ends = formatTrialDate(a.endsAt);
  return {
    subject: `Your trial now ends on ${ends}`,
    preheader: `${a.days} more days, nothing charged before ${ends}.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`${a.days} more days on your trial`) +
      emailParagraph(
        `Your ${esc(a.planLabel)} trial now ends on ${esc(ends)}. Nothing is charged before then, and drafting carries on as it was.`,
      ) +
      emailParagraph(
        `On ${esc(ends)} the card on file is charged <strong>${esc(a.planPrice)}</strong>. To stop before that, cancel from the Billing page; nothing is charged.`,
      ) +
      emailButton(appLink("/settings/billing"), "Open billing"),
  };
}

export type TrialGuaranteeEmail = TrialExtendedEmail & {
  /** Articles written since the trial started, and the number it guarantees. */
  written: number;
  wants: number;
};

/**
 * We did not write enough, so the first charge moved by itself
 * (lib/billing/trial-guarantee.ts). Says whose fault it is, the new date, and
 * that there is nothing to do.
 */
export function renderTrialGuaranteeExtended(a: TrialGuaranteeEmail): RenderedEmail {
  const ends = formatTrialDate(a.endsAt);
  const wrote = a.written === 0 ? "nothing new" : `only ${a.written} new ${a.written === 1 ? "article" : "articles"}`;
  return {
    subject: `We are behind on your articles, so your trial now ends on ${ends}`,
    preheader: `Nothing is charged before ${ends}.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading(`${a.days} more days, on us`) +
      emailParagraph(
        `Your trial should hold at least ${a.wants} new ${a.wants === 1 ? "article" : "articles"} and so far we have written ${wrote}. That is our shortfall, not yours, so we moved the first charge: your ${esc(a.planLabel)} trial now ends on <strong>${esc(ends)}</strong> and nothing is charged before then.`,
      ) +
      emailParagraph(
        `There is nothing to do. We keep writing, and we email you three days before the new date. The charge then is ${esc(a.planPrice)}; to stop before that, cancel from the Billing page.`,
      ) +
      emailButton(appLink("/articles?status=review"), "Open my drafts"),
  };
}

export type WinbackDiscountEmail = {
  planLabel: string;
  /** From the Stripe coupon (lib/billing/winback.ts, describeCoupon). */
  description: string;
};

/** Confirms the discount taken in the cancel dialog, in the coupon's own terms. */
export function renderWinbackDiscount(a: WinbackDiscountEmail): RenderedEmail {
  return {
    subject: `Your ${a.planLabel} plan continues, with a discount`,
    preheader: `${a.description}. The plan renews as before.`,
    footerNote: `Sent because you manage billing for this AltoRank account.`,
    html:
      heading("Your plan continues") +
      emailParagraph(
        `The ${esc(a.planLabel)} plan is no longer set to end, and you get ${esc(a.description)}. The invoices show the discount as it applies.`,
      ) +
      emailParagraph(`Nothing else changes. You can still pause or cancel from the Billing page at any time.`) +
      emailButton(appLink("/settings/billing"), "Open billing"),
  };
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

export type WelcomeEmail = {
  name: string | null;
  domain: string | null;
  /**
   * The account has not started its trial (lib/billing/trial.ts,
   * trialGateState), so the dashboard and the article text are not open to
   * it yet. Required so that no sender can leave it out and fall back to the
   * copy that promises readable drafts.
   */
  beforeTrial: boolean;
  /**
   * An install with no billing (no STRIPE_SECRET_KEY): quota answers
   * "self-host" with no limit (lib/billing/quota.ts), and there is no trial,
   * card or free-draft count to describe. The open-dashboard copy promised
   * all three to every self-hoster.
   */
  selfHost?: boolean;
};

/**
 * After the address is confirmed, not at signup: the confirmation email is
 * already in their inbox and a second one before they have clicked it is two
 * emails saying "click the other one".
 *
 * Says what the product will do next without promising a result. Every claim
 * here is about our own behaviour - one free draft, approval required, nothing
 * charged - and none about rankings.
 *
 * The approval paragraph used to end "there is no setting that turns it off".
 * Migration 079 added exactly that setting, and signup switches it on for the
 * workspace this email is announcing (app/(auth)/signup/page.tsx:122), so the
 * sentence denied a feature the same request had just enabled. What is still
 * true is the gate itself: lib/publishing/core.ts refuses any article without
 * `approved_by`, whether a person clicked or a rule they set fired. The
 * paragraph now says that, and names where the choice lives.
 */
export function renderWelcome(a: WelcomeEmail): RenderedEmail {
  const site = a.domain;
  const next = a.beforeTrial
    ? emailButton(trialGateUrl(), "Continue setup") +
      emailParagraph(
        freePreviewEnabled()
          ? `Add your site to set up your workspace. ${beforeTrialLine(1)}`
          : `${fullArticleOn() ? "Setup writes your first article while you watch." : "Setup writes your first article and shows you its title, outline and length."} ${beforeTrialLine(1)} No card is on file until you start the trial.`,
      )
    : a.selfHost
      ? emailButton(appLink("/dashboard"), "Open the dashboard") +
        emailParagraph(
          `This install has no plan, card or trial. When the schedule writes a draft for you we will email you about it; you can turn those off from any of them.`,
        )
      : emailButton(appLink("/dashboard"), "Open the dashboard") +
        emailParagraph(
          `Your first ${FREE_DRAFTS} articles are free to read, and no card is on file until you start the ${TRIAL_DAYS}-day trial that lets you approve and publish them. When the schedule writes a draft for you we will email you about it; you can turn those off from any of them.`,
        );
  return {
    subject: "Your AltoRank account is live",
    preheader: "What happens next, and the one thing that needs you.",
    footerNote: `Sent once, because you confirmed your email address on AltoRank.`,
    html:
      heading(a.name ? `You are in, ${a.name}` : "You are in") +
      emailParagraph(
        site
          ? `${esc(site)} is set up. AltoRank reads the site, works out what it could realistically rank for, and writes a first draft for the best of those.`
          : `Your account is set up. Add a workspace and AltoRank reads it, works out what it could realistically rank for, and writes a first draft for the best of those.`,
      ) +
      emailParagraph(
        `<strong>Nothing reaches your site without a person behind it.</strong> Every article lands in a review queue with its fact check, and the publish path refuses anything with no approval on record. Who gives that approval is yours to choose: you, from the draft, or an automatic rule you set per site, which runs the same sourcing and audit checks and holds anything that fails. Both live under Settings, Publishing decision.`,
      ) +
      next,
  };
}

export type PasswordChangedEmail = {
  email: string;
  /** ISO timestamp of the change. */
  at: string;
};

/**
 * A security notice, and the only email here that is worth sending even when
 * the person already knows: the case it exists for is the one where they do
 * not, and a stolen account is silent otherwise.
 */
export function renderPasswordChanged(a: PasswordChangedEmail): RenderedEmail {
  return {
    subject: "Your AltoRank password was changed",
    preheader: "If that was not you, reset it now.",
    footerNote: `Sent to ${a.email} because the password on this AltoRank account was changed.`,
    html:
      heading("Your password was changed") +
      emailParagraph(
        `The password for <strong>${esc(a.email)}</strong> was changed on ${esc(dateLabel(a.at))}. If that was you, there is nothing to do.`,
      ) +
      emailParagraph(
        `If it was not you, somebody else has access to this account right now. Reset the password immediately - that signs every other session out.`,
      ) +
      emailButton(appLink("/reset-password"), "Reset the password") +
      emailParagraph(
        // The host this install signs in on (appUrl), not ours: a
        // self-hosted install's users sign in on its own domain.
        `We will never ask you for your password by email, and no link we send asks you to type it anywhere but on ${esc(new URL(appLink("/")).host)}.`,
      ),
  };
}

export type ApiKeyCreatedEmail = {
  keyName: string;
  prefix: string;
  /** The member who made the key, or who granted the connector access. */
  createdBy: string;
  canWrite: boolean;
  expiresAt: string | null;
  /**
   * Set when the key was issued to a connector through OAuth
   * (app/api/oauth/token/route.ts): the client's self-chosen name. Its key
   * goes straight to that client, so "shown once, to whoever created it" is
   * not what happened.
   */
  connector?: string;
  /** Set for a blog key (migration 118): the one site whose published articles it reads. */
  blogSite?: string;
};

/**
 * An API key is a credential that can act on the account without signing in,
 * and a write-scoped one can change plans and edit drafts. The person who
 * created it knows; the other owners and admins are exactly who should be told
 * if they did not.
 *
 * The key value is never in here. It leaves the server once, on the screen
 * that created it.
 */
export function renderApiKeyCreated(a: ApiKeyCreatedEmail): RenderedEmail {
  const scope = a.blogSite
    ? `It is a blog key for <strong>${esc(a.blogSite)}</strong>: it reads that site's published articles and nothing else.`
    : a.canWrite
      ? `It can read <em>and change</em> things: drafts, keywords, the plan.`
      : `It can read only. It cannot change drafts, keywords or the plan.`;
  const expiry = a.expiresAt ? `It expires on ${dateLabel(a.expiresAt)}.` : `It does not expire.`;
  const created = a.connector
    ? `<strong>${esc(a.createdBy)}</strong> gave <strong>${esc(a.connector)}</strong> access to the account, which created an API key for it called <strong>${esc(a.keyName)}</strong>, starting <code>${esc(a.prefix)}</code>.`
    : `<strong>${esc(a.createdBy)}</strong> created an API key called <strong>${esc(a.keyName)}</strong>, starting <code>${esc(a.prefix)}</code>.`;
  return {
    subject: `A new API key was created: ${a.keyName}`,
    preheader: a.connector ? `${a.prefix}… for ${a.connector}, approved by ${a.createdBy}.` : `${a.prefix}… created by ${a.createdBy}.`,
    footerNote: `Sent because you are an owner or admin of this AltoRank account.`,
    html:
      heading("A new API key was created") +
      emailParagraph(`${created} ${scope} ${esc(expiry)}`) +
      emailParagraph(
        `A key works without a password and without a browser. If you do not recognise this one, revoke it - that takes effect at once and nothing else on the account is affected.`,
      ) +
      emailButton(appLink("/settings/api-keys"), "See the account's keys") +
      emailParagraph(
        a.connector
          ? `The key's value is not in this email. It was handed to ${esc(a.connector)} when access was granted, and AltoRank does not store it.`
          : `The key's value is not in this email. It is shown once, to whoever created it, and never stored.`,
      ),
  };
}

// ---------------------------------------------------------------------------
// Product state: nothing is being written, and why
// ---------------------------------------------------------------------------

export type NothingWrittenReason = "no-keywords" | "queue-exhausted" | "paused" | "pace-zero";

export type NothingWrittenEmail = {
  domain: string | null;
  reason: NothingWrittenReason;
  /** For "paused", the date it lifts, when the pause carries one. */
  pausedUntil?: string | null;
  /**
   * For "queue-exhausted", the cron's tally of the buyer test's verdicts
   * (summarizeQualification in lib/keyword-research/opportunity.ts), e.g.
   * "0 qualified, 9 rejected (6 not a buyer search, 3 an existing page
   * already targets it), 0 pending". Quoted as-is.
   */
  verdict?: string | null;
};

const NOTHING_WRITTEN: Record<
  NothingWrittenReason,
  { subject: (site: string) => string; what: string; fix: string; cta: (path: string) => string; path: string }
> = {
  "no-keywords": {
    subject: (site) => `Nothing is being written for ${site}`,
    what: "There are no keywords tracked for this workspace, so the scheduler has nothing to choose from.",
    fix: "Add a few keywords, or run the keyword research and accept what it suggests. The next scheduled run picks up from there.",
    cta: () => "Add keywords",
    path: "/keywords",
  },
  "queue-exhausted": {
    subject: (site) => `${site} has run out of keywords to write about`,
    // Was "covered, already ranking, or filtered out as provider noise" and
    // "the research page proposes new ones from what the site already ranks
    // for": the reasons before the buyer test. Since then a keyword is
    // passed over mostly because the buyer test rejected it, and the email
    // quotes that tally (`verdict`) from the cron (cron/generate/route.ts).
    what:
      "None of the keywords in the queue can be written: each one is already covered or ranking, or the buyer test turned it down, so the scheduler passed over this workspace.",
    fix: "Adding keywords starts it again: type the searches your buyers make, or use Research keywords on the Keywords page.",
    cta: () => "Find more keywords",
    path: "/keywords",
  },
  paused: {
    subject: (site) => `${site} is paused, so nothing is being written`,
    what: "This workspace is paused. Drafting and publishing are both stopped.",
    fix: "Resume it from the Workspaces page, or from the pause banner on its calendar, and it goes back into the next scheduled run.",
    cta: () => "Open the calendar",
    path: "/content",
  },
  "pace-zero": {
    subject: (site) => `${site} is set to write nothing`,
    what: "This workspace's weekly pace is set to zero, which means the scheduler is meant to skip it.",
    fix: "Raise the pace from the calendar's plan control and it starts writing on the next run.",
    cta: () => "Set the pace",
    path: "/content",
  },
};

/**
 * The email for a workspace the product has quietly stopped working on.
 *
 * This is the failure mode an unattended writer has that a person does not: it
 * skips, records "skipped" in a cron's JSON body, and the customer sees a
 * calendar that simply stops. Every reason here is one the customer can fix in
 * about a minute, which is why it is worth an email at all - and why it is sent
 * at most once a week per workspace (`sendOnce`, keyed by ISO week).
 */
export function renderNothingWritten(a: NothingWrittenEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const copy = NOTHING_WRITTEN[a.reason];
  const paused =
    a.reason === "paused" && a.pausedUntil
      ? emailParagraph(`It is due to resume by itself on ${esc(dateLabel(`${a.pausedUntil}T00:00:00Z`))}.`)
      : "";
  return {
    subject: copy.subject(site),
    preheader: copy.what,
    footerNote: `Sent because ${site} is set to write on a schedule and it could not.`,
    html:
      eyebrow(site) +
      heading("Nothing was written this week") +
      emailParagraph(esc(copy.what)) +
      (a.reason === "queue-exhausted" && a.verdict ? emailParagraph(`What the last check found: ${esc(a.verdict)}.`) : "") +
      paused +
      emailParagraph(esc(copy.fix)) +
      emailButton(appLink(copy.path), copy.cta(copy.path)) +
      emailParagraph(
        `Nothing is wrong with the site or the account, and nothing has been lost. This is one email a week at most, and only while the site is set to write and cannot.`,
      ),
  };
}

export type SetupUnfinishedEmail = {
  domain: string | null;
  /**
   * The first unattended draft, when one exists - read from `articles` at send
   * time, never assumed from the cron having run. Null means no draft, and
   * the email says so rather than promising one.
   */
  draft: { articleId: string; title: string; keyword: string | null } | null;
  /** Keywords on the workspace at send time. Shown only when there are any. */
  keywordCount: number;
  /**
   * For a site nothing could be learned from: what could not be read, as the
   * analysis recorded it ("not one page answered"). Null when it was readable.
   * Free text on purpose, so the sender states the measured fact and this
   * file does not paraphrase it into a guess.
   */
  unreadable: string | null;
  /**
   * The account has not started its trial, so the draft cannot be opened
   * (lib/billing/trial.ts). Required, like WelcomeEmail's: the facts are read
   * at send time and this is one of them.
   */
  beforeTrial: boolean;
};

/**
 * The email for an account that stopped in the wizard and never came back.
 *
 * The first real signup (2026-09-07) confirmed their address, reached the CMS
 * step four minutes in, and left. Nothing in the product spoke to them again:
 * the layout only bounces to /onboarding while there is no business profile,
 * and step 1 had already written one. Meanwhile the crons did their work - the
 * site was read, keywords were found, and a draft was written into review -
 * and the person who could have approved it was looking at a dashboard of
 * dashes an hour later.
 *
 * Two versions, chosen from what is actually in the database when it is sent.
 * With a draft, the article is the news and the wizard step is the second
 * link. Without one, the email says what was measured - a keyword count only
 * when there is one, "could not read" only when that is what happened - and
 * offers the one thing to do. It never says an article is coming.
 *
 * Once per workspace, ever (`sendOnce`, keyed by the workspace id). A person
 * who ignored this once has answered; the weekly "nothing is being written"
 * mail is for sites that finished setup and stalled later, and it stands
 * down for a site that never finished (schedule-events.ts).
 */
export function renderSetupUnfinished(a: SetupUnfinishedEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const resume = appLink(wizardStepPath());
  const footerNote = `Sent because setup for ${site} on AltoRank was started and not finished. This is the only email about it.`;

  if (a.draft && a.beforeTrial) {
    // Same news, no way in: before the trial the article's text is not open
    // to the account, so the mail says it is written, what the trial opens,
    // and links the setup screen, which shows its outline and finishes setup.
    return {
      subject: `While you were away: your first article for ${site} is written`,
      preheader: freePreviewEnabled()
        ? "Your first draft is ready to edit and export without a card."
        : `"${a.draft.title}" is written. The text opens when your ${TRIAL_DAYS}-day trial starts.`,
      footerNote,
      html:
        eyebrow(site) +
        heading(a.draft.title) +
        emailParagraph(
          `You left setup unfinished. In the meantime we read <strong>${esc(site)}</strong> and wrote a first article` +
            (a.draft.keyword ? ` for <strong>${esc(a.draft.keyword)}</strong>` : "") +
            `.`,
        ) +
        emailParagraph(beforeTrialLine(1)) +
        emailButton(trialGateUrl(), "See your first article") +
        emailParagraph(
          `Setup stopped one screen from the end, and the same page picks it up. A connected CMS is only needed to publish, so that step can be skipped for now.`,
        ),
    };
  }

  if (a.draft) {
    return {
      subject: `While you were away: a first draft for ${site}`,
      preheader: `"${a.draft.title}" is waiting for review. Nothing publishes until you approve it.`,
      footerNote,
      html:
        eyebrow(site) +
        heading(a.draft.title) +
        emailParagraph(
          `You left setup unfinished. In the meantime we read <strong>${esc(site)}</strong> and drafted a first article` +
            (a.draft.keyword ? ` for <strong>${esc(a.draft.keyword)}</strong>` : "") +
            `.`,
        ) +
        emailButton(appLink(`/content/${a.draft.articleId}`), "Read the draft") +
        emailParagraph(
          `<strong>Nothing publishes until you approve it.</strong> The draft sits in review; you can edit it, send it back, or approve it from that page.`,
        ) +
        emailParagraph(
          `Setup stopped one screen from the end. <a href="${esc(resume)}" style="color:${EMAIL_INK_2};">Pick it up at the CMS step</a>, or skip that step for now - a connected CMS is only needed to publish, not to review.`,
        ),
    };
  }

  const measured = a.unreadable
    ? `We tried to read <strong>${esc(site)}</strong> and could not: ${esc(a.unreadable)}.`
    : a.keywordCount > 0
      ? `We read <strong>${esc(site)}</strong> and found <strong>${a.keywordCount}</strong> keyword${a.keywordCount === 1 ? "" : "s"} it could write about.`
      : `We read <strong>${esc(site)}</strong>.`;

  return {
    subject: `We read ${site} while you were away`,
    preheader: `Setup stopped at the CMS step. One screen finishes it.`,
    footerNote,
    html:
      eyebrow(site) +
      heading("Setup was never finished") +
      emailParagraph(`You left setup at the CMS step. ${measured}`) +
      emailParagraph(
        `No article has been written yet. The month of scheduled articles and the first draft are written by the last screen of setup, so until it runs this site has nothing planned and nothing in review.`,
      ) +
      emailButton(resume, "Finish setup") +
      emailParagraph(
        `The CMS step can be skipped: a connected CMS is only needed to publish, and nothing publishes without your approval either way.`,
      ),
  };
}

export type SetupFailedEmail = {
  domain: string | null;
  /**
   * The run's own account of itself - the same sentence the run screen and
   * the dashboard banner print (`onboardingOutcome` / `failedRunNotice`), so
   * the three surfaces cannot disagree. Already a full sentence.
   */
  line: string;
  /** True when the reason clears on its own and the next look is scheduled. */
  transient: boolean;
  /** A provider (search data, the model) did not answer: ours, not the site's. */
  provider?: boolean;
  /** The overnight retry will run (lib/onboarding/provider-retry-gate.ts): only then is it promised. */
  retryTonight?: boolean;
  recovery?: "keywords" | "planning" | "drafting";
  /**
   * The account has not started its trial. Its dashboard redirects every
   * path but /connect back to /onboarding (lib/billing/gate-paths.ts), so
   * "add a keyword from Keywords" sends it in a circle.
   */
  beforeTrial?: boolean;
  /**
   * The run did not fail: it stopped to ask its owner one thing
   * (lib/onboarding/setup-retry.ts `proposal` and `owner-question`). A topic
   * it could not check and did not start without them, or what the business
   * sells when the site did not say. The email asks that, and never says
   * "try again": a retry buys the same question.
   */
  ask?: { kind: "proposal"; term: string; angle: string } | { kind: "business" };
};

/**
 * The email for a setup run that fell short and produced nothing.
 *
 * The run screen said "partial" for the twenty-five seconds the run took;
 * the person who closed the tab, or who never opened it - a run started from
 * the dashboard's Try again lands here too - was told nothing. Measured on a
 * real signup, 2026-09-09: forty minutes of typing keywords by hand.
 *
 * Says what the run said, in its words, and offers the one thing that helps.
 * For a blip ("could not reach your site just now") the next look is already
 * scheduled, and the email says so rather than sending the person to click.
 * Once per site per day (`sendOnce`, keyed by workspace + UTC date): a
 * person retrying three times in an hour sees the result on screen each
 * time and does not need three emails about it.
 */
export function renderSetupFailed(a: SetupFailedEmail): RenderedEmail {
  const site = a.domain ?? "your site";
  const line = a.line.replace(/\s*[.!]+$/, "");
  // The run asked its owner something: the email asks it too, with the one
  // button that answers it. Both land on the run's screen, where the topic
  // or the question is waiting (components/onboarding/owner-asks.tsx).
  if (a.ask?.kind === "proposal") {
    const title = a.ask.angle || a.ask.term;
    return {
      subject: `Your first article for ${site} is one click away`,
      preheader: `We chose a topic and did not start it without you: ${title}`,
      footerNote: `Sent because setup for ${site} on AltoRank is waiting for you. At most one of these a day.`,
      html:
        eyebrow(site) +
        heading("One topic to confirm") +
        emailParagraph(`We read ${esc(site)} and chose a first article: <strong>${esc(title)}</strong>, for the search &ldquo;${esc(a.ask.term)}&rdquo;.`) +
        emailParagraph(`We could not check that search's results during setup, so we did not start it without you. Say the word and we write it; the draft is fact-checked like any other.`) +
        emailButton(appLink("/onboarding"), "Write this article") +
        emailParagraph(`Nothing has been written or charged, and nothing publishes without your approval.`),
    };
  }
  if (a.ask?.kind === "business") {
    return {
      subject: `One question before your first article for ${site}`,
      preheader: "What do you sell, and to whom? One sentence is enough.",
      footerNote: `Sent because setup for ${site} on AltoRank is waiting for you. At most one of these a day.`,
      html:
        eyebrow(site) +
        heading("What do you sell, and to whom?") +
        emailParagraph(`${esc(site)} did not give us enough text to tell what you sell. One sentence on what you sell and who buys it is enough: we choose your first article from it and write it.`) +
        emailButton(appLink("/onboarding"), "Tell us and write my first article") +
        emailParagraph(`Nothing has been written or charged, and nothing is wrong with your account.`),
    };
  }
  // Our provider's outage: no "try again" button, which would buy the same
  // outage (UX audit 2026-10-12, #16); the retry is ours to make.
  if (a.recovery && !a.provider) {
    const message = a.retryTonight
      ? "We’ll check overnight and continue from the last saved step if we can. If draft emails are on, we’ll let you know when your article is ready."
      : "Open setup to see what we saved. If you need help, reply with your website address.";
    return {
      subject: `We couldn’t finish your first draft for ${site}`,
      preheader: message,
      footerNote: `Sent because setup for ${site} stopped before the first draft was ready.`,
      html: eyebrow(site) + heading("Your first draft isn’t ready yet") + emailParagraph(message)
        + (a.beforeTrial ? emailParagraph("You don’t need to start a trial to resolve this.") : "")
        + emailButton(appLink("/onboarding"), "Check setup"),
    };
  }
  if (a.provider) {
    return {
      subject: `We could not reach our search data while we set up ${site}`,
      preheader: a.retryTonight ? "Your site is eligible for an automatic retry overnight." : "A problem on our side, not your site.",
      footerNote: `Sent because setup for ${site} on AltoRank ran and fell short. At most one of these a day.`,
      html:
        eyebrow(site) +
        heading("We could not reach our search data") +
        emailParagraph(`We could not check what your buyers search for, because the service we get search data from did not answer. That is a problem on our side, not with ${esc(site)}, and nothing was charged.`) +
        (a.retryTonight
          ? emailParagraph(`We try again automatically when the service recovers, usually overnight. You can check setup here. If draft emails are on, we’ll also let you know when your first article is ready.`)
          : emailParagraph(`Open setup to see what we saved and how to get help. You don’t need to start a trial to resolve this.`)) +
        emailButton(appLink("/onboarding"), "See where setup is"),
    };
  }
  return {
    subject: `Setup didn't finish for ${site}`,
    preheader: line,
    footerNote: `Sent because setup for ${site} on AltoRank ran and fell short. At most one of these a day.`,
    html:
      eyebrow(site) +
      heading("Setup didn't finish") +
      emailParagraph(`${esc(line)}.`) +
      (a.transient
        ? emailParagraph(
            `The next look is already scheduled and needs nothing from you. If you would rather not wait, try again now: it takes a few minutes and nothing publishes without your approval.`,
          )
        : emailParagraph(
            a.beforeTrial
              ? `Trying again takes a few minutes. If the site still cannot be read, connect Search Console from Integrations, and the plan can be built from there.`
              : `Trying again takes a few minutes. If the site still cannot be read, add a keyword by hand from Keywords or connect Search Console, and the plan can be built from there.`,
          )) +
      emailButton(appLink("/onboarding"), a.transient ? "Try again now" : "Try again") +
      emailParagraph(`Nothing has been written or published, and nothing is wrong with your account.`),
  };
}

export type NothingPlannedOpsEmail = {
  runId: string;
  domain: string | null;
  /** The account's own addresses, so the operator can write back. */
  contacts: string[];
  pool: EmptyPool | null;
  /** Whether the account was before its trial. Null when the hold could not be read. */
  preTrial: boolean | null;
};

/** What the customer was told, in the operator's words. */
function nothingPlannedPromise(preTrial: boolean | null): string {
  const said = "Its setup screen says nothing cleared the bar yet and that nothing was charged; no reply was promised.";
  if (preTrial === true) return `The account is before its trial and was not asked for a card. ${said}`;
  if (preTrial === false) return `The account is not waiting on a trial (it has a plan, is an operator's, or the gate is off). ${said}`;
  return `Whether the account is before its trial could not be read. ${said}`;
}

/**
 * To the operators, not the customer: a first look finished and nothing on
 * the site cleared the bar for an article.
 *
 * A first look no longer ends this way (it ranks its topics since
 * 2026-10-25, lib/onboarding/first-look-plan.ts), so this is now the alarm
 * for a run that still did, read from an older row. The
 * daily digest (lib/observability/digest.ts) would carry the warning too, but
 * a digest is a count, not a prompt to write to one person, and it can land
 * most of a day late. This carries what the follow-up needs: whose site,
 * whom to write to, and which stage emptied the pool.
 */
export function renderNothingPlannedOps(a: NothingPlannedOpsEmail): RenderedEmail {
  const site = a.domain ?? "a site with no domain";
  const pool = a.pool;
  const counts = pool
    ? [
        `Stage that emptied the pool: ${pool.stage}${pool.cause ? ` (largest group: ${pool.cause})` : ""}.`,
        `${pool.keywords} keyword rows, ${pool.qualified} qualified.`,
      ]
    : ["The run did not record which stage emptied the pool."];
  return {
    subject: `Nothing planned for ${site}`,
    preheader: pool?.summary ?? "A first look finished with nothing to plan.",
    footerNote: `Sent because this address is in ADMIN_EMAILS.`,
    html:
      eyebrow(site) +
      heading("A first look planned nothing") +
      emailParagraph(
        `Setup finished for ${esc(site)} without failing, and nothing cleared the bar for a first article. ${esc(nothingPlannedPromise(a.preTrial))}`,
      ) +
      (pool ? quoted(pool.summary) : "") +
      counts.map((c) => emailParagraph(esc(c))).join("") +
      emailParagraph(
        a.contacts.length
          ? `Write to: ${a.contacts.map(esc).join(", ")}.`
          : `No member address was found for this account.`,
      ) +
      emailParagraph(`Run id: ${esc(a.runId)}.`) +
      emailButton(appLink("/admin/events"), "Open the event log"),
  };
}

export interface ProviderBalanceOpsEmail {
  /** US dollars left on the DataForSEO account. */
  balance: number;
  empty: boolean;
  /** The warning line the balance fell under. */
  threshold: number;
}

/**
 * To the operators, while the search-data balance is low. From 2026-11-10 it
 * sat at zero for five days: every first look planned nothing, and the only
 * trace was a sentence on a screen the person had closed.
 */
export function renderProviderBalanceOps(a: ProviderBalanceOpsEmail): RenderedEmail {
  const left = `$${a.balance.toFixed(2)}`;
  return {
    subject: a.empty ? "DataForSEO balance is empty: first looks cannot plan" : `DataForSEO balance is low: ${left} left`,
    preheader: a.empty ? "Top it up; new signups get no article until then." : `Under the $${a.threshold} warning line.`,
    footerNote: `Sent because this address is in ADMIN_EMAILS.`,
    html:
      eyebrow("Search data") +
      heading(a.empty ? "The DataForSEO balance is empty" : "The DataForSEO balance is low") +
      emailParagraph(
        a.empty
          ? `The balance is ${esc(left)}. Until it is topped up, keyword research answers nothing: a first look plans no article, and the person who just signed up is told the problem is on our side.`
          : `${esc(left)} is left, under the $${a.threshold} warning line. A first look spends about half a dollar of it.`,
      ) +
      emailParagraph(
        a.empty
          ? "First looks cut short by this are tried again overnight once the balance is back, and they do not use up the account's free runs."
          : "This is sent once a day while the balance stays under the line.",
      ) +
      emailButton("https://app.dataforseo.com/api-dashboard", "Open DataForSEO"),
  };
}

// ---------------------------------------------------------------------------
// Senders
// ---------------------------------------------------------------------------
//
// Each one resolves its own recipients and hands `sendOnce` a stable
// `subjectId` - the thing the email is about, so a second email about the same
// fact is a duplicate and one about a new fact is not.

/** ISO week key, so the "nothing written" notice is weekly rather than daily. */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // Thursday of this week decides the year, per ISO 8601.
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export async function notifyDraftApproved(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: DraftApprovedEmail,
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "draft_approved",
      subjectId: data.articleId,
      category: "drafts",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderDraftApproved(data),
  );
}

export async function notifyArticlePublished(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: ArticlePublishedEmail,
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "article_published",
      subjectId: data.articleId,
      category: "publishing",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderArticlePublished(data),
  );
}

/**
 * The found-live receipt, to the account's owners, once per article and page.
 * Optional ("publishing"), so an owner who switched publishing mail off is not
 * sent it, and the unsubscribe link rides along.
 */
export async function notifyArticleFoundLive(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: ArticleFoundLiveEmail,
): Promise<SendOnceOutcome> {
  const to = await accountOwnerRecipients(supabase, scope.accountId);
  return sendOnce(
    supabase,
    to,
    {
      type: "article_found_live",
      subjectId: `${data.articleId}:${data.url}`,
      category: "publishing",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderArticleFoundLive(data),
  );
}

/** The operators' copy. Nothing when ADMIN_EMAILS is unset (`operatorRecipients` has no default). */
export async function notifyOperatorsArticleFoundLive(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: ArticleFoundLiveOpsEmail,
): Promise<SendOnceOutcome> {
  const to = operatorRecipients();
  if (to.length === 0) return { sent: 0, skipped: 0, failed: 0 };
  return sendOnce(
    supabase,
    to,
    {
      type: "ops_article_found_live",
      subjectId: `${data.articleId}:${data.url}`,
      // Required, as the other operator notes are: no unsubscribe link.
      category: "account",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderArticleFoundLiveOps(data),
  );
}

export async function notifyPublishFailed(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: PublishFailedEmail,
  /** One per failure, not one per article: a retry that fails again is news. */
  attemptKey: string,
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "publish_failed",
      subjectId: `${data.articleId}:${attemptKey}`,
      category: "publishing",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderPublishFailed(data),
  );
}

export async function notifyRefreshReady(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: RefreshReadyEmail,
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "refresh_ready",
      subjectId: data.executionId,
      category: "improvements",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderRefreshReady(data),
  );
}

export async function notifyPaymentFailed(
  supabase: SupabaseClient,
  accountId: string,
  data: PaymentFailedEmail,
  /** `payment_failed_at`: one email per dunning episode, not per card retry. */
  episodeKey: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "payment_failed", subjectId: `${accountId}:${episodeKey}`, category: "billing", accountId },
    () => renderPaymentFailed(data),
  );
}

export async function notifySubscriptionCancelled(
  supabase: SupabaseClient,
  accountId: string,
  data: SubscriptionCancelledEmail,
  subscriptionId: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    {
      type: "subscription_cancelled",
      subjectId: `${subscriptionId}:${data.endsAt ?? "no-date"}`,
      category: "billing",
      accountId,
    },
    () => renderSubscriptionCancelled(data),
  );
}

export async function notifyAccountPaused(
  supabase: SupabaseClient,
  accountId: string,
  data: AccountPausedEmail,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "account_paused", subjectId: `${accountId}:${data.pausedUntil}`, category: "billing", accountId },
    () => renderAccountPaused(data),
  );
}

export async function notifyPauseEnding(
  supabase: SupabaseClient,
  accountId: string,
  data: PauseEndingEmail,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "pause_ending", subjectId: `${accountId}:${data.pausedUntil}`, category: "billing", accountId },
    () => renderPauseEnding(data),
  );
}

export async function notifyPlanChanged(
  supabase: SupabaseClient,
  accountId: string,
  data: PlanChangedEmail,
  changeKey: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "plan_changed", subjectId: `${accountId}:${changeKey}`, category: "billing", accountId },
    () => renderPlanChanged(data),
  );
}

export async function notifyTrialStarted(
  supabase: SupabaseClient,
  accountId: string,
  data: TrialStartedEmail,
  subscriptionId: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "trial_started", subjectId: `${accountId}:${subscriptionId}`, category: "billing", accountId },
    () => renderTrialStarted(data),
  );
}

export async function notifyTrialEnding(
  supabase: SupabaseClient,
  accountId: string,
  data: TrialEndingEmail,
  subscriptionId: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "trial_ending", subjectId: trialEndingSubjectId(accountId, subscriptionId, data.endsAt), category: "billing", accountId },
    () => renderTrialEnding(data),
  );
}

/**
 * Keyed by the trial's end date as well as the subscription. A trial the
 * cancel dialog extended (lib/billing/winback.ts) keeps its subscription, and
 * Stripe raises `trial_will_end` again for the new date; keyed by the
 * subscription alone, that second reminder - the one before the real charge -
 * was swallowed as a duplicate. A redelivery of the same event still carries
 * the same date, so it still sends once.
 */
export function trialEndingSubjectId(accountId: string, subscriptionId: string, endsAt: string | null): string {
  return endsAt ? `${accountId}:${subscriptionId}:${endsAt.slice(0, 10)}` : `${accountId}:${subscriptionId}`;
}

export async function notifyTrialExtended(
  supabase: SupabaseClient,
  accountId: string,
  data: TrialExtendedEmail,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  // One offer per account, so one confirmation per account.
  return sendOnce(
    supabase,
    to,
    { type: "winback_trial_extended", subjectId: accountId, category: "billing", accountId },
    () => renderTrialExtended(data),
  );
}

export async function notifyTrialGuaranteeExtended(
  supabase: SupabaseClient,
  accountId: string,
  data: TrialGuaranteeEmail,
  subscriptionId: string,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  // Once per date it moved to: a second short week moves it again.
  return sendOnce(
    supabase,
    to,
    { type: "trial_guarantee_extended", subjectId: trialEndingSubjectId(accountId, subscriptionId, data.endsAt), category: "billing", accountId },
    () => renderTrialGuaranteeExtended(data),
  );
}

export async function notifyWinbackDiscount(
  supabase: SupabaseClient,
  accountId: string,
  data: WinbackDiscountEmail,
): Promise<SendOnceOutcome> {
  const to = await accountBillingRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "winback_discount", subjectId: accountId, category: "billing", accountId },
    () => renderWinbackDiscount(data),
  );
}

export async function notifyWelcome(
  supabase: SupabaseClient,
  userId: string,
  data: WelcomeEmail,
): Promise<SendOnceOutcome> {
  const to = await userEmail(supabase, userId);
  return sendOnce(supabase, [to], { type: "welcome", subjectId: userId, category: "account" }, () =>
    renderWelcome(data),
  );
}

export async function notifyPasswordChanged(
  supabase: SupabaseClient,
  data: PasswordChangedEmail,
): Promise<SendOnceOutcome> {
  // Keyed by the minute, not by the address alone: a second change an hour
  // later is a fact the account holder needs, and the same key would swallow it.
  const key = data.at.slice(0, 16);
  return sendOnce(
    supabase,
    [data.email],
    { type: "password_changed", subjectId: `${data.email}:${key}`, category: "account" },
    () => renderPasswordChanged(data),
  );
}

export async function notifyApiKeyCreated(
  supabase: SupabaseClient,
  accountId: string,
  data: ApiKeyCreatedEmail,
  keyId: string,
): Promise<SendOnceOutcome> {
  const to = await accountSecurityRecipients(supabase, accountId);
  return sendOnce(
    supabase,
    to,
    { type: "api_key_created", subjectId: keyId, category: "account", accountId },
    () => renderApiKeyCreated(data),
  );
}

export async function notifyNothingWritten(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: NothingWrittenEmail,
  now: Date = new Date(),
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "nothing_written",
      subjectId: `${scope.workspaceId}:${isoWeek(now)}`,
      category: "product",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderNothingWritten(data),
  );
}

export async function notifySetupUnfinished(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: SetupUnfinishedEmail,
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "setup_unfinished",
      // The workspace itself: once per site, ever. There is no second fact to
      // key on - a person who did not come back after this has answered.
      subjectId: scope.workspaceId,
      category: "product",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderSetupUnfinished(data),
  );
}

/** UTC calendar day, so "one a day" means the same thing in every timezone we run in. */
function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Tell the operators a first look planned nothing, once per run. Sends
 * nothing when ADMIN_EMAILS is unset (`operatorRecipients`, which has no
 * default); the `system_events` warning the run store records alongside is
 * then the only trace, and the daily digest reads it.
 */
export async function notifyOperatorsNothingPlanned(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: Omit<NothingPlannedOpsEmail, "contacts">,
): Promise<SendOnceOutcome> {
  const to = operatorRecipients();
  if (to.length === 0) return { sent: 0, skipped: 0, failed: 0 };
  const contacts = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "ops_nothing_planned",
      subjectId: data.runId,
      // Required, as the digest is: the operator is the one address that
      // must be told, and "account" carries no unsubscribe link.
      category: "account",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderNothingPlannedOps({ ...data, contacts }),
  );
}

/**
 * Tell the operators the search-data balance is low, once a UTC day. Nothing
 * when ADMIN_EMAILS is unset; the `system_events` row the caller records is
 * then the only trace (lib/seo/balance.ts).
 */
export async function notifyOperatorsProviderBalance(
  supabase: SupabaseClient,
  data: ProviderBalanceOpsEmail,
  at: Date = new Date(),
): Promise<SendOnceOutcome> {
  const to = operatorRecipients();
  if (to.length === 0) return { sent: 0, skipped: 0, failed: 0 };
  return sendOnce(
    supabase,
    to,
    // Required, as the digest is: "account" carries no unsubscribe link.
    { type: "ops_provider_balance", subjectId: `dataforseo:${utcDay(at)}`, category: "account" },
    () => renderProviderBalanceOps(data),
  );
}

/**
 * The ledger key for a site's setup-failed email: one per site per day. Each
 * failed run is a distinct fact, but a person retrying from the screen sees
 * each result there; the email is for the one who left.
 */
export function setupFailedSubjectId(workspaceId: string, at: Date): string {
  return `${workspaceId}:${utcDay(at)}`;
}

export async function notifySetupFailed(
  supabase: SupabaseClient,
  scope: { accountId: string; workspaceId: string },
  data: SetupFailedEmail,
  now: Date = new Date(),
): Promise<SendOnceOutcome> {
  const to = await accountRecipients(supabase, scope.accountId, scope.workspaceId);
  return sendOnce(
    supabase,
    to,
    {
      type: "setup_failed",
      subjectId: setupFailedSubjectId(scope.workspaceId, now),
      category: "product",
      accountId: scope.accountId,
      workspaceId: scope.workspaceId,
    },
    () => renderSetupFailed(data),
  );
}
