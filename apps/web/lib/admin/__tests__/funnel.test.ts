import { describe, expect, it } from "vitest";
import {
  acquisitionRows,
  accountActivity,
  depthRows,
  endingRows,
  gateAnswerRows,
  histogram,
  percentile,
  returnRows,
  spanRows,
  activationCounts,
  checkoutRows,
  buildJourney,
  draftEvidence,
  firstStepsByUser,
  firstUseRows,
  funnelRows,
  isInternalEmail,
  outcomeReason,
  runOutcome,
  runOutcomeRows,
  signupsByDay,
  spanLabel,
  type FunnelRun,
  type Journey,
} from "../funnel";
import type { UserOrigin } from "../user-origin";

const chatgpt: UserOrigin = { kind: "campaign", label: "chatgpt.com", detail: null };
const unknown: UserOrigin = { kind: "unknown", label: "—", detail: "not recorded" };

const run = (over: Partial<FunnelRun> = {}): FunnelRun => ({
  account_id: "a1",
  status: "partial",
  started_at: "2026-11-16T06:13:23Z",
  finished_at: "2026-11-16T06:17:22Z",
  article_id: null,
  keywords_found: 23,
  phases: [
    { phase: "scanning", status: "done", detail: "Learned how your site writes." },
    { phase: "planning", status: "partial", detail: "Every search we checked is won by providers' own pages." },
  ],
  error: null,
  ...over,
});

const journey = (over: Partial<Parameters<typeof buildJourney>[0]> = {}): Journey =>
  buildJourney({
    user: { id: "u1", email: "owner@shop.com", createdAt: "2026-11-16T06:11:41Z" },
    origin: chatgpt,
    page: "/tools/backlink-checker/",
    account: { id: "a1", plan_status: "inactive", attribution_source: null },
    site: "shop.com",
    steps: undefined,
    runs: [],
    firstArticleAt: null,
    ...over,
  });

describe("draft evidence across an account’s sites", () => {
  const article = { id: "a", workspace_id: "site", status: "review", word_count: 600, created_at: "2026-11-16T07:01:00Z" };
  const linked = run({ workspace_id: "site", article_id: "a" });

  it.each([
    { status: "drafting", word_count: 300 },
    { status: "error", word_count: 0 },
    { status: "review", word_count: 0 },
    { status: "live", word_count: null },
  ])("excludes unfinished rows even with a pointer ($status, $word_count)", (change) => {
    const j = journey(draftEvidence([{ ...article, ...change }], [linked]));
    expect(j.at.draft_written).toBeUndefined();
    expect(j.firstRun).toBe("missed");
    expect(j.runOutcome).not.toBeNull();
  });

  it("counts a different site’s article for the account but never credits it to the wrong run", () => {
    const other = { ...article, workspace_id: "other" };
    const j = journey(draftEvidence([other], [linked]));
    expect(j.at.draft_written).toBe(other.created_at);
    expect(j.firstRun).toBe("missed");
  });

  it("keeps a later recovery after archiving and ignores earlier empty placeholders", () => {
    const second = { ...article, id: "b", status: "archived" };
    const placeholder = { ...article, word_count: 0, created_at: "2026-11-16T06:14:00Z" };
    const retry = run({ workspace_id: "site", article_id: "b", started_at: "2026-11-16T07:00:00Z", finished_at: "2026-11-16T07:05:00Z" });
    const j = journey(draftEvidence([second, placeholder], [retry, linked]));
    expect(j.firstRun).toBe("recovered");
    expect(j.at.draft_written).toBe(second.created_at);
  });
});

