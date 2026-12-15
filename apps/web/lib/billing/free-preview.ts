/** Server opt-in. The existing trial gate still owns eligibility and billing. */
export function freePreviewEnabled(): boolean {
  return process.env.FREE_PREVIEW_ENABLED === "1";
}
