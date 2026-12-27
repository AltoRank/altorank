import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  renderDraftApproved,
  renderArticlePublished,
  renderPublishFailed,
  renderRefreshReady,
  renderPaymentFailed,
  renderSubscriptionCancelled,
  renderAccountPaused,
  renderPauseEnding,
  renderPlanChanged,
  renderWelcome,
  renderPasswordChanged,
  renderApiKeyCreated,
  renderNothingWritten,
  renderSetupUnfinished,
  renderSetupFailed,
  renderTrialStarted,
  renderNothingPlannedOps,
  notifyOperatorsNothingPlanned,
  renderProviderBalanceOps,
  notifyOperatorsProviderBalance,
  isoWeek,
  renderTrialEnding,
  renderTrialExtended,
  renderWinbackDiscount,
  trialEndingSubjectId,
} from "../lifecycle";
import { graceEndsAt } from "@/lib/billing/dunning";

beforeAll(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.altorank.co";
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_APP_URL;
});

describe("draft approved", () => {
  const base = {
    domain: "acme.com",
    title: "How to choose a CRM",
    keyword: "best crm",
    articleId: "art-1",
    approvedBy: "Dana",
  };

  it("names the site, the title and who approved it, and links to the article", () => {
    const e = renderDraftApproved(base);
    expect(e.subject).toBe('Approved for acme.com: "How to choose a CRM"');
    expect(e.html).toContain("Dana");
    expect(e.html).toContain("https://app.altorank.co/content/art-1");
    expect(e.footerNote).toContain("acme.com");
  });

  /** Approve writes `approved`; the publish cron reads only `scheduled`. */
  it("says the approved draft is not scheduled yet, not that it joined a queue", () => {
    const e = renderDraftApproved(base);
    expect(e.html).toContain("It is not scheduled yet");
    expect(e.html).not.toContain("publishing queue");
    expect(e.preheader).toBe("Dana approved it. Not scheduled yet.");
  });

  /** Titles and keywords are customer data and reach the inbox as HTML. */
  it("escapes the title", () => {
    const e = renderDraftApproved({ ...base, title: '<img src=x onerror="alert(1)">' });
    expect(e.html).not.toContain("<img");
    expect(e.html).toContain("&lt;img");
  });
});

describe("article published", () => {
  const base = { domain: "acme.com", title: "Post", articleId: "art-1", url: "https://acme.com/blog/post" };

  it("carries the live URL as the button and in full", () => {
    const e = renderArticlePublished(base);
    expect(e.subject).toBe('Published on acme.com: "Post"');
    expect(e.html).toContain('href="https://acme.com/blog/post"');
    expect(e.preheader).toContain("https://acme.com/blog/post");
  });

  /** No link is better than a link that 404s. */
  it("says there is no address rather than inventing one", () => {
    const e = renderArticlePublished({ ...base, url: null });
    expect(e.html).toContain("did not report a public address");
    expect(e.html).not.toContain("Open the live article");
  });

  it("makes no claim about rankings it has not measured", () => {
    expect(renderArticlePublished(base).html).toContain("once Search Console has something to report");
  });
});

describe("publish failed", () => {
  const base = {
    domain: "acme.com",
    title: "Post",
    articleId: "art-1",
    reason: "401 Unauthorized: the WordPress application password was rejected",
    destination: "wordpress",
  };

  it("quotes the reason verbatim and links to the retry", () => {
    const e = renderPublishFailed(base);
    expect(e.subject).toBe('Could not publish to acme.com: "Post"');
    expect(e.html).toContain("401 Unauthorized: the WordPress application password was rejected");
    expect(e.html).toContain("https://app.altorank.co/content/art-1");
    expect(e.html).toContain("https://app.altorank.co/connect");
  });

  it("tells the truth about the git case, where the content did land", () => {
    const e = renderPublishFailed({ ...base, committed: true, destination: "git" });
    expect(e.html).toContain("committed to the repository");
    expect(e.html).toContain("that the site built");
  });

  it("does not say the article is back in review when it is not", () => {
    expect(renderPublishFailed({ ...base, committed: true }).html).not.toContain("back in review");
  });

  /** The cron writes `status = error` (labelled Failed), outside the review queue. */
  it("says the article is marked Failed with Retry on its page, not back in review", () => {
    const e = renderPublishFailed(base);
    expect(e.html).not.toContain("back in review");
    expect(e.preheader).not.toContain("back in review");
    expect(e.html).toContain("It is marked Failed in Articles, and Retry is on its page.");
    expect(e.preheader).toMatch(/^Marked Failed\./);
  });

  /** The unconfirmed git publish is the one path the cron sends back to Review, not to Failed. */
  it("does not call a committed-but-unconfirmed git publish Failed", () => {
    const e = renderPublishFailed({ ...base, committed: true, destination: "git" });
    expect(e.preheader).not.toContain("Failed");
    expect(e.preheader).toMatch(/^Back in review\./);
  });
});

