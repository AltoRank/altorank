import { describe, expect, it } from "vitest";
import { EMAIL_INPUT_PATTERN, emailLooksDeliverable } from "../email-shape";

describe("an address a code can be sent to", () => {
  const good = ["you@gmail.com", " Owner@Acme.co.uk ", "a.b+tag@sub.example.io", "x@xn--bcher-kva.de"];
  const bad = ["me@gmail", "me@gmail.", "me@.com", "me@gmail..com", "me@gmail.c", "megmail.com", "me@", "@gmail.com", "me @gmail.com", "", null, undefined];

  it("needs a host with a full ending after the @", () => {
    for (const email of good) expect(emailLooksDeliverable(email), String(email)).toBe(true);
    for (const email of bad) expect(emailLooksDeliverable(email), String(email)).toBe(false);
  });

  it("is the same rule on the field as on the server", () => {
    const field = new RegExp(`^(?:${EMAIL_INPUT_PATTERN})$`);
    for (const email of good) expect(field.test(email.trim()), email).toBe(true);
    for (const email of bad.filter((e): e is string => typeof e === "string")) expect(field.test(email), email).toBe(false);
  });
});
