import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb, type Row } from "@/lib/onboarding/__tests__/fake-runs-client";

// 2026-12-24: somebody who confirmed and whose setup never ran, and somebody
// whose first article was written and never opened, heard nothing more.

const { sendOnce, trialGate, facts, owners } = vi.hoisted(() => ({
  sendOnce: vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })),
  trialGate: vi.fn(async (..._a: unknown[]) => "gated"),
  facts: vi.fn(),
  owners: vi.fn(async (..._a: unknown[]) => ["owner@acme.com"]),
}));
vi.mock("../send-once", async (orig) => ({ ...(await orig<typeof import("../send-once")>()), sendOnce: (...a: unknown[]) => sendOnce(...a) }));
vi.mock("@/lib/billing/body-lock", () => ({ accountTrialGate: (...a: unknown[]) => trialGate(...a) }));
vi.mock("../gate-followups", () => ({ gateFollowupFacts: (...a: unknown[]) => facts(...a) }));
vi.mock("../account-recipients", () => ({ accountOwnerRecipients: (...a: unknown[]) => owners(...a) }));

import {
  DRAFT_UNOPENED,
  REMIND_AFTER_MS,
  REMIND_WITHIN_MS,
  remindDue,
  renderDraftUnopened,
  renderSetupNotStarted,
  sawArticle,
  SETUP_NOT_STARTED,
  SETUP_REMINDER_BATCH,
  sweepNeverStarted,
  sweepUnopenedDrafts,
} from "../setup-reminders";

const NOW = Date.parse("2026-12-24T19:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

type Rendered = { subject: string; html: string };
const sends = () => sendOnce.mock.calls.map((c) => ({ to: c[1] as string[], meta: c[2] as Record<string, unknown>, mail: (c[3] as (r: string) => Rendered)("owner@acme.com") }));

beforeAll(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.altorank.co";
});
afterAll(() => {
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.FREE_PREVIEW_ENABLED;
});
beforeEach(() => {
  process.env.FREE_PREVIEW_ENABLED = "1";
  sendOnce.mockReset().mockResolvedValue({ sent: 1, skipped: 0, failed: 0 });
  trialGate.mockReset().mockResolvedValue("gated");
  owners.mockReset().mockResolvedValue(["owner@acme.com"]);
  facts.mockReset().mockResolvedValue({ workspaceId: "ws1", domain: "acme.com", articleId: "art1", title: "How to choose", live: false, topics: [] });
});

describe("remindDue", () => {
  it("leaves the first day alone and stops after the fourth", () => {
    expect(remindDue(NOW - REMIND_AFTER_MS + 1, NOW)).toBe(false);
    expect(remindDue(NOW - REMIND_AFTER_MS, NOW)).toBe(true);
    expect(remindDue(NOW - REMIND_WITHIN_MS, NOW)).toBe(true);
    expect(remindDue(NOW - REMIND_WITHIN_MS - 1, NOW)).toBe(false);
    expect(remindDue(NaN, NOW)).toBe(false);
  });
});

describe("the emails", () => {
  it("setup not started: names the site, opens setup, and says the draft needs no card", () => {
    const e = renderSetupNotStarted("acme.com");
    expect(e.subject).toBe("Your first article for acme.com has not been started");
    expect(e.html).toContain('href="https://app.altorank.co/onboarding"');
    expect(e.html).toContain("You can edit and export it without a card.");
    expect(e.footerNote).toContain("the only reminder");
  });

  it("setup not started, no site: asks for the website", () => {
    const e = renderSetupNotStarted(null);
    expect(e.subject).toBe("Add your website to get your first article");
    expect(e.html).toContain("Add my website");
    expect(e.html).not.toContain("null");
  });

  it("does not promise a card-free export where there is no free dashboard", () => {
    delete process.env.FREE_PREVIEW_ENABLED;
    expect(renderSetupNotStarted("acme.com").html).not.toContain("without a card");
    const draft = renderDraftUnopened({ domain: "acme.com", title: "How to choose", articleId: "art1" });
    expect(draft.html).not.toContain("without a card");
    expect(draft.preheader).not.toContain("without a card");
    expect(draft.html).toContain('href="https://app.altorank.co/onboarding"');
  });

  it("draft unopened: opens the article itself, and escapes a title it did not write", () => {
    const e = renderDraftUnopened({ domain: "acme.com", title: "<b>Tiles</b>", articleId: "art1" });
    expect(e.subject).toBe("Your first article for acme.com is waiting");
    expect(e.html).toContain('href="https://app.altorank.co/content/art1"');
    expect(e.html).toContain("&lt;b&gt;Tiles&lt;/b&gt;");
    expect(e.html).toContain("Nothing publishes until you approve it.");
  });
});