describe("refresh proposal ready", () => {
  const base = {
    domain: "acme.com",
    pageTitle: "Pricing guide",
    pageUrl: "https://acme.com/pricing-guide",
    executionId: "ex-1",
    changed: 3,
    hunks: 8,
    checks: 0,
    factCheck: { verdict: "clean" as const, flagged: 0 },
  };

  it("says nothing has been sent to the site, and links to the diff", () => {
    const e = renderRefreshReady(base);
    expect(e.html).toContain("Nothing has been sent to the site");
    expect(e.html).toContain("https://app.altorank.co/improvements/ex-1");
    expect(e.html).toContain("<strong>3 of 8</strong>");
  });

  it("words the fact check from its own verdict, not from the structural lint count", () => {
    // Two structural checks and an unsourced-figure verdict: the email used to
    // credit the lint count to the fact check, and say "flagged nothing" over
    // a high-risk verdict when the lint found nothing.
    const risky = renderRefreshReady({ ...base, checks: 0, factCheck: { verdict: "high_risk", flagged: 3 } }).html;
    expect(risky).toContain("The fact check found 3 claims to correct or remove before this can go live");
    expect(risky).not.toContain("fact check flagged nothing");
    expect(risky).toContain("The structural checks (headings, links, images, length) flagged nothing.");

    const lint = renderRefreshReady({ ...base, checks: 2 }).html;
    expect(lint).toContain("2 structural checks were flagged");
    expect(lint).toContain("verified every claim");
    expect(renderRefreshReady({ ...base, checks: 1 }).html).toContain("1 structural check was flagged");

    expect(renderRefreshReady({ ...base, factCheck: { verdict: "review", flagged: 1 } }).html).toContain(
      "1 claim to verify against its source",
    );
  });

  it("says when nothing was checked, and why", () => {
    expect(renderRefreshReady({ ...base, factCheck: { verdict: "unchecked", flagged: 0, unchecked: "language" } }).html).toContain(
      "does not read this site&#39;s language",
    );
    expect(
      renderRefreshReady({ ...base, factCheck: { verdict: "unchecked", flagged: 0, unchecked: "nothing_to_check" } }).html,
    ).toContain("had nothing to check");
    expect(renderRefreshReady({ ...base, factCheck: null }).html).toContain("No fact check result was stored");
  });

  it("offers an unsubscribe route in the footer that is a real setting", () => {
    expect(renderRefreshReady(base).footerNote).toContain("scheduled improvements are on");
  });
});

describe("payment failed", () => {
  const failedAt = "2026-09-01T10:00:00.000Z";
  const base = {
    accountName: "Acme Account",
    planLabel: "Managed",
    graceEndsAt: graceEndsAt(failedAt)!.toISOString(),
    amount: "€69.00",
  };

  /**
   * The banner and the email must agree. Both read `payment_failed_at` through
   * `graceEndsAt`, so the date in the inbox is the date on the screen.
   */
  it("states the same grace date the dunning banner computes", () => {
    const e = renderPaymentFailed(base);
    expect(e.subject).toContain("September 8");
    expect(e.html).toContain("September 8");
  });

  it("says plainly that nothing has stopped yet", () => {
    const e = renderPaymentFailed(base);
    expect(e.html).toContain("<strong>Nothing has stopped.</strong>");
    expect(e.html).toContain("Nothing is deleted");
    expect(e.html).toContain("https://app.altorank.co/settings/billing");
  });

  it("quotes an amount only when Stripe gave one", () => {
    expect(renderPaymentFailed(base).html).toContain("€69.00");
    expect(renderPaymentFailed({ ...base, amount: null }).html).toContain("was declined, so");
  });

  it("promises no grace week when the charge that failed was the trial's first", () => {
    const e = renderPaymentFailed({ ...base, firstCharge: true });
    expect(e.subject).not.toContain("September 8");
    expect(e.html).not.toContain("Nothing has stopped");
    expect(e.html).toContain("nothing new is drafted");
    expect(e.html).toContain("https://app.altorank.co/settings/billing");
  });
});

