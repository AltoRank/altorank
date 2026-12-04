import { describe, expect, it } from "vitest";
import { describeCoupon, extendedTrialEnd, offerSentence, acceptLabel } from "../winback";

// The paid offer is whatever the Stripe coupon says. These pin the sentence
// to the coupon's own fields, and that a coupon we cannot describe honestly
// is no offer at all.

describe("describeCoupon", () => {
  it("states a percent coupon for some months", () => {
    expect(describeCoupon({ valid: true, percent_off: 30, duration: "repeating", duration_in_months: 3 })).toBe("30% off for the next 3 months");
  });

  it("states one month as one month", () => {
    expect(describeCoupon({ valid: true, percent_off: 50, duration: "repeating", duration_in_months: 1 })).toBe("50% off your next month");
  });

  it("states an amount coupon in its currency, once", () => {
    expect(describeCoupon({ valid: true, amount_off: 2000, currency: "eur", duration: "once" })).toBe("€20 off your next invoice");
    expect(describeCoupon({ valid: true, amount_off: 1250, currency: "eur", duration: "once" })).toBe("€12.50 off your next invoice");
  });

  it("states a forever coupon without a date", () => {
    expect(describeCoupon({ valid: true, percent_off: 25, duration: "forever" })).toBe("25% off for as long as you keep the plan");
  });

  it("keeps a fractional percent", () => {
    expect(describeCoupon({ valid: true, percent_off: 12.5, duration: "once" })).toBe("12.5% off your next invoice");
  });

  it("is no offer for a coupon that is not valid, worth nothing, or has no duration we can say", () => {
    expect(describeCoupon(null)).toBeNull();
    expect(describeCoupon({ valid: false, percent_off: 30, duration: "once" })).toBeNull();
    expect(describeCoupon({ valid: true, percent_off: 0, duration: "once" })).toBeNull();
    expect(describeCoupon({ valid: true, amount_off: 500, currency: null, duration: "once" })).toBeNull();
    expect(describeCoupon({ valid: true, percent_off: 30, duration: "repeating", duration_in_months: null })).toBeNull();
    expect(describeCoupon({ valid: true, percent_off: 30, duration: "weekly" })).toBeNull();
  });
});

describe("the trial offer", () => {
  it("adds seven days to the trial's end", () => {
    expect(extendedTrialEnd("2026-12-05T10:00:00.000Z").toISOString()).toBe("2026-12-12T10:00:00.000Z");
  });

  it("says the new date and that nothing is charged before it", () => {
    const offer = {
      kind: "trial_extension" as const,
      days: 7,
      trialEndsAt: "2026-12-05T10:00:00.000Z",
      newTrialEndsAt: "2026-12-12T10:00:00.000Z",
    };
    expect(offerSentence(offer)).toBe(
      "Want 7 more days to try it? Your trial would end on December 12, 2026 instead, and nothing is charged before then.",
    );
    expect(acceptLabel(offer)).toBe("Add 7 days to my trial");
  });

  it("says the discount in the coupon's words", () => {
    const offer = { kind: "discount" as const, couponId: "C", description: "30% off for the next 3 months" };
    expect(offerSentence(offer)).toBe("Stay, and get 30% off for the next 3 months.");
  });
});
