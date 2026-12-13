// ---------------------------------------------------------------------------
// An address a code can be sent to
// ---------------------------------------------------------------------------
//
// The browser's `type="email"` accepts `me@gmail`: a host with no dot is a
// valid address on a local network and nowhere a signup lives. One was typed
// on a phone (2026-12-11), the code was "sent", and the next page waited for
// a code that could not arrive. Checked on the server, where the form's own
// check cannot be skipped, and by the field's `pattern` so it is said before
// the page is left. Client-safe.

/** Something, an @, and a host with a dot in it that ends in two or more characters. */
const DELIVERABLE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/;

/** The same rule for an input's `pattern` (the browser anchors it itself). */
export const EMAIL_INPUT_PATTERN = "[^\\s@]+@[^\\s@.]+(\\.[^\\s@.]+)*\\.[^\\s@.]{2,}";

export const EMAIL_SHAPE_MESSAGE = "Check your email address: it needs the full ending after the @, like you@gmail.com.";

export function emailLooksDeliverable(raw: string | null | undefined): boolean {
  return DELIVERABLE.test((raw ?? "").trim());
}
