import { describe, expect, it } from "vitest";
import { DOMAIN_PATTERN, normalizeDomain } from "../shape";

describe("normalizeDomain", () => {
  it("keeps the host of whatever was pasted", () => {
    expect(normalizeDomain("  https://www.Acme.com/pricing?x=1#top ")).toBe("acme.com");
    expect(normalizeDomain("HTTP://sub.Example.co.uk/")).toBe("sub.example.co.uk");
  });

  it("reads an internationalised name the way DNS holds it, as the server does", () => {
    // 2026-12-11: the form refused these and the server would have taken them.
    expect(normalizeDomain("Bücher.de")).toBe("xn--bcher-kva.de");
    expect(normalizeDomain("https://www.bücher.de/buch")).toBe("xn--bcher-kva.de");
    expect(normalizeDomain("acme。co。uk")).toBe("acme.co.uk");
    expect(normalizeDomain("пример.рф")).toBe("xn--e1afmkfd.xn--p1ai");
  });

  it("leaves what is not a host for the pattern to refuse", () => {
    for (const typed of ["not a domain", "acme", "", "me@gmail.com", "acme.com:8080"]) {
      expect(DOMAIN_PATTERN.test(normalizeDomain(typed)), typed).toBe(false);
    }
  });
});

describe("DOMAIN_PATTERN", () => {
  it("takes a domain, with an internationalised label or ending", () => {
    for (const d of ["acme.com", "shop.acme.co.uk", "xn--bcher-kva.de", "xn--e1afmkfd.xn--p1ai", "a-b.io"]) expect(DOMAIN_PATTERN.test(d), d).toBe(true);
  });

  it("refuses a bare word, a one-letter ending, an ending of digits and a stray hyphen", () => {
    for (const d of ["acme", "acme.c", "acme.123", "-acme.com", "acme-.com", "acme.xn--", "acme..com"]) expect(DOMAIN_PATTERN.test(d), d).toBe(false);
  });
});
