import { describe, expect, it } from "vitest";
import { scoreArticle, type ScoringCheck } from "@/lib/seo/scoring";
import { scoreCitationReadiness } from "@/lib/seo/aeo-scoring";
import { scoreSummary } from "../score-summary";

const BASIS = "Weighted from keyword placement and length.";
const passed = (name: string): ScoringCheck => ({ name, passed: true, score: 1 });
const failed = (name: string): ScoringCheck => ({ name, passed: false, score: 0.4 });
const skipped = (name: string): ScoringCheck => ({ name, passed: false, score: 0, unverified: true });

describe("what a score ring says about its number", () => {
  it("counts the checks that ran and names the ones that did not", () => {
    // A draft in a language we have no word lists for: five checks passed,
    // three were never run, and the ring said "100/100. Every check passed."
    const checks = [
      passed("keywordInTitle"), passed("titleLength"), skipped("keywordDensity"), passed("headingStructure"),
      passed("metaDescriptionLength"), skipped("wordCount"), skipped("readability"), passed("internalLinks"),
    ];
    const line = scoreSummary(100, checks, BASIS);
    expect(line).toBe("100/100. 5 of 8 checks ran, and all 5 passed. Not run: Keyword density, Word count, Readability.");
    // What it is "weighted from" is only true when every check ran.
    expect(line).not.toContain("Weighted from");
    expect(line).not.toMatch(/every check/i);
  });

  it("agrees with the scorer on a draft in a language three checks do not read", () => {
    const html = "<h2>Como escolher um chá</h2><p>O chá escolhe-se pelo sabor.</p>";
    const { score, checks } = scoreArticle(html, "chá", { language: "pt", title: "Como escolher um chá para todos os dias" });
    const ran = checks.filter((c) => !c.unverified).length;
    expect(ran).toBeLessThan(checks.length);
    expect(scoreSummary(score, checks, BASIS)).toContain(`${ran} of ${checks.length} checks ran`);
  });

  it("says all passed only when all ran, and then says what the number is made of", () => {
    expect(scoreSummary(100, [passed("keywordInTitle"), passed("titleLength")], BASIS)).toBe(`100/100. All 2 checks passed. ${BASIS}`);
    expect(scoreSummary(70, [passed("keywordInTitle"), failed("titleLength")], BASIS)).toBe(
      `70/100. 1 of 2 checks passed. ${BASIS} Losing points on: Title length.`,
    );
  });

  it("names what costs points and what did not run, apart", () => {
    expect(scoreSummary(60, [passed("keywordInTitle"), failed("titleLength"), skipped("readability")], BASIS)).toBe(
      "60/100. 2 of 3 checks ran. Losing points on: Title length. Not run: Readability.",
    );
  });

  it("tells a score that could not be given from one nobody asked for", () => {
    expect(scoreSummary(null, null, BASIS)).toBe("Not scored yet. That is different from scoring zero.");
    const { score, checks } = scoreCitationReadiness("<p>x</p>", "chá", { language: "pt" });
    expect(score).toBeNull();
    const line = scoreSummary(score, checks, BASIS);
    expect(line).toMatch(new RegExp(`^No score: \\d+ of ${checks.length} checks could not run on this draft\\.`));
    expect(line).not.toContain("Not scored yet");
  });

  it("claims nothing about checks an old article never stored", () => {
    expect(scoreSummary(81, null, BASIS)).toBe(`81/100. ${BASIS}`);
  });
});
