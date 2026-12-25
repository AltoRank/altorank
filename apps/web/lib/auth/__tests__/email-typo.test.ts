import { describe, expect, it } from "vitest";
import { emailTypo, emailTypoMessage, readKeptHost } from "../email-typo";

const meant = (email: string) => emailTypo(email)?.email ?? null;

describe("a big provider's name, one slip away", () => {
  it("asks about the address that locked an owner out (2026-12-22)", () => {
    expect(emailTypo("Owner@Yahho.com")).toEqual({ host: "yahho.com", meant: "yahoo.com", email: "Owner@yahoo.com" });
  });

  it("catches a wrong, missing, extra or swapped letter, and a misspelled .com", () => {
    expect(meant("a@gmial.com")).toBe("a@gmail.com");
    expect(meant("a@gmal.com")).toBe("a@gmail.com");
    expect(meant("a@gmaill.com")).toBe("a@gmail.com");
    expect(meant("a@gmail.con")).toBe("a@gmail.com");
    expect(meant("a@gmail.co")).toBe("a@gmail.com");
    expect(meant("a@gnail.cm")).toBe("a@gmail.com");
    expect(meant("a@hotmial.com")).toBe("a@hotmail.com");
    expect(meant("a@outlok.com")).toBe("a@outlook.com");
    expect(meant("a@iclod.com")).toBe("a@icloud.com");
    expect(meant("a@protonmal.com")).toBe("a@protonmail.com");
  });

  it("keeps the ending the person typed when the provider uses it", () => {
    expect(meant("a@yaho.co.uk")).toBe("a@yahoo.co.uk");
    expect(meant("a@hotmal.it")).toBe("a@hotmail.it");
  });

  it("says nothing about an address that is right, or that only looks close", () => {
    for (const email of [
      "a@gmail.com", "a@yahoo.com", "a@yahoo.co.in", "a@outlook.sa", "a@hotmail.co.uk", "a@icloud.com", "a@protonmail.com", "a@proton.me",
      // Mail hosts and businesses of their own.
      "a@ymail.com", "a@email.com", "a@mail.com", "a@cloud.com", "a@live.com", "a@olive.com", "a@gmx.com", "a@aol.com", "a@me.com", "a@googlemail.com",
      "a@gmai.it", "a@yahoo.agency", "a@acme.com", "a@mail.yahho.com",
      "", "nope", "@yahho.com", "a@", null, undefined,
    ]) {
      expect(emailTypo(email), String(email)).toBeNull();
    }
  });

  it("asks once: a host the visitor kept goes through", () => {
    expect(emailTypo("a@yahho.com", "yahho.com")).toBeNull();
    expect(emailTypo("a@gmial.com", "yahho.com")?.meant).toBe("gmail.com");
  });

  it("reads a kept host only when it is one", () => {
    expect(readKeptHost(" Yahho.com ")).toBe("yahho.com");
    for (const raw of ["", "yahho", "a@yahho.com", "<b>.com", "x y.com", ["yahho.com"], null, undefined]) expect(readKeptHost(raw)).toBeNull();
  });

  it("names the hosts and never the address in the sentence that travels in a URL", () => {
    const typo = emailTypo("owner@yahho.com")!;
    expect(emailTypoMessage(typo)).toContain("Did you mean yahoo.com? You typed yahho.com.");
    expect(emailTypoMessage(typo)).not.toContain("owner");
  });
});
