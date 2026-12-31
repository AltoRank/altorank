import type { ReadinessFinding } from "./agent-readiness";

/**
 * A check has three answers: it passed, it failed, or the site did not let us
 * decide (`inconclusive`). Everything that lists or counts findings sorts them
 * here, so a file we could not read is shown neither as a failure nor as
 * something already in place.
 *
 * The import is type-only: client components use this, and the checker itself
 * needs Node.
 */
export function sortFindings<F extends Pick<ReadinessFinding, "passed" | "inconclusive">>(
  findings: readonly F[],
): { failed: F[]; unread: F[]; passed: F[] } {
  const known = findings.filter((f) => !f.inconclusive);
  return {
    failed: known.filter((f) => !f.passed),
    unread: findings.filter((f) => f.inconclusive),
    passed: known.filter((f) => f.passed),
  };
}

/** The score as a sentence starts with it: "Score 78/100", or that there is none. */
export function scoreText(score: number | null): string {
  return score === null ? "No score (not enough could be read)" : `Score ${score}/100`;
}

/** What an agent has to say about the checks nobody could decide. Empty when there are none. */
export function unreadNote(unread: readonly unknown[]): string {
  if (!unread.length) return "";
  return ` ${unread.length} check(s) could not be read, because the site refused, returned an error or did not answer in time. Report those as unknown, not as failures.`;
}
