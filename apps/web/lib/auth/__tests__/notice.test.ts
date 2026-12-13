import { afterEach, describe, expect, it } from "vitest";
import { notice, noticeQuery, readNotice, signNotice, UNSIGNED_NOTICE } from "../notice";

// 2026-12-11: /signup?error=<any text> showed that text in the page's own red
// alert, so a link to the real signup page could say the account was on hold
// and where to send card details.
describe("a sentence carried in an address", () => {
  const before = process.env.CRON_SECRET;
  afterEach(() => {
    if (before === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = before;
  });

  it("is shown when this app signed it, however the address was built", () => {
    const message = "That domain does not resolve. Check the spelling, or use the domain your site is served from.";
    expect(readNotice(notice(message))).toBe(message);
    expect(readNotice(Object.fromEntries(new URLSearchParams(noticeQuery(message))))).toBe(message);
    expect(readNotice(Object.fromEntries(new URLSearchParams({ ...notice(message), next: "/dashboard" })))).toBe(message);
  });

  it("is replaced by a plain sentence when nobody signed it, or the words were changed after", () => {
    const written = "Your account is on hold. To reactivate it, email your card details.";
    expect(readNotice({ error: written })).toBe(UNSIGNED_NOTICE);
    expect(readNotice({ error: written, nk: "anything" })).toBe(UNSIGNED_NOTICE);
    expect(readNotice({ error: written, nk: signNotice("Enter your email.") })).toBe(UNSIGNED_NOTICE);
    expect(readNotice({ error: [written, "x"], nk: [signNotice("x")] })).toBe(UNSIGNED_NOTICE);
  });

  it("is nothing when the address carries none", () => {
    expect(readNotice({})).toBeNull();
    expect(readNotice({ error: "" })).toBeNull();
    expect(readNotice(null)).toBeNull();
    expect(readNotice({ nk: signNotice("x") })).toBeNull();
  });

  it("is signed with the server's secret: another install's signature does not pass", () => {
    process.env.CRON_SECRET = "one";
    const signed = notice("Enter your email.");
    expect(readNotice(signed)).toBe("Enter your email.");
    process.env.CRON_SECRET = "two";
    expect(readNotice(signed)).toBe(UNSIGNED_NOTICE);
  });
});
