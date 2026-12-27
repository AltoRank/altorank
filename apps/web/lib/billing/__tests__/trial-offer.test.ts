import { describe, expect, it } from "vitest";
import { PLAN_ARTICLE_LIMITS, PLAN_LABELS, PLAN_PRICES, PLAN_YEARLY_PRICES, REQUIRED_STRIPE_EVENTS, TRIAL_DAYS } from "@/lib/stripe";
import { isOptional } from "@/lib/email/categories";
import { FREE_TIER_PACE, monthlyFromPace, paceOnActivation, PLAN_DEFAULT_PACE, TRIAL_WEEK_FLOOR } from "@/lib/content/pace";
import { thinWeek } from "@/lib/plan/resume-week";
import { planPrice, trialGuaranteeLine, readyTopicsLine, nextArticlesLine, otherIntervalLine, otherPlanLine, paceInTrial, planDetails, priceAnswerLines, priceLabel, priceLine, reassuranceLine, stickyOfferLine, TRIAL_PLAN, trialOfferFacts, trialWeekLine, yearlySaving } from "../trial-offer";

// The gate's price box, sentence by sentence, against the code that makes
// each one true (UX audit 2026-10-12, #6 and #9).

const NOW = new Date("2026-10-12T09:30:00.000Z");
const facts = trialOfferFacts(NOW, false);

describe("planPrice", () => {
  it("quotes yearly per month, the way the pricing page does", () => {
    expect(planPrice("year", "starter")).toBe("€58 a month, billed €690 a year");
    expect(planPrice("year", "growth")).toBe("€166 a month, billed €1,990 a year");
  });
});

