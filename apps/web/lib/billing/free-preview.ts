/** Server opt-in. The existing trial gate still owns eligibility and billing. */
export function freePreviewEnabled(env?: Record<string, string | undefined>): boolean {
  return (env ? env.FREE_PREVIEW_ENABLED : process.env.FREE_PREVIEW_ENABLED) === "1";
}