describe("subscription cancelled", () => {
  it("names the end date and offers the undo", () => {
    const e = renderSubscriptionCancelled({
      accountName: "Acme",
      planLabel: "Agency",
      endsAt: "2026-12-01T00:00:00Z",
    });
    expect(e.subject).toBe("Your plan ends on December 1, 2026");
    expect(e.html).toContain("Keep the plan instead");
    expect(e.html).toContain("stays readable and exportable");
  });

  it("tells a trial cancelled before its first charge that drafting stopped now, not at the date", () => {
    const e = renderSubscriptionCancelled({ accountName: "Acme", planLabel: "Managed", endsAt: "2026-10-06T12:00:00Z", trial: true });
    expect(e.subject).toBe("Your trial is cancelled; nothing will be charged");
    expect(e.html).toContain("Nothing new is drafted from now on");
    expect(e.html).toContain("trial ends on October 6, 2026");
    expect(e.html).toContain("stay yours to read and export, after the trial too");
    expect(e.html).toContain("Keep the plan instead");
    expect(e.html).not.toContain("Until then everything works");
  });

  it("stays honest when Stripe gave no date", () => {
    const e = renderSubscriptionCancelled({ accountName: null, planLabel: "Managed", endsAt: null });
    expect(e.subject).toBe("Your plan is set to end");
    expect(e.html).toContain("end of the period you have paid for");
  });

  /** The retention screen already asked. Asking again here is the dark pattern. */
  it("makes no discount offer", () => {
    const html = renderSubscriptionCancelled({ accountName: null, planLabel: "Managed", endsAt: null }).html;
    expect(html).not.toMatch(/discount|% off|special offer/i);
  });
});

describe("account paused and pause ending", () => {
  it("says what a pause stops and what it keeps", () => {
    const e = renderAccountPaused({ accountName: "Acme", pausedUntil: "2026-11-15", workspaceCount: 3 });
    expect(e.subject).toBe("Paused until November 15, 2026");
    expect(e.html).toContain("All 3 of your workspaces");
    expect(e.html).toContain("kept exactly as they are");
  });

  it("uses the singular for one site", () => {
    expect(renderAccountPaused({ accountName: null, pausedUntil: "2026-11-15", workspaceCount: 1 }).html).toContain(
      "Your workspace",
    );
  });

  /** A pause ends by itself at Stripe too, so the first sign would be a charge. */
  it("warns before billing resumes, in days", () => {
    expect(renderPauseEnding({ accountName: null, pausedUntil: "2026-11-15", daysLeft: 3 }).subject).toBe(
      "Your pause ends in 3 days",
    );
    expect(renderPauseEnding({ accountName: null, pausedUntil: "2026-11-15", daysLeft: 1 }).subject).toBe(
      "Your pause ends tomorrow",
    );
  });
});