describe("the trial offer", () => {
  it("names the plan and dates the first charge TRIAL_DAYS out", () => {
    expect(TRIAL_PLAN).toBe(PLAN_LABELS.starter);
    expect(new Date(facts.endsAt).getTime() - NOW.getTime()).toBe(TRIAL_DAYS * 86_400_000);
    expect(priceLine("month", facts)).toBe(`Card required. €0 today. Then ${PLAN_PRICES.starter}/month from October 19 unless you cancel.`);
    expect(priceLine("year", facts)).toBe(`Card required. €0 today. Then ${PLAN_YEARLY_PRICES.starter}/year from October 19 unless you cancel.`);
  });

  it("never calls the first charge a renewal, and says VAT only when checkout adds it", () => {
    for (const line of [priceLine("month", facts), reassuranceLine(), otherIntervalLine("month"), stickyOfferLine("month")]) {
      expect(line).not.toMatch(/renewal|renew/i);
    }
    expect(priceLine("month", facts)).not.toMatch(/VAT|tax/i);
    expect(priceLine("month", trialOfferFacts(NOW, true))).toBe(`Card required. €0 today. Then ${PLAN_PRICES.starter}/month (plus VAT where it applies) from October 19 unless you cancel.`);
  });

  it("states yearly's real saving, computed from the two prices", () => {
    const monthly = Number(PLAN_PRICES.starter.replace(/\D/g, ""));
    const yearly = Number(PLAN_YEARLY_PRICES.starter.replace(/\D/g, ""));
    expect(yearlySaving()).toBe(monthly * 12 - yearly);
    // "Two months free" is only true while the saving is two months.
    expect(yearlySaving()).toBe(monthly * 2);
    expect(otherIntervalLine("month")).toBe(`Or pay yearly: ${PLAN_YEARLY_PRICES.starter}/year, two months free (save €${monthly * 2})`);
    expect(otherIntervalLine("year")).toContain(priceLabel("month"));
  });

  it("the sticky bar quotes the same price as the box, for whichever interval is chosen", () => {
    expect(stickyOfferLine("month")).toContain(priceLabel("month"));
    expect(stickyOfferLine("year")).toContain(priceLabel("year"));
  });

  it("the reminder is the trial_will_end email, which nobody can unsubscribe from", () => {
    expect(REQUIRED_STRIPE_EVENTS).toContain("customer.subscription.trial_will_end");
    expect(isOptional("billing")).toBe(false);
    expect(reassuranceLine()).toContain("3 days before the trial ends");
    expect(reassuranceLine()).toContain("Settings › Billing");
  });

  it("says what the trial is for under the topics it names, and keeps the plan's terms for Plan details", () => {
    expect(nextArticlesLine(true)).toBe("Start your trial to have these written. Review each article, then copy it to your website. CMS setup is available on request.");
    expect(nextArticlesLine(false)).not.toMatch(/these/);
    expect(planDetails()).toEqual([
      `Up to ${PLAN_ARTICLE_LIMITS.starter} articles a month, written at the pace you set`,
      "Nothing publishes until you approve it",
      "Writing and topic research included",
    ]);
    expect(planDetails().join(" ")).not.toMatch(/No extra costs|API key/);
  });

  it("quotes Agency's own price, limit and saving when the owner switches plan (#280)", () => {
    expect(priceLine("month", facts, "growth")).toBe(`Card required. €0 today. Then ${PLAN_PRICES.growth}/month from October 19 unless you cancel.`);
    expect(priceLine("year", facts, "growth")).toBe(`Card required. €0 today. Then ${PLAN_YEARLY_PRICES.growth}/year from October 19 unless you cancel.`);
    expect(planDetails("growth")).toContain(`Up to ${PLAN_ARTICLE_LIMITS.growth} articles a month, written at the pace you set`);
    const monthly = Number(PLAN_PRICES.growth.replace(/\D/g, ""));
    expect(yearlySaving("growth")).toBe(monthly * 2);
    expect(stickyOfferLine("year", "growth")).toContain(priceLabel("year", "growth"));
    expect(otherPlanLine("starter", "month")).toContain(`${PLAN_LABELS.growth} instead: ${PLAN_PRICES.growth}/month`);
    expect(otherPlanLine("growth", "year")).toContain(`${PLAN_LABELS.starter}: ${PLAN_YEARLY_PRICES.starter}/year`);
  });

  // 2026-12-11: the offer named two topics and never said how many articles
  // the week being bought holds.
  it("says how many articles the trial week holds: the number the trial start is held to", () => {
    const pace = paceInTrial(FREE_TIER_PACE);
    // The pace activation sets (lib/billing/activate-checkout.ts), not a number typed here.
    expect(pace).toBe(paceOnActivation(FREE_TIER_PACE, "starter"));
    expect(pace).toBe(PLAN_DEFAULT_PACE.starter);
    expect(trialWeekLine(FREE_TIER_PACE)).toBe(`In your trial week: up to ${TRIAL_WEEK_FLOOR} articles, one a day. After that, up to ${pace} a week, or the pace you set.`);
    // The same week the operator alert measures a thin trial against.
    expect(thinWeek(TRIAL_WEEK_FLOOR - 1, pace)).toEqual({ holds: TRIAL_WEEK_FLOOR - 1, wants: TRIAL_WEEK_FLOOR });
    expect(thinWeek(TRIAL_WEEK_FLOOR, pace)).toBeNull();
  });

  it("keeps a pace the owner set, and says nothing for a site they paused", () => {
    expect(paceInTrial(3)).toBe(3);
    expect(trialWeekLine(3)).toBe("In your trial week: up to 3 articles. After that, up to 3 a week, or the pace you set.");
    expect(trialWeekLine(1)).toBe("In your trial week: up to 1 article. After that, up to 1 a week, or the pace you set.");
    expect(trialWeekLine(0)).toBeNull();
    expect(trialWeekLine(FREE_TIER_PACE, "growth")).toContain(`up to ${PLAN_DEFAULT_PACE.growth} a week`);
    expect(trialOfferFacts(NOW, false, 7).weeklyPace).toBe(7);
    expect(trialOfferFacts(NOW, false)).not.toHaveProperty("weeklyPace");
  });

  it("answers 'It costs too much' with the plan's own numbers: articles at this pace, the price of one, and yearly", () => {
    const [buys, yearly, today] = priceAnswerLines(FREE_TIER_PACE);
    const monthly = monthlyFromPace(PLAN_DEFAULT_PACE.starter);
    const each = (Number(PLAN_PRICES.starter.replace(/[^\d.]/g, "")) / monthly).toFixed(2);
    expect(buys).toBe(`${PLAN_PRICES.starter} a month is about ${monthly} articles at ${PLAN_DEFAULT_PACE.starter} a week, about €${each} an article: each one researched and written for your site, ready for your review.`);
    expect(yearly).toBe(`Paying yearly is ${PLAN_YEARLY_PRICES.starter}: two months free (save €${yearlySaving()}).`);
    expect(today).toBe("Either way it is €0 today. Cancel in Settings › Billing before the trial ends and nothing is charged.");
    // Never more than the plan includes, and no per-article price for a paused site.
    expect(priceAnswerLines(25)[0]).toContain(`about ${PLAN_ARTICLE_LIMITS.starter} articles`);
    expect(priceAnswerLines(0)[0]).toBe(`${PLAN_PRICES.starter} a month covers up to ${PLAN_ARTICLE_LIMITS.starter} articles, each one researched and written for your site, ready for your review.`);
    // Nothing is discounted or made free here.
    expect(priceAnswerLines(FREE_TIER_PACE).join(" ")).not.toMatch(/discount|% off|no card|free (plan|forever)/i);
  });
});

describe("the guarantee", () => {
  it("says the number the check before the first charge uses", () => {
    expect(trialGuaranteeLine(7)).toBe("If we write fewer than 5 new articles in your trial, we add 7 more free days before any charge.");
    expect(trialGuaranteeLine(3)).toContain("fewer than 3 new articles");
    expect(trialGuaranteeLine(1)).toContain("fewer than 1 new article in");
    // No pace to read: the exception is said.
    expect(trialGuaranteeLine()).toContain("(or your own weekly number, if you set it lower)");
  });

  it("counts ready topics only when there are more than the box already names", () => {
    expect(readyTopicsLine(3)).toBeNull();
    expect(readyTopicsLine(7)).toBe("7 topics are checked and ready to write.");
  });
});
