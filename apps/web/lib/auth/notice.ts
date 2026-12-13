// ---------------------------------------------------------------------------
// A sentence carried in an address, that only this app can have written
// ---------------------------------------------------------------------------
//
// A form that fails redirects to its own page with the reason in `?error=`,
// and the page shows it in its alert. The page showed whatever was there:
// anyone could send a link to the real signup page whose red box said the
// account was on hold and to email card details somewhere (2026-12-11).
// React escapes it, so no script ran; the words were still ours to the
// person reading them.
//
// So the sentence travels with a signature (`nk`), made with a secret only
// the server holds, and a page shows the sentence only when the two match.
// One that does not match is shown as a plain "that did not work": a link
// from before this shipped, or one somebody wrote, says nothing of its own.
//
// Server only: the key never reaches a browser.

import { createHmac, timingSafeEqual } from "node:crypto";

/** What an address whose sentence cannot be vouched for shows instead. */
export const UNSIGNED_NOTICE = "That did not work. Try again.";

function key(): string {
  // Any secret the server already holds; an install with none of these does
  // not run. The label keeps this use apart from the secret's own.
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.CRON_SECRET || "altorank";
  return `url-notice:${secret}`;
}

/** The signature for a sentence. */
export function signNotice(message: string): string {
  return createHmac("sha256", key()).update(message).digest("base64url").slice(0, 22);
}

/** `{ error, nk }`, for a helper that builds a query from an object. */
export function notice(message: string): { error: string; nk: string } {
  return { error: message, nk: signNotice(message) };
}

/** `error=...&nk=...`, for an address built as a string. */
export function noticeQuery(message: string): string {
  return `error=${encodeURIComponent(message)}&nk=${signNotice(message)}`;
}

type Raw = string | string[] | undefined | null;
const one = (v: Raw): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");

/**
 * The sentence a page may show for its `?error=`: the one in the address
 * when its signature matches, a fixed one when it does not, null when the
 * address carries none.
 */
export function readNotice(params: { error?: Raw; nk?: Raw } | null | undefined): string | null {
  const message = one(params?.error);
  if (!message) return null;
  const given = Buffer.from(one(params?.nk));
  const expected = Buffer.from(signNotice(message));
  return given.length === expected.length && timingSafeEqual(given, expected) ? message : UNSIGNED_NOTICE;
}