describe("sweepNeverStarted", () => {
  let users: Record<string, { email: string | null; confirmedAt: string | null }>;
  let tables: Record<string, Row[]>;
  const sweep = (db: FakeDb = fakeDb(tables)) => sweepNeverStarted(db.client, new Date(NOW), { user: async (id) => users[id] ?? null });

  beforeEach(() => {
    users = { u1: { email: "owner@acme.com", confirmedAt: ago(30) } };
    tables = {
      accounts: [{ id: "a1", created_at: ago(30) }],
      account_members: [{ account_id: "a1", user_id: "u1", role: "owner" }],
      workspaces: [{ id: "ws1", account_id: "a1", domain: "acme.com", status: "setup", created_at: ago(30), onboarded_at: null, onboarding_skipped_at: null }],
      sent_emails: [],
      articles: [],
      onboarding_runs: [],
    };
  });

  it("reminds the owner once, about their site", async () => {
    expect(await sweep()).toEqual(["acme.com: setup not started, emailed 1"]);
    const [s] = sends();
    expect(s.to).toEqual(["owner@acme.com"]);
    expect(s.meta).toEqual({ type: SETUP_NOT_STARTED, subjectId: "u1", category: "product", accountId: "a1", workspaceId: "ws1" });
    expect(s.mail.subject).toContain("acme.com");
  });

  it("reminds an account with no site to add one", async () => {
    tables.workspaces = [];
    await sweep();
    expect(sends()[0].meta).toMatchObject({ workspaceId: null });
    expect(sends()[0].mail.subject).toBe("Add your website to get your first article");
  });

  it("counts from the confirmation, not the signup", async () => {
    tables.accounts = [{ id: "a1", created_at: ago(80) }];
    users.u1.confirmedAt = ago(5);
    await sweep();
    expect(sendOnce).not.toHaveBeenCalled();
    users.u1.confirmedAt = ago(25);
    tables.accounts = [{ id: "a1", created_at: ago(97) }];
    await sweep();
    expect(sendOnce).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ["never confirmed", () => { users.u1.confirmedAt = null; }],
    ["signed up long before this shipped", () => { tables.accounts[0].created_at = ago(24 * 30); }],
    ["had a first look, whatever came of it", () => { tables.onboarding_runs = [{ id: "r1", account_id: "a1", status: "error" }]; }],
    ["had one on another account of theirs", () => {
      tables.account_members.push({ account_id: "a2", user_id: "u1", role: "editor" });
      tables.onboarding_runs = [{ id: "r1", account_id: "a2", status: "done" }];
    }],
    ["has a draft the schedule wrote", () => { tables.articles = [{ id: "art1", workspace_id: "ws1", status: "review" }]; }],
    ["was reminded already", () => { tables.sent_emails = [{ email_type: SETUP_NOT_STARTED, account_id: "a1" }]; }],
    ["was told setup stopped halfway", () => { tables.sent_emails = [{ email_type: "setup_unfinished", account_id: "a1" }]; }],
    ["is past the trial wall", () => { trialGate.mockResolvedValue("open"); }],
    ["paused the site", () => { tables.workspaces[0].status = "paused"; }],
    ["is a teammate, not the owner", () => { tables.account_members[0].role = "editor"; }],
  ])("does not write to somebody who %s", async (_name, change) => {
    change();
    expect(await sweep()).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it("goes on past somebody who cannot be read, and stops at the batch", async () => {
    const n = SETUP_REMINDER_BATCH + 3;
    tables.accounts = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, created_at: ago(30) }));
    tables.account_members = Array.from({ length: n }, (_, i) => ({ account_id: `a${i}`, user_id: `u${i}`, role: "owner" }));
    tables.workspaces = [];
    users = Object.fromEntries(Array.from({ length: n }, (_, i) => [`u${i}`, { email: `o${i}@acme.com`, confirmedAt: ago(30) }]));
    delete users.u0;
    await sweep();
    expect(sendOnce).toHaveBeenCalledTimes(SETUP_REMINDER_BATCH);
  });
});