describe("firstStepsByUser", () => {
  it("excludes events from accounts the owner joined later and retains legacy user-only events", () => {
    const context = { userId: "owner", step: "offer_seen" };
    const scoped = firstStepsByUser([
      { account_id: "invited", created_at: "2026-11-16T06:12:20Z", context },
      { account_id: "primary", created_at: "2026-11-16T06:13:20Z", context },
      { account_id: null, created_at: "2026-11-16T06:12:10Z", context: { ...context, step: "wizard_opened" } },
    ], () => "primary");
    expect(scoped.get("owner")?.get("offer_seen")).toBe("2026-11-16T06:13:20Z");
    expect(scoped.get("owner")?.get("wizard_opened")).toBe("2026-11-16T06:12:10Z");
  });

  it("keeps each user's first time at each step and skips rows without a user or a step", () => {
    const steps = firstStepsByUser([
      { created_at: "2026-11-16T06:12:20Z", context: { userId: "u1", step: "gate_shown" } },
      { created_at: "2026-11-16T06:12:10Z", context: { userId: "u1", step: "gate_shown" } },
      { created_at: "2026-11-16T06:12:11Z", context: { userId: "u2", step: "wizard_opened" } },
      { created_at: "2026-11-16T06:12:12Z", context: { step: "wizard_opened" } },
      { created_at: "2026-11-16T06:12:13Z", context: null },
    ]);
    expect(steps.get("u1")?.get("gate_shown")).toBe("2026-11-16T06:12:10Z");
    expect(steps.get("u2")?.size).toBe(1);
    expect(steps.size).toBe(2);
  });
});

describe("activation", () => {
  const signup = Date.parse("2026-11-16T06:11:41Z");
  const hour = 3600000;
  const time = (hours: number) => new Date(signup + hours * hour).toISOString();
  const event = (step: string, offset: number, account_id = "a1") =>
    ({ account_id, created_at: time(offset), context: { step } });

  it("joins unordered checkout signals by account and session, even on a retry", () => {
    const attempt = (step: string, checkoutId: string, offset = 1, account = "a1") => ({
      ...event(step, offset, account), context: { step, checkoutId, checkout: "embedded" },
    });
    const activity = accountActivity([
      attempt("checkout_completed", "second"), attempt("checkout_mounted", "second"),
      attempt("checkout_ready", "first"), attempt("checkout_ready", "second"),
      attempt("checkout_ready", "second"), attempt("checkout_expired", "first"),
      attempt("checkout_closed", "second"), attempt("checkout_failed", "first", 1, "other"),
      attempt("checkout_ready", "late", 168), attempt("checkout_mounted", "unknown"),
    ]).get("a1");
    const j = journey({ activity });
    expect(checkoutRows([j, j])).toEqual([{ ui: "embedded", ready: 2, handoff: 1, closed: 1, failed: 0, completed: 1, expired: 1 }]);
    expect(j.at.trial_started).toBeUndefined();
  });

  it("counts recovered runs separately from first drafts", () => {
    const later = run({ article_id: "draft", started_at: time(1) });
    expect(journey({ runs: [later, run()] }).firstRun).toBe("recovered");
    expect(journey({ runs: [later] }).firstRun).toBe("wrote");
    expect(journey({ runs: [run()] }).firstRun).toBe("missed");
    expect(journey().firstRun).toBeNull();
  });

  it("uses the first webhook even after cancellation and counts overlapping actions once", () => {
    const events = [
      event("article_approved", 4), event("trial_started", 2), event("trial_started", 1),
      event("article_opened", 0), event("article_opened", 25), event("article_opened", 2, "other"),
      event("article_copied", 2), event("article_copied", 3),
    ];
    const j = journey({ activity: accountActivity(events).get("a1") });
    expect(j.at.trial_started).toBe(time(1));
    expect(activationCounts([j], new Date(time(192)))).toEqual({ mature: 1, trials: 1, opened: 0, copied: 1, approved: 1, used: 1 });
    expect(activationCounts([j], new Date(time(191))).mature).toBe(0);
  });

  it("excludes plan-only timestamps and trials outside the seven-day window", () => {
    const late = journey({ activity: accountActivity([event("trial_started", 168)]).get("a1") });
    const undated = journey({ account: { id: "a1", plan_status: "active", attribution_source: null } });
    expect(activationCounts([late, undated], new Date(time(300)))).toMatchObject({ mature: 2, trials: 0, used: 0 });
  });
});

