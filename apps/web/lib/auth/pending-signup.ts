/**
 * The address a signup's code was sent to, carried from /signup to
 * /signup/verify in an httpOnly cookie scoped to /signup rather than in the
 * URL, so it never lands in history, logs or a Referer. Thirty minutes: long
 * enough to find the email, short enough not to linger on a shared machine.
 */
export const PENDING_SIGNUP_COOKIE = "signup_pending";
export const PENDING_SIGNUP_MAX_AGE = 30 * 60;

/**
 * The user that signup made, held beside the address for the same thirty
 * minutes: the code page asks whether that user has been confirmed since,
 * which is what happened when the email's link was opened on another device
 * (./confirmed-elsewhere.ts).
 */
export const PENDING_SIGNUP_USER_COOKIE = "signup_pending_user";

/**
 * The address on a signup whose code could not be sent, so the form comes back
 * with it filled in. A cookie, like the others here, and never the URL.
 */
export const RETRY_SIGNUP_COOKIE = "signup_retry";
export const RETRY_SIGNUP_MAX_AGE = 10 * 60;

/**
 * The address a signup was refused for because it already has an account,
 * held the same way while /signup offers it a sign-in code
 * (lib/auth/address-taken.ts). Fifteen minutes, like the sign-in code's.
 */
export const TAKEN_SIGNUP_COOKIE = "signup_taken";
export const TAKEN_SIGNUP_MAX_AGE = 15 * 60;

/** A code as Supabase issues it: digits only, six by default (configurable up to ten). */
export function normalizeCode(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 10 ? digits : null;
}
