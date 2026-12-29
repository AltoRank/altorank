import type { ScoringCheck } from "@/lib/seo/scoring";

/**
 * Check ids are code identifiers. A reviewer should not have to read
 * `quotableStatistics` and translate. Shared by the score rings and the
 * list under them, so one check has one name on the screen.
 */
export const CHECK_LABEL: Record<string, string> = {
  keywordInTitle: "Keyword in title",
  titleLength: "Title length",
  keywordDensity: "Keyword density",
  headingStructure: "Heading structure",
  metaDescriptionLength: "Meta description",
  wordCount: "Word count",
  readability: "Readability",
  internalLinks: "Internal links",
  answerFirst: "Answers in the first paragraph",
  definitionBlock: "Standalone definition",
  quotableStatistics: "Quotable figures",
  sourcedClaims: "Figures carry a source",
  questionHeadings: "Question-shaped headings",
  scannableStructure: "Scannable paragraphs",
  comparisonTable: "Comparison table",
  outboundAuthority: "Outbound citations",
  summaryBox: "Key takeaways box",
};

const labels = (checks: ScoringCheck[]) => checks.map((c) => CHECK_LABEL[c.name] ?? c.name).join(", ");
const count = (n: number) => `${n} check${n === 1 ? "" : "s"}`;

/**
 * What a score ring says about its number.
 *
 * A check that could not run (`unverified`) carries no weight, so it is not
 * in the score, and it did not pass either: a draft in a language with three
 * of the eight checks left out read "100/100. Every check passed." So the line
 * counts the checks that ran, and names the ones that did not. `basis` says
 * what the number is weighted from, and is only true when they all ran.
 */
export function scoreSummary(value: number | null, checks: ScoringCheck[] | null | undefined, basis: string): string {
  const all = checks ?? [];
  const skipped = all.filter((c) => c.unverified);
  const ran = all.filter((c) => !c.unverified);
  const failed = ran.filter((c) => !c.passed);
  const notRun = skipped.length ? ` Not run: ${labels(skipped)}.` : "";

  if (value === null) {
    return skipped.length
      ? `No score: ${skipped.length} of ${count(all.length)} could not run on this draft. That is different from scoring zero.${notRun}`
      : "Not scored yet. That is different from scoring zero.";
  }
  if (!all.length) return `${value}/100. ${basis}`;
  if (skipped.length) {
    const outcome = failed.length ? `. Losing points on: ${labels(failed)}.` : ran.length === 1 ? " and passed." : `, and all ${ran.length} passed.`;
    return `${value}/100. ${ran.length} of ${count(all.length)} ran${outcome}${notRun}`;
  }
  return failed.length
    ? `${value}/100. ${ran.length - failed.length} of ${count(ran.length)} passed. ${basis} Losing points on: ${labels(failed)}.`
    : `${value}/100. ${ran.length === 1 ? "The 1 check passed." : `All ${count(ran.length)} passed.`} ${basis}`;
}
