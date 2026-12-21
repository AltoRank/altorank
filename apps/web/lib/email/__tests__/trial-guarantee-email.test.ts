import { describe, expect, it } from "vitest";
import { renderTrialGuaranteeExtended, renderTrialStarted } from "../lifecycle";

const base = { planLabel: "Managed", planPrice: "€69", endsAt: "2027-01-04T10:00:00.000Z", days: 7, wants: 5 };

describe("the trial guarantee's email", () => {
  it("says the shortfall is ours, the new date and that nothing is charged before it", () => {
    const none = renderTrialGuaranteeExtended({ ...base, written: 0 });
    expect(none.subject).toMatch(/behind on your articles.*trial now ends on/);
    expect(none.html).toContain("written nothing new");
    expect(none.html).toContain("our shortfall, not yours");
    expect(none.html).toContain("€69");
    expect(renderTrialGuaranteeExtended({ ...base, written: 1 }).html).toContain("only 1 new article.");
  });

  it("is promised in the email that confirms the card", () => {
    expect(renderTrialStarted({ planLabel: "Managed", planPrice: "€69", endsAt: base.endsAt }).html).toContain("we add 7 more free days before any charge");
  });
});