describe("plan changed", () => {
  it("states the new allowance and which way the money went", () => {
    const up = renderPlanChanged({ fromLabel: "Managed", toLabel: "Agency", articleLimit: 400, upgrade: true });
    expect(up.subject).toBe("Your plan is now Agency");
    expect(up.html).toContain("400 articles a month");
    // Prorations go on the next invoice; nothing is charged at the switch.
    expect(up.html).toContain("added to your next invoice");
    expect(up.html).not.toMatch(/has charged/);

    const down = renderPlanChanged({ fromLabel: "Agency", toLabel: "Managed", articleLimit: 100, upgrade: false });
    expect(down.html).toContain("credited against your next invoice");
    expect(down.html).toContain("has been slowed to fit it");
  });

  it("charges and credits nothing during the trial, and says so", () => {
    for (const upgrade of [true, false]) {
      const e = renderPlanChanged({ fromLabel: "Managed", toLabel: "Agency", articleLimit: 400, upgrade, trialing: true });
      expect(e.html).toContain("Nothing has been charged");
      expect(e.html).toContain("first charge is at the Agency price");
      expect(e.html).not.toMatch(/next invoice|credited/);
    }
  });

  it("does not invent a ceiling for a plan that has none", () => {
    const e = renderPlanChanged({ fromLabel: "Agency", toLabel: "Custom", articleLimit: null, upgrade: true });
    expect(e.html).toContain("no metered article ceiling");
  });
});

describe("account emails", () => {
  it("welcomes without promising a ranking", () => {
    const e = renderWelcome({ name: "Dana", domain: "acme.com", beforeTrial: false });
    expect(e.subject).toBe("Your AltoRank account is live");
    expect(e.html).toContain("You are in, Dana");
    // Was `toContain("<strong>Nothing publishes without you.</strong>")`, the
    // opening of a paragraph that ended "there is no setting that turns it
    // off". Migration 079 added that setting and signup switches it on for the
    // very workspace this email announces, so the assertion was pinning a
    // false sentence in place. What the email must still say is the gate that
    // is real: no publish without an approval on record, and who may give one.
    expect(e.html).toContain("Nothing reaches your site without a person behind it.");
    expect(e.html).toContain("refuses anything with no approval on record");
    expect(e.html).not.toMatch(/no setting that turns it off/i);
    expect(e.html).not.toMatch(/guarantee|page one|rank first|number one/i);
  });

  it("works with no name and no site yet", () => {
    const e = renderWelcome({ name: null, domain: null, beforeTrial: false });
    expect(e.html).toContain("You are in<");
    expect(e.html).toContain("Add a workspace");
  });

  /** Self-host has no billing: quota is "self-host", unmetered, with no trial or card. */
  it("promises a self-hosted install no trial, card or free-draft count", () => {
    const e = renderWelcome({ name: null, domain: "acme.com", beforeTrial: false, selfHost: true });
    expect(e.html).toContain("This install has no plan, card or trial.");
    expect(e.html).not.toMatch(/day trial|are free to read|card is on file/);
  });

  it("names this install's own host as the only place to type the password", () => {
    const prev = process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://seo.selfhost.example";
    try {
      const e = renderPasswordChanged({ email: "a@x.co", at: "2026-09-06T12:00:00Z" });
      expect(e.html).toContain("anywhere but on seo.selfhost.example.");
      expect(e.html).not.toContain("on altorank.co");
    } finally {
      process.env.NEXT_PUBLIC_APP_URL = prev;
    }
  });

  it("tells somebody their password changed and how to act if it was not them", () => {
    const e = renderPasswordChanged({ email: "a@x.co", at: "2026-09-06T12:00:00Z" });
    expect(e.subject).toBe("Your AltoRank password was changed");
    expect(e.html).toContain("September 6, 2026");
    expect(e.html).toContain("https://app.altorank.co/reset-password");
    expect(e.html).toContain("never ask you for your password by email");
  });

  it("announces an API key without ever carrying its value", () => {
    const e = renderApiKeyCreated({
      keyName: "CI",
      prefix: "alto_ab12",
      createdBy: "Dana",
      canWrite: true,
      expiresAt: null,
    });
    expect(e.html).toContain("alto_ab12");
    expect(e.html).toContain("read <em>and change</em>");
    expect(e.html).toContain("does not expire");
    expect(e.html).toContain("not in this email");
  });

  it("says read-only when the key is read-only, and names an expiry when there is one", () => {
    const e = renderApiKeyCreated({
      keyName: "Reporting",
      prefix: "alto_cd34",
      createdBy: "Sam",
      canWrite: false,
      expiresAt: "2027-01-01T00:00:00Z",
    });
    expect(e.html).toContain("read only");
    expect(e.html).toContain("January 1, 2027");
  });

  it("names a blog key's site and says it reads nothing else", () => {
    const e = renderApiKeyCreated({
      keyName: "Client blog",
      prefix: "alto_ef56",
      createdBy: "Sam",
      canWrite: false,
      expiresAt: null,
      blogSite: "client-a.example",
    });
    expect(e.html).toContain("blog key for <strong>client-a.example</strong>");
    expect(e.html).toContain("nothing else");
    expect(e.html).not.toContain("read only");
  });

  /** An OAuth key goes straight to the client: nobody was shown it once. */
  it("names the member who granted a connector, and does not say its key was shown once", () => {
    const e = renderApiKeyCreated({
      keyName: "Some Agent (connector)",
      prefix: "alto_ef56",
      createdBy: "dana@acme.com",
      canWrite: true,
      expiresAt: null,
      connector: "Some Agent",
    });
    expect(e.html).toContain("<strong>dana@acme.com</strong> gave <strong>Some Agent</strong> access to the account");
    expect(e.html).not.toContain("shown once");
    expect(e.html).toContain("handed to Some Agent when access was granted");
    expect(e.preheader).toContain("approved by dana@acme.com");
  });
});