describe("sawArticle", () => {
  it("is a step that needs the article, not one that can come before it", () => {
    expect(sawArticle({ step: "article_opened" })).toBe(true);
    expect(sawArticle({ step: "setup_ending_shown", ending: "article" })).toBe(true);
    expect(sawArticle({ step: "setup_ending_shown", ending: "provider-down" })).toBe(false);
    expect(sawArticle({ step: "preview_opened" })).toBe(false);
    expect(sawArticle(null)).toBe(false);
  });
});

describe("sweepUnopenedDrafts", () => {
  let tables: Record<string, Row[]>;
  const sweep = () => sweepUnopenedDrafts(fakeDb(tables).client, new Date(NOW));
  const step = (context: Row): Row => ({ source: "onboarding.step", workspace_id: "ws1", context });

  beforeEach(() => {
    tables = {
      sent_emails: [{ email_type: "article_drafted", workspace_id: "ws1", account_id: "a1", subject_id: "art1", sent_at: ago(30) }],
      workspaces: [{ id: "ws1", account_id: "a1", domain: "acme.com", status: "on" }],
      gate_visits: [],
      // Setup failed while they watched, and the article came overnight.
      system_events: [step({ step: "setup_ending_shown", ending: "provider-down" }), step({ step: "preview_opened" })],
    };
  });

  it("reminds the owner, with a link to the article", async () => {
    expect(await sweep()).toEqual(["acme.com: draft not opened, emailed 1"]);
    const [s] = sends();
    expect(s.meta).toEqual({ type: DRAFT_UNOPENED, subjectId: "ws1", category: "drafts", accountId: "a1", workspaceId: "ws1" });
    expect(s.mail.html).toContain("/content/art1");
  });

  it.each<[string, () => void]>([
    ["was told less than a day ago", () => { tables.sent_emails[0].sent_at = ago(20); }],
    ["was told more than four days ago", () => { tables.sent_emails[0].sent_at = ago(97); }],
    ["opened the dashboard since", () => { tables.gate_visits = [{ workspace_id: "ws1" }]; }],
    ["opened the article", () => { tables.system_events.push(step({ step: "article_opened" })); }],
    ["saw it at the end of setup", () => { tables.system_events.push(step({ step: "setup_ending_shown", ending: "article" })); }],
    ["was reminded already", () => { tables.sent_emails.push({ email_type: DRAFT_UNOPENED, workspace_id: "ws1", sent_at: ago(1) }); }],
    ["started the trial", () => { trialGate.mockResolvedValue("open"); }],
    ["paused the site", () => { tables.workspaces[0].status = "paused"; }],
    ["has no readable article", () => { facts.mockResolvedValue(null); }],
    ["was told about a different article", () => { tables.sent_emails[0].subject_id = "art9"; }],
    ["has it on their own site", () => { facts.mockResolvedValue({ domain: "acme.com", articleId: "art1", title: "t", live: true, topics: [] }); }],
  ])("does not write to somebody who %s", async (_name, change) => {
    change();
    expect(await sweep()).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it("writes to nobody when it cannot tell whether the article was opened", async () => {
    const db = fakeDb(tables);
    const failing = { from: (t: string) => (t === "system_events" ? { select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { message: "down" } }) }) }) } : db.client.from(t)) };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sweepUnopenedDrafts(failing as never, new Date(NOW))).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
