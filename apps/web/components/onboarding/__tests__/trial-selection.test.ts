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