describe("runOutcome", () => {
  it("names the phase that did not finish, and nothing for a run that wrote an article", () => {
    expect(runOutcome(run())).toBe("planning: Every search we checked is won by providers' own pages.");
    expect(runOutcome(run({ article_id: "art" }))).toBeNull();
    expect(runOutcome(run({ status: "running" }))).toBe("Still running");
    expect(runOutcome(run({ status: "error", error: "provider timed out", phases: [] }))).toBe("provider timed out");
    expect(runOutcome(run({ phases: [] }))).toBe("Finished partial with no article");
    expect(runOutcome(undefined)).toBeNull();
  });

  it("groups outcomes that differ only in their numbers", () => {
    expect(outcomeReason("keywords: 23 kept of 67")).toBe(outcomeReason("keywords: 15 kept of 19"));
  });
});

describe("buildJourney", () => {
  it("stops at signup when nothing else was recorded", () => {
    const j = journey();
    expect(j.furthest).toBe("signed_up");
    expect(j.at).toEqual({ signed_up: "2026-11-16T06:11:41Z" });
    expect(j.runOutcome).toBeNull();
  });

  it("reads a run that planned nothing as started, not written, and says why", () => {
    const j = journey({
      steps: new Map([
        ["wizard_opened", "2026-11-16T06:12:10Z"],
        ["site_read_finished", "2026-11-16T06:12:20Z"],
      ]),
      runs: [run()],
    });
    expect(j.furthest).toBe("run_started");
    expect(j.at.run_started).toBe("2026-11-16T06:13:23Z");
    expect(j.at.draft_written).toBeUndefined();
    expect(j.runOutcome).toMatch(/^planning:/);
    expect(j.runs).toBe(1);
  });

  it("counts a draft the nightly cron wrote after a failed run", () => {
    const j = journey({ runs: [run()], firstArticleAt: "2026-11-17T02:00:00Z" });
    expect(j.at.draft_written).toBe("2026-11-17T02:00:00Z");
    expect(j.runOutcome).toBeNull();
  });

  it("takes trial and paid from the plan Stripe mirrored when no step says so", () => {
    expect(journey({ account: { id: "a1", plan_status: "trialing", attribution_source: null } }).furthest).toBe("trial_started");
    const paid = journey({ account: { id: "a1", plan_status: "active", attribution_source: "ai" } });
    expect(paid.furthest).toBe("paid");
    expect(paid.declared).toBe("ai");
  });
});

describe("funnelRows", () => {
  it("counts each stage's own rows, the share of the stage before, and where journeys end", () => {
    const gate = journey({
      user: { id: "u2", email: "b@b.com", createdAt: "2026-11-16T07:00:00Z" },
      steps: new Map([
        ["wizard_opened", "2026-11-16T07:00:30Z"],
        ["gate_shown", "2026-11-16T07:10:00Z"],
      ]),
      runs: [run({ article_id: "art", started_at: "2026-11-16T07:01:00Z", finished_at: "2026-11-16T07:06:00Z" })],
    });
    const rows = funnelRows([journey(), gate]);
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.signed_up).toMatchObject({ reached: 2, ofCohort: 1, within: null, ofWithin: null, stoppedHere: 1 });
    expect(by.wizard_opened).toMatchObject({ reached: 1, ofCohort: 0.5, within: "signed_up", ofWithin: 0.5 });
    expect(by.gate_shown).toMatchObject({ reached: 1, stoppedHere: 1, medianMinutes: 10 });
    expect(by.paid).toMatchObject({ reached: 0, within: "trial_started", ofWithin: 0 });
    expect(rows.reduce((n, r) => n + r.stoppedHere, 0)).toBe(2);
  });

  it("prints a share of an earlier stage only where this one is contained in it", () => {
    // The cardless preview: the draft, the offer and the click, with no gate at all.
    const preview = journey({
      steps: new Map([
        ["preview_opened", "2026-11-16T06:20:00Z"],
        ["offer_seen", "2026-11-16T06:21:00Z"],
        ["trial_clicked", "2026-11-16T06:22:00Z"],
      ]),
      runs: [run({ article_id: "art" })],
    });
    const by = Object.fromEntries(funnelRows([preview, journey()]).map((r) => [r.key, r]));
    expect(by.gate_shown).toMatchObject({ reached: 0, within: null, ofWithin: null });
    for (const key of ["preview_opened", "offer_seen", "trial_clicked", "trial_started"] as const) {
      expect(by[key]).toMatchObject({ within: null, ofWithin: null });
    }
    expect(by.preview_opened.reached).toBe(1);
    expect(by.draft_used).toMatchObject({ reached: 0, within: "draft_written", ofWithin: 0 });
    expect(preview.furthest).toBe("trial_clicked");
  });
});

