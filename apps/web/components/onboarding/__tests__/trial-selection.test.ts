import { expect, it } from "vitest";
import { trialSelection } from "../use-trial-selection";

it.each(["starter", "growth"])("accepts only supported billing intervals for %s", (plan) => {
  for (const interval of ["month", "year"]) {
    expect(trialSelection(`${plan}:${interval}`)).toEqual({ plan, interval });
  }
});

it.each([null, "", "scale:year", "growth:weekly", "growth:year:extra", "starter:"])(
  "uses Managed monthly for an absent or invalid choice (%s)",
  (value) => {
    expect(trialSelection(value)).toEqual({ plan: "starter", interval: "month" });
  },
);

it("keeps a Solo choice while Solo is on sale, and falls back to Managed when it is not", () => {
  expect(trialSelection("solo:year", true)).toEqual({ plan: "solo", interval: "year" });
  expect(trialSelection("solo:month", true)).toEqual({ plan: "solo", interval: "month" });
  expect(trialSelection("solo:year")).toEqual({ plan: "starter", interval: "month" });
});