describe("nothing is being written", () => {
  /** The buyer test is now the usual reason; the email quotes its tally. */
  it("gives the buyer-test reason for an exhausted queue and quotes the verdicts", () => {
    const verdict = "0 qualified, 9 rejected (6 not a buyer search, 3 an existing page already targets it), 0 pending";
    const e = renderNothingWritten({ domain: "acme.com", reason: "queue-exhausted", verdict });
    expect(e.html).toContain("buyer test turned it down");
    expect(e.html).toContain(`What the last check found: ${verdict}.`);
    expect(e.html).not.toContain("provider noise");
    expect(e.html).not.toContain("from what the site already ranks for");
  });

  it("gives the reason and the one-minute fix, per reason", () => {
    expect(renderNothingWritten({ domain: "acme.com", reason: "no-keywords" }).subject).toBe(
      "Nothing is being written for acme.com",
    );
    expect(renderNothingWritten({ domain: "acme.com", reason: "queue-exhausted" }).subject).toContain(
      "run out of keywords",
    );
    expect(renderNothingWritten({ domain: "acme.com", reason: "pace-zero" }).html).toContain("weekly pace is set to zero");
  });

  it("names the resume date for a paused site when it has one", () => {
    const e = renderNothingWritten({ domain: "acme.com", reason: "paused", pausedUntil: "2026-10-01" });
    expect(e.html).toContain("October 1, 2026");
  });

  /** Not an incident report: nothing is wrong, and the email should say so. */
  it("does not alarm", () => {
    const html = renderNothingWritten({ domain: "acme.com", reason: "no-keywords" }).html;
    expect(html).toContain("Nothing is wrong with the site or the account");
    expect(html).toContain("one email a week at most");
  });
});

describe("isoWeek", () => {
  it("keys a week, not a day", () => {
    expect(isoWeek(new Date("2026-09-06T23:00:00Z"))).toBe(isoWeek(new Date("2026-09-02T01:00:00Z")));
    expect(isoWeek(new Date("2026-09-07T00:00:00Z"))).not.toBe(isoWeek(new Date("2026-09-06T00:00:00Z")));
  });
});