describe("the first chosen act", () => {
  const signup = Date.parse("2026-11-16T06:11:41Z");
  const time = (hours: number) => new Date(signup + hours * 3600000).toISOString();
  const event = (step: string, offset: number, account_id = "a1") => ({ account_id, created_at: time(offset), context: { step } });
  const written = { runs: [run({ article_id: "art", finished_at: time(0.1) })] };

  it("is the earliest edit, copy or approval, with or without a trial, and never an open", () => {
    const opened = journey({ ...written, activity: accountActivity([event("article_opened", 1)]).get("a1") });
    expect(opened.at.draft_used).toBeUndefined();
    expect(opened.firstUse).toBeNull();
    expect(opened.furthest).toBe("draft_written");

    const used = journey({
      ...written,
      activity: accountActivity([
        event("article_approved", 30), event("article_opened", 1), event("preview_draft_saved", 2),
        event("article_copied", 3), event("article_copied", 1, "other"),
      ]).get("a1"),
    });
    expect(used.at.draft_used).toBe(time(2));
    expect(used.firstUse).toBe("preview_draft_saved");
    expect(used.furthest).toBe("draft_used");
    expect(used.at.trial_started).toBeUndefined();
  });

  it("leaves out an act dated before the signup", () => {
    const j = journey({ ...written, activity: accountActivity([event("article_copied", -1)]).get("a1") });
    expect(j.at.draft_used).toBeUndefined();
  });

  it("counts each account under its first act, and the share of drafts written", () => {
    const copied = journey({ ...written, activity: accountActivity([event("article_copied", 1.1)]).get("a1") });
    const idle = journey(written);
    expect(firstUseRows([copied, idle, journey()])).toEqual([
      { act: "preview_draft_saved", label: "Edited and saved", accounts: 0, medianMinutesFromDraft: null },
      { act: "article_copied", label: "Copied it out", accounts: 1, medianMinutesFromDraft: 60 },
      { act: "article_approved", label: "Approved it", accounts: 0, medianMinutesFromDraft: null },
    ]);
    const by = Object.fromEntries(funnelRows([copied, idle, journey()]).map((r) => [r.key, r]));
    expect(by.draft_used).toMatchObject({ reached: 1, ofWithin: 0.5, stoppedHere: 1 });
  });

  it("is all zeros for an empty cohort", () => {
    expect(funnelRows([]).every((r) => r.reached === 0 && r.ofCohort === 0)).toBe(true);
  });
});

describe("runOutcomeRows", () => {
  it("groups the sites each reason stranded, most common first", () => {
    const rows = runOutcomeRows([
      journey({ runs: [run()], site: "a.com" }),
      journey({ runs: [run()], site: "b.com" }),
      journey({ runs: [run({ phases: [{ phase: "scanning", status: "skipped", detail: "Too little readable text." }] })], site: "c.com" }),
      journey(),
    ]);
    expect(rows.map((r) => [r.users, r.sites])).toEqual([
      [2, ["a.com", "b.com"]],
      [1, ["c.com"]],
    ]);
  });
});

describe("acquisitionRows", () => {
  it("groups by source, page and declared channel, with the unrecorded row last", () => {
    const journeys = [
      journey(),
      journey({ runs: [run({ article_id: "art" })], steps: new Map([["gate_shown", "2026-11-16T06:20:00Z"]]) }),
      journey({ origin: unknown, page: null }),
    ];
    expect(acquisitionRows(journeys, "source")).toEqual([
      { value: "chatgpt.com", signups: 2, drafts: 1, gate: 1, used: 0, trialClicks: 0, trials: 0, paid: 0 },
      { value: "Not recorded", signups: 1, drafts: 0, gate: 0, used: 0, trialClicks: 0, trials: 0, paid: 0 },
    ]);
    expect(acquisitionRows(journeys, "page").map((r) => r.value)).toEqual(["/tools/backlink-checker/", "No page on the link"]);
    expect(acquisitionRows(journeys, "declared")).toHaveLength(1);
  });
});

