// ---------------------------------------------------------------------------
// The errors a public tool can answer with
// ---------------------------------------------------------------------------
//
// Every failure reaches the caller as `{ ok: false, error, code }`. `error` is
// a sentence a visitor can read on the page; `code` is what a script
// branches on. A tool throws a ToolError with the right code; anything else
// it throws is a bug and is answered as `unknown` (500) with a generic
// sentence, so an internal message never leaks to an anonymous caller.

export type ToolErrorCode =
  | keyof typeof MESSAGES
  | "invalid_input" // 400: the input is wrong, or names something we will not fetch
  | "not_found" // 404: no tool by that slug
  | "rate_limited" // 429: this connection has used its allowance for this tool
  | "daily_cap" // 429: the paid tools have spent today's budget
  | "upstream" // 502: the site, or a provider we call, failed or timed out
  | "unknown"; // 500: our bug

export const STATUS_BY_CODE: Record<ToolErrorCode, number> = {
  auth_required: 401, email_unverified: 403, forbidden: 403, unavailable: 503,
  account_cap: 429, network_cap: 429, plan_cap: 429, month_cap: 429, month_plan_cap: 429,
  invalid_input: 400,
  not_found: 404,
  rate_limited: 429,
  daily_cap: 429,
  upstream: 502,
  unknown: 500,
};

export class ToolError extends Error {
  constructor(
    public readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

const MESSAGES = {
  auth_required: "Create a free account or sign in to run this tool.",
  email_unverified: "Verify your email address to run this tool.",
  forbidden: "Open this tool on AltoRank to continue.",
  account_cap: "You’ve used your three free runs for today. Try again after midnight UTC.",
  plan_cap: "You’ve already requested a growth plan today. Try again after midnight UTC.",
  month_cap: "You’ve used your 10 free runs for this month. They come back on the 1st, and a trial lifts the monthly limit.",
  month_plan_cap: "You’ve already requested this month’s free growth plan. The next one opens on the 1st, and a trial lifts the monthly limit.",
  network_cap: "This network has reached its daily limit. Try again after midnight UTC.",
  daily_cap: "Today’s free tool budget has been used. Try again after midnight UTC.",
  unavailable: "We couldn’t check your allowance. Please try again in a minute.",
} as const;

/** When a limit frees up: midnight UTC, or the 1st for a monthly one. */
function resetsAt(code: keyof typeof MESSAGES): number {
  const now = new Date();
  return code === "month_cap" || code === "month_plan_cap"
    ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
    : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
}

export function denied(code: keyof typeof MESSAGES) {
  const status = STATUS_BY_CODE[code];
  const headers: Record<string, string> = { "Cache-Control": "private, no-store" };
  if (status === 429) headers["Retry-After"] = String(Math.ceil((resetsAt(code) - Date.now()) / 1000));
  return { status, body: { ok: false as const, code, error: MESSAGES[code] }, headers };
}
