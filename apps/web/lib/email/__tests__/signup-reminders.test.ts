import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb, type Row } from "@/lib/onboarding/__tests__/fake-runs-client";

// 2026-12-11: a signup who left for the code got one email and, if they did
// not act within the hour, nothing else, ever.

const sendOnce = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ sent: 1, skipped: 0, failed: 0 })));
vi.mock("../send-once", async (orig) => ({ ...(await orig<typeof import("../send-once")>()), sendOnce: (...a: unknown[]) => sendOnce(...a) }));
vi.mock("../auth-emails", async () => ({
  beforeTrialPromise: (await vi.importActual<typeof import("../auth-emails")>("../auth-emails")).beforeTrialPromise, signupLinkFor: async () => null }));

import {
  FIRST_AFTER_MS,
  FIRST_WITHIN_MS,
  LAST_AFTER_MS,
  LAST_WITHIN_MS,
  reminderDue,
  renderSignupReminder,
  SIGNUP_REMINDER_BATCH,
  SIGNUP_REMINDER_FIRST,
  SIGNUP_REMINDER_LAST,
  sweepSignupReminders,
} from "../signup-reminders";

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const none = { first: false, last: false };

describe("reminderDue", () => {
  it("leaves the first hour alone: the code in the first email is still good", () => {
    expect(reminderDue(NOW - 59 * MINUTE, NOW, none)).toBeNull();
    expect(reminderDue(NOW - FIRST_AFTER_MS, NOW, none)).toBe("first");
    expect(reminderDue(NOW - FIRST_WITHIN_MS, NOW, none)).toBe("first");
  });

  it("reminds once more a day later, and never after three", () => {
    expect(reminderDue(NOW - 13 * HOUR, NOW, none)).toBeNull();
    expect(reminderDue(NOW - LAST_AFTER_MS, NOW, { first: true, last: false })).toBe("last");
    // A cron that was down for the first window still sends the last.
    expect(reminderDue(NOW - LAST_AFTER_MS, NOW, none)).toBe("last");
    expect(reminderDue(NOW - LAST_WITHIN_MS - MINUTE, NOW, none)).toBeNull();
    // Every signup from before this shipped.
    expect(reminderDue(Date.parse("2026-11-01T10:00:00Z"), NOW, none)).toBeNull();
  });

  it("sends each once", () => {
    expect(reminderDue(NOW - 2 * HOUR, NOW, { first: true, last: false })).toBeNull();
    expect(reminderDue(NOW - LAST_AFTER_MS, NOW, { first: true, last: true })).toBeNull();
    expect(reminderDue(NOW - 2 * HOUR, NOW, { first: false, last: true })).toBeNull();
  });
});

describe("the reminder", () => {
  const url = "https://app.example/callback?token_hash=t&type=signup&next=%2Fonboarding";

  it("carries a link that works on any device, names the site, and says what happens next", () => {
    const e = renderSignupReminder(url, "owner@acme.com", { domain: "acme.com", kind: "first", beforeTrial: true });
    expect(e.subject).toBe("Your first article for acme.com is one click away");
    expect(e.html).toContain('href="https://app.example/callback?token_hash=t&amp;type=signup&amp;next=%2Fonboarding"');
    expect(e.html).toContain("You started setting up AltoRank for <strong>acme.com</strong>");
    expect(e.html).toContain("No card is asked for until you have seen your first article's title, outline and sources.");
    expect(e.html).toContain("The link expires in one hour.");
    expect(e.footerNote).toContain("We remind you once more tomorrow, and then stop.");
    // No code: the page that takes one has forgotten the address by now.
    expect(e.html).not.toMatch(/Your code|Type this code/);
    expect(e.html).not.toMatch(/\b(traffic|rank(s|ed|ing)?|guarantee[ds]?)\b/i);
  });

  it("says the last one is the last, and promises no card wait on an install with no gate", () => {
    const e = renderSignupReminder(url, "owner@acme.com", { domain: null, kind: "last", beforeTrial: false });
    expect(e.subject).toBe("Still want your first article for your site?");
    expect(e.footerNote).toContain("This is the last email about it.");
    expect(e.html).not.toContain("No card is asked");
  });

  it("escapes a site name it did not write", () => {
    expect(renderSignupReminder(url, "o@acme.com", { domain: '<b>x</b>"', kind: "first", beforeTrial: false }).html).toContain("&lt;b&gt;x&lt;/b&gt;&quot;");
  });
});