describe("signupsByDay", () => {
  it("fills the empty days of the window", () => {
    const days = signupsByDay([journey(), journey()], 3, new Date("2026-11-17T12:00:00Z"));
    expect(days).toEqual([
      { day: "2026-11-15", n: 0 },
      { day: "2026-11-16", n: 2 },
      { day: "2026-11-17", n: 0 },
    ]);
  });
});

describe("labels", () => {
  it("reads spans and internal addresses", () => {
    expect([spanLabel(null), spanLabel(0.2), spanLabel(12), spanLabel(180), spanLabel(4320)]).toEqual(["—", "< 1 min", "12 min", "3 h", "3 d"]);
    expect(isInternalEmail("hello@altorank.co")).toBe(true);
    expect(isInternalEmail("owner+test@shop.com")).toBe(true);
    expect(isInternalEmail("owner@shop.com")).toBe(false);
  });
});

describe("the cuts a signup's own facts allow", () => {
  const facts = (over: Partial<Journey["facts"]>) => journey({ facts: over });

  it("counts a visit that ran two free tools under each, and lists known values at 0", () => {
    const journeys = [facts({ tools: ["backlink-checker", "keyword-research"] }), facts({ tools: ["backlink-checker"] }), facts({})];
    expect(acquisitionRows(journeys, "tool").map((r) => [r.value, r.signups])).toEqual([
      ["backlink-checker", 2],
      ["keyword-research", 1],
      ["No free tool used", 1],
    ]);
    expect(acquisitionRows([facts({ device: "phone", inApp: "instagram" }), facts({ device: "desktop" })], "device", ["phone", "tablet", "desktop"]).map((r) => [r.value, r.signups])).toEqual([
      ["desktop", 1],
      ["phone in instagram", 1],
      ["phone", 0],
      ["tablet", 0],
    ]);
  });

  it("reads campaign, language, platform and site language, with the unrecorded row last", () => {
    const journeys = [facts({ campaign: "launch", browserLanguage: "it", platform: "wordpress", siteLanguage: "it" }), facts({})];
    for (const [dimension, value, none] of [
      ["campaign", "launch", "No campaign on the link"],
      ["language", "it", "Not recorded"],
      ["platform", "wordpress", "Not detected"],
      ["siteLanguage", "it", "No site"],
    ] as const) {
      expect(acquisitionRows(journeys, dimension).map((r) => r.value)).toEqual([value, none]);
    }
  });
});