describe("setup fell short", () => {
  const line = "Set up, but nothing could be scheduled yet: we could not reach your site just now (timed out after 10s). The next look is already scheduled.";

  it("says what the run said, in its words, and offers Try again", () => {
    const e = renderSetupFailed({ domain: "acme.com", line, transient: false });
    expect(e.subject).toBe("Setup didn't finish for acme.com");
    expect(e.html).toContain("could not reach your site just now");
    expect(e.html).toContain("https://app.altorank.co/onboarding");
    expect(e.html).toContain("Try again");
    expect(e.html).toContain("add a keyword by hand");
    expect(e.footerNote).toContain("one of these a day");
  });

  it("for a blip, says the next look is scheduled instead of sending the person to click", () => {
    const e = renderSetupFailed({ domain: "acme.com", line, transient: true });
    expect(e.html).toContain("next look is already scheduled");
    expect(e.html).toContain("Try again now");
    expect(e.html).not.toContain("add a keyword by hand");
  });

  /** Before the trial, Keywords redirects back to /onboarding; only /connect opens. */
  it("does not send an account before its trial to Keywords", () => {
    const e = renderSetupFailed({ domain: "acme.com", line: "We could not read the site.", transient: false, beforeTrial: true });
    expect(e.html).not.toContain("Keywords");
    expect(e.html).toContain("connect Search Console from Integrations");
  });

  it("never claims anything was written", () => {
    const e = renderSetupFailed({ domain: null, line: "Onboarding failed.", transient: false });
    expect(e.subject).toBe("Setup didn't finish for your site");
    expect(e.html).toContain("Nothing has been written or published");
    expect(e.html).not.toMatch(/draft|is coming|will be written/);
  });

  /** A run that stopped to ask is not a failure, and a retry buys the same question. */
  it("asks the run's own question instead of saying setup failed", () => {
    const proposal = renderSetupFailed({ domain: "acme.com", line: "ignored", transient: false, ask: { kind: "proposal", term: "garden office cost", angle: "What a garden office costs" } });
    expect(proposal.subject).toBe("Your first article for acme.com is one click away");
    expect(proposal.html).toContain("What a garden office costs");
    expect(proposal.html).toContain("Write this article");
    const business = renderSetupFailed({ domain: "acme.com", line: "ignored", transient: false, ask: { kind: "business" } });
    expect(business.subject).toBe("One question before your first article for acme.com");
    expect(business.html).toContain("What do you sell, and to whom?");
    for (const e of [proposal, business]) {
      expect(e.html).not.toMatch(/Try again|didn't finish|Search Console/);
      expect(e.html).toContain("/onboarding");
    }
  });
});

describe("setup was never finished", () => {
  const base = { domain: "acme.com", draft: null, keywordCount: 0, unreadable: null, beforeTrial: false };
  const draft = { articleId: "art-1", title: "How to choose a CRM", keyword: "best crm" };

  it("with a draft: leads with the article, links to it and back to the last setup step, and says nothing publishes unapproved", () => {
    const e = renderSetupUnfinished({ ...base, draft, keywordCount: 8 });
    expect(e.subject).toBe("While you were away: a first draft for acme.com");
    expect(e.html).toContain("How to choose a CRM");
    expect(e.html).toContain("best crm");
    expect(e.html).toContain("https://app.altorank.co/content/art-1");
    expect(e.html).toContain("https://app.altorank.co/onboarding");
    // One screen since 2026-09-11: there is no step to deep-link to.
    expect(e.html).not.toContain("?step=");
    expect(e.html).toContain("Nothing publishes until you approve it");
    expect(e.footerNote).toContain("only email about it");
  });

  it("without a draft: states the measured count and offers setup, and never promises an article", () => {
    const e = renderSetupUnfinished({ ...base, keywordCount: 8 });
    expect(e.subject).toBe("We read acme.com while you were away");
    expect(e.html).toContain("<strong>8</strong> keywords");
    expect(e.html).toContain("No article has been written yet");
    expect(e.html).toContain("https://app.altorank.co/onboarding");
    // One screen since 2026-09-11: there is no step to deep-link to.
    expect(e.html).not.toContain("?step=");
    expect(e.html).not.toContain("/content/");
    expect(e.html).not.toMatch(/drafted|is coming|will be written/);
  });

  /** A count of zero is not a fact worth stating; an unreadable site is. */
  it("shows no number that was not measured", () => {
    const zero = renderSetupUnfinished(base).html;
    expect(zero).not.toMatch(/\b0\b keyword/);
    expect(zero).not.toContain("found");
    const unread = renderSetupUnfinished({ ...base, unreadable: "not one page answered" }).html;
    expect(unread).toContain("could not: not one page answered");
    expect(unread).not.toContain("keyword");
  });

  it("singularises one keyword", () => {
    expect(renderSetupUnfinished({ ...base, keywordCount: 1 }).html).toContain("<strong>1</strong> keyword it");
  });

  it("escapes the title", () => {
    const e = renderSetupUnfinished({ ...base, draft: { ...draft, title: "<img src=x>" } });
    expect(e.html).not.toContain("<img");
    expect(e.html).toContain("&lt;img");
  });
});

describe("trial started", () => {
  const base = { planLabel: "Managed", planPrice: "€69/mo", endsAt: "2026-10-02T10:00:00.000Z" };

  it("leads with the week going to the writer when the trial is what lifted the hold", () => {
    const e = renderTrialStarted({ ...base, weekHandedOff: true });
    expect(e.preheader).toMatch(/^The rest of this week goes to the writer now\./);
    expect(e.html).toContain("<strong>The rest of this week goes to the writer now.</strong>");
    // The hand-off, which is true when this is sent - never "being written",
    // which is not known yet (the email goes out before any draft starts).
    expect(e.html).not.toMatch(/being written|drafting has started/i);
    expect(e.html).toContain("We email you when they are there.");
    // The charge date is still the one thing a card trial must say.
    expect(e.html).toContain("October 2");
    expect(e.html.indexOf("goes to the writer")).toBeLessThan(e.html.indexOf("the first charge"));
  });

  it("says only what the plan opens when nothing was handed to the writer", () => {
    const e = renderTrialStarted(base);
    expect(e.html).not.toContain("goes to the writer");
    expect(e.preheader).toBe("First charge on October 2 unless you cancel before then.");
  });
});

describe("a first look planned nothing: the operators' email", () => {
  const pool = {
    stage: "qualification" as const,
    cause: "buyer_mismatch",
    keywords: 144,
    qualified: 0,
    rejected: { buyer_mismatch: 117 },
    pending: { unjudged: 27 },
    summary: "None of 144 searches qualified; the largest group: not a buyer search.",
  };

  it("says whose site, whom to write to, and which stage emptied the pool", () => {
    const e = renderNothingPlannedOps({ runId: "run-1", domain: "acme-clinic.example", contacts: ["owner@acme-clinic.example"], pool, preTrial: true });
    expect(e.subject).toBe("Nothing planned for acme-clinic.example");
    expect(e.html).toContain("owner@acme-clinic.example");
    expect(e.html).toContain("Stage that emptied the pool: qualification (largest group: buyer_mismatch)");
    expect(e.html).toContain("144 keyword rows, 0 qualified");
    expect(e.html).toContain(pool.summary);
    // Nobody was promised a reply (2026-10-25).
    expect(e.html).not.toContain("within 24 hours");
    expect(e.html).toContain("no reply was promised");
    expect(e.html).toContain("run-1");
    expect(e.footerNote).toContain("ADMIN_EMAILS");
  });

  it("says no reply was promised to an account that never saw the trial step", () => {
    const e = renderNothingPlannedOps({ runId: "run-1", domain: "acme-clinic.example", contacts: [], pool, preTrial: false });
    expect(e.subject).toBe("Nothing planned for acme-clinic.example");
    expect(e.html).toContain("no reply was promised");
    expect(e.html).not.toContain("was told the team would write");
    const unknown = renderNothingPlannedOps({ runId: "run-1", domain: "acme-clinic.example", contacts: [], pool, preTrial: null });
    expect(unknown.html).toContain("could not be read");
  });

  it("still sends, and says so, when the run recorded no reason", () => {
    const e = renderNothingPlannedOps({ runId: "run-1", domain: null, contacts: [], pool: null, preTrial: true });
    expect(e.html).toContain("did not record which stage emptied the pool");
    expect(e.html).toContain("No member address was found");
  });

  it("sends nothing, and reads nothing, when no operator is configured", async () => {
    const saved = process.env.ADMIN_EMAILS;
    delete process.env.ADMIN_EMAILS;
    try {
      const unreachable = { from: () => { throw new Error("must not read"); } } as never;
      expect(await notifyOperatorsNothingPlanned(unreachable, { accountId: "a", workspaceId: "w" }, { runId: "r", domain: null, pool, preTrial: true })).toEqual({ sent: 0, skipped: 0, failed: 0 });
    } finally {
      if (saved !== undefined) process.env.ADMIN_EMAILS = saved;
    }
  });
});

describe("search-data balance, to the operators", () => {
  it("says what is left and what it stops", () => {
    const low = renderProviderBalanceOps({ balance: 6.5, empty: false, threshold: 10 });
    expect(low.subject).toBe("DataForSEO balance is low: $6.50 left");
    expect(low.html).toContain("under the $10 warning line");
    expect(low.footerNote).toContain("ADMIN_EMAILS");
    const empty = renderProviderBalanceOps({ balance: -0.04, empty: true, threshold: 10 });
    expect(empty.subject).toBe("DataForSEO balance is empty: first looks cannot plan");
    expect(empty.html).toContain("$-0.04");
    expect(empty.html).toContain("do not use up the account's free runs");
  });

  it("is one email a UTC day, and nothing when no operator is configured", async () => {
    const saved = process.env.ADMIN_EMAILS;
    delete process.env.ADMIN_EMAILS;
    try {
      const unreachable = { from: () => { throw new Error("must not read"); } } as never;
      expect(await notifyOperatorsProviderBalance(unreachable, { balance: 1, empty: false, threshold: 10 })).toEqual({ sent: 0, skipped: 0, failed: 0 });
    } finally {
      if (saved !== undefined) process.env.ADMIN_EMAILS = saved;
    }
  });
});

describe("setup-failed email timing", () => {
  /** A first look takes about three minutes as measured; the email said one. */
  it("never promises a retry takes about a minute", () => {
    for (const a of [
      { domain: "acme.com", line: "We could not read the site.", transient: false },
      { domain: "acme.com", line: "We could not read the site.", transient: true },
      { domain: "acme.com", line: "We could not read the site.", transient: false, beforeTrial: true },
    ]) {
      const e = renderSetupFailed(a);
      expect(e.html).not.toContain("about a minute");
      expect(e.html).toContain("a few minutes");
    }
  });
});

describe("win-back confirmations and the re-armed trial reminder", () => {
  it("keys the trial reminder by the trial's end date, so an extended trial is reminded again", () => {
    const first = trialEndingSubjectId("acc", "sub_1", "2026-12-05T10:00:00.000Z");
    expect(first).toBe("acc:sub_1:2026-12-05");
    // A redelivery of the same event carries the same date: still once.
    expect(trialEndingSubjectId("acc", "sub_1", "2026-12-05T10:00:00.000Z")).toBe(first);
    expect(trialEndingSubjectId("acc", "sub_1", "2026-12-12T10:00:00.000Z")).not.toBe(first);
    expect(trialEndingSubjectId("acc", "sub_1", null)).toBe("acc:sub_1");
  });

  it("does not state a seven-day trial in the reminder, which may now be longer", () => {
    const e = renderTrialEnding({ planLabel: "Managed", planPrice: "€69 a month", endsAt: "2026-12-12T10:00:00Z" });
    expect(e.html).toContain("Your trial is nearly over");
    expect(e.html).not.toMatch(/\d+-day trial/);
  });

  it("confirms the extension with the new date and the charge", () => {
    const e = renderTrialExtended({ planLabel: "Managed", planPrice: "€69 a month", endsAt: "2026-12-12T10:00:00Z", days: 7 });
    expect(e.subject).toContain("Your trial now ends on");
    expect(e.html).toContain("7 more days on your trial");
    expect(e.html).toContain("€69 a month");
    expect(e.html).toContain("cancel from the Billing page");
  });

  it("confirms the discount in the coupon's words, with no figure of its own", () => {
    const e = renderWinbackDiscount({ planLabel: "Managed", description: "30% off for the next 3 months" });
    expect(e.html).toContain("30% off for the next 3 months");
    expect(e.subject).toBe("Your Managed plan continues, with a discount");
  });

  it("makes no offer in the cancellation confirmation", () => {
    const e = renderSubscriptionCancelled({ accountName: null, planLabel: "Managed", endsAt: "2026-12-10T00:00:00Z" });
    expect(e.html).not.toMatch(/% off|discount|more days/i);
  });
});