describe("sweepSignupReminders", () => {
  let db: FakeDb;
  const users = new Map<string, { email: string | null; confirmed: boolean }>();
  const link = vi.fn(async (_email: string): Promise<{ url: string; beforeTrial: boolean } | null> => ({ url: "https://app.example/callback?token_hash=t", beforeTrial: true }));
  const sweep = () => sweepSignupReminders(db.client, new Date(NOW), { link, user: async (id) => users.get(id) ?? null });
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const account = (id: string, ageMs: number): Row => ({ id, created_at: ago(ageMs) });
  const owner = (accountId: string, userId: string, role = "owner"): Row => ({ account_id: accountId, user_id: userId, role });
  const site = (accountId: string, domain: string, ageMs: number): Row => ({ id: `ws-${domain}`, account_id: accountId, domain, created_at: ago(ageMs) });

  beforeEach(() => {
    sendOnce.mockReset().mockResolvedValue({ sent: 1, skipped: 0, failed: 0 });
    link.mockClear();
    users.clear();
  });

  it("writes to the owner of an unconfirmed account an hour old, with a fresh link, about the site they typed last", async () => {
    users.set("u1", { email: "owner@acme.com", confirmed: false });
    db = fakeDb({
      accounts: [account("a1", 2 * HOUR)],
      account_members: [owner("a1", "u1")],
      workspaces: [site("a1", "acme.co", 2 * HOUR), site("a1", "acme.com", 2 * HOUR - MINUTE)],
      sent_emails: [],
    });
    const lines = await sweep();

    expect(link).toHaveBeenCalledWith("owner@acme.com");
    expect(sendOnce).toHaveBeenCalledTimes(1);
    const [, to, meta, render] = sendOnce.mock.calls[0] as [unknown, string[], Record<string, unknown>, (r: string) => { subject: string }];
    expect(to).toEqual(["owner@acme.com"]);
    // "auth" cannot be unsubscribed from, and is keyed by the person: once each, ever.
    expect(meta).toMatchObject({ type: SIGNUP_REMINDER_FIRST, subjectId: "u1", category: "auth", accountId: "a1", workspaceId: "ws-acme.com" });
    expect(render("owner@acme.com").subject).toContain("acme.com");
    expect(lines).toEqual(["acme.com: first reminder, emailed 1"]);
  });

  it("writes to nobody who confirmed, who signed up within the hour, or more than three days ago", async () => {
    users.set("confirmed", { email: "a@acme.com", confirmed: true });
    users.set("new", { email: "b@acme.com", confirmed: false });
    users.set("old", { email: "c@acme.com", confirmed: false });
    db = fakeDb({
      accounts: [account("a-confirmed", 2 * HOUR), account("a-new", 30 * MINUTE), account("a-old", 80 * HOUR)],
      account_members: [owner("a-confirmed", "confirmed"), owner("a-new", "new"), owner("a-old", "old")],
      workspaces: [],
      sent_emails: [],
    });
    expect(await sweep()).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
    // No link is made for someone who gets no email: making one retires the last.
    expect(link).not.toHaveBeenCalled();
  });

  it("leaves an invited teammate to whoever invited them", async () => {
    users.set("invitee", { email: "mate@acme.com", confirmed: false });
    db = fakeDb({ accounts: [account("a1", 2 * HOUR)], account_members: [owner("a1", "invitee", "member")], workspaces: [], sent_emails: [] });
    expect(await sweep()).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it("sends the last one a day later, and nothing once both have gone", async () => {
    users.set("u1", { email: "owner@acme.com", confirmed: false });
    const seed = { accounts: [account("a1", 25 * HOUR)], account_members: [owner("a1", "u1")], workspaces: [site("a1", "acme.com", 25 * HOUR)] };
    db = fakeDb({ ...seed, sent_emails: [{ subject_id: "u1", email_type: SIGNUP_REMINDER_FIRST }] });
    expect(await sweep()).toEqual(["acme.com: last reminder, emailed 1"]);
    expect((sendOnce.mock.calls[0] as unknown[])[2]).toMatchObject({ type: SIGNUP_REMINDER_LAST, subjectId: "u1" });

    sendOnce.mockClear();
    link.mockClear();
    db = fakeDb({ ...seed, sent_emails: [{ subject_id: "u1", email_type: SIGNUP_REMINDER_FIRST }, { subject_id: "u1", email_type: SIGNUP_REMINDER_LAST }] });
    expect(await sweep()).toEqual([]);
    expect(link).not.toHaveBeenCalled();
  });

  it("sends nothing when the address was confirmed between the read and the link", async () => {
    users.set("u1", { email: "owner@acme.com", confirmed: false });
    link.mockResolvedValueOnce(null);
    db = fakeDb({ accounts: [account("a1", 2 * HOUR)], account_members: [owner("a1", "u1")], workspaces: [], sent_emails: [] });
    expect(await sweep()).toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it(`writes at most ${SIGNUP_REMINDER_BATCH} in one run, and one person's failure does not stop the rest`, async () => {
    const n = SIGNUP_REMINDER_BATCH + 5;
    const ids = Array.from({ length: n }, (_, i) => `${i}`);
    for (const i of ids) users.set(`u${i}`, { email: `o${i}@acme.com`, confirmed: false });
    db = fakeDb({ accounts: ids.map((i) => account(`a${i}`, 2 * HOUR)), account_members: ids.map((i) => owner(`a${i}`, `u${i}`)), workspaces: [], sent_emails: [] });
    link.mockRejectedValueOnce(new Error("auth down"));
    await sweep();
    expect(sendOnce).toHaveBeenCalledTimes(SIGNUP_REMINDER_BATCH);
  });

  it("never throws: a read that fails writes to nobody", async () => {
    const broken = { from: () => { throw new Error("db down"); } } as never;
    await expect(sweepSignupReminders(broken, new Date(NOW), { link })).resolves.toEqual([]);
    expect(sendOnce).not.toHaveBeenCalled();
  });
});