describe("coming back", () => {
  const signup = "2026-11-16T06:11:41Z";
  const step = (name: string, at: string, more: Record<string, unknown> = {}) => ({ account_id: "a1", created_at: at, context: { step: name, userId: "u1", ...more } });
  const now = new Date("2026-11-30T00:00:00Z");

  it("is a person's own act on a later UTC day, never the server's", () => {
    const sameDay = journey({ activity: accountActivity([step("gate_shown", "2026-11-16T23:59:00Z")]).get("a1") });
    expect(sameDay).toMatchObject({ returnedAt: null, activeDays: 1 });
    const serverOnly = journey({ activity: accountActivity([step("run_started", "2026-11-17T03:00:00Z"), step("trial_started", "2026-11-18T03:00:00Z")]).get("a1") });
    expect(serverOnly).toMatchObject({ returnedAt: null, activeDays: 1 });
    const back = journey({ activity: accountActivity([step("article_opened", "2026-11-19T08:00:00Z"), step("offer_seen", "2026-11-17T00:00:01Z")]).get("a1") });
    expect(back).toMatchObject({ returnedAt: "2026-11-17T00:00:01Z", activeDays: 3 });
    expect(journey({ visits: ["2026-11-20T10:00:00Z", "2026-11-15T10:00:00Z"] })).toMatchObject({ returnedAt: "2026-11-20T10:00:00Z", activeDays: 2 });
  });

  it("asks only signups old enough to have had another day", () => {
    const back = journey({ visits: ["2026-11-18T06:11:41Z"], firstArticleAt: "2026-11-16T06:20:00Z" });
    const gone = journey({});
    const fresh = journey({ user: { id: "u2", email: "new@shop.com", createdAt: "2026-11-29T12:00:00Z" } });
    const rows = Object.fromEntries(returnRows([back, gone, fresh], now).map((r) => [r.group, r]));
    expect(rows["All signups"]).toMatchObject({ eligible: 2, returned: 1, share: 0.5, medianDaysToReturn: 2 });
    expect(rows["With a draft"]).toMatchObject({ eligible: 1, returned: 1, share: 1 });
    expect(rows["Without a draft"]).toMatchObject({ eligible: 1, returned: 0, share: 0 });
    expect(rows["Clicked start trial"]).toMatchObject({ eligible: 0, share: null });
  });

  it("keeps the first refusal and the last setup ending", () => {
    const activity = accountActivity([
      step("gate_answer", "2026-11-17T10:00:00Z", { reason: "card", via: "email" }),
      step("gate_answer", "2026-11-16T10:00:00Z", { reason: "price", via: "gate" }),
      step("gate_answer", "2026-11-15T10:00:00Z", { reason: "free beer" }),
      step("setup_ending_shown", "2026-11-16T06:20:00Z", { ending: "writing" }),
      step("setup_ending_shown", "2026-11-16T06:25:00Z", { ending: "article" }),
    ]).get("a1");
    const j = journey({ activity });
    expect(j.gateAnswer).toEqual({ reason: "price", via: "gate" });
    expect(j.ending).toBe("article");
    const answers = Object.fromEntries(gateAnswerRows([j, journey({})]).map((r) => [r.reason, r]));
    expect(answers.price).toMatchObject({ accounts: 1, atGate: 1, byEmail: 0 });
    expect(answers.card.accounts).toBe(0);
    const endings = Object.fromEntries(endingRows([j, journey({})]).map((r) => [r.ending, r]));
    expect(endings.article.accounts).toBe(1);
    expect(endings.proposal.accounts).toBe(0);
  });
});

describe("depth and time", () => {
  it("buckets with the last one open-ended and none missing", () => {
    expect(histogram([0, 1, 1, 2, 3, 9], [0, 1, 2, 4])).toEqual([
      { label: "0", n: 1 },
      { label: "1", n: 2 },
      { label: "2–3", n: 2 },
      { label: "4+", n: 1 },
    ]);
    expect(depthRows([]).map((r) => r.buckets.every((b) => b.n === 0))).toEqual([true, true, true]);
  });

  it("takes the nearest-rank percentile", () => {
    expect(percentile([], 0.9)).toBeNull();
    expect(percentile([5], 0.9)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  });

  it("times a pair only where both ends have a time of their own", () => {
    const wrote = journey({ firstArticleAt: "2026-11-16T06:21:41Z" });
    const planOnly = journey({ account: { id: "a1", plan_status: "active", attribution_source: null } });
    const rows = Object.fromEntries(spanRows([wrote, planOnly]).map((r) => [r.label, r]));
    expect(rows["Signup → draft written"]).toMatchObject({ accounts: 1, medianMinutes: 10, p90Minutes: 10 });
    expect(rows["Trial started → paying"]).toMatchObject({ accounts: 0, medianMinutes: null });
  });

  it("flags the contained stage that lost the most, and none when nothing was lost", () => {
    const opened = journey({ steps: new Map([["wizard_opened", "2026-11-16T06:12:00Z"]]) });
    const rows = funnelRows([opened, opened, journey({})]);
    expect(rows.filter((r) => r.biggestDrop).map((r) => r.key)).toEqual(["site_read"]);
    expect(funnelRows([]).some((r) => r.biggestDrop)).toBe(false);
  });
});
