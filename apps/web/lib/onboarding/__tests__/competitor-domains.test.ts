import { describe, expect, it, vi } from "vitest";

// Only the default search reaches it; the other tests pass `searchHosts`.
const { fetchAdvancedSerp } = vi.hoisted(() => ({ fetchAdvancedSerp: vi.fn() }));
vi.mock("@/lib/seo/brief-data", () => ({ fetchAdvancedSerp }));

import { pickCompetitorDomain, resolveCompetitorDomains } from "../competitor-domains";

describe("pickCompetitorDomain", () => {
  it("takes the host that is the name, not a directory that ranks for it", () => {
    expect(pickCompetitorDomain("trainerize", ["www.g2.com", "www.trainerize.com", "reddit.com"])).toBe("trainerize.com");
  });
  it("squashes a spaced name", () => {
    expect(pickCompetitorDomain("pt distinction", ["www.ptdistinction.com"])).toBe("ptdistinction.com");
  });
  it("matches a name to a domain that carries a product suffix", () => {
    expect(pickCompetitorDomain("revoo", ["www.capterra.it", "revoo-app.com"])).toBe("revoo-app.com");
  });
  it("drops an app subdomain", () => {
    expect(pickCompetitorDomain("truecoach", ["app.truecoach.co"])).toBe("truecoach.co");
  });
  it("needs equality, not containment", () => {
    expect(pickCompetitorDomain("coach", ["truecoach.co"])).toBeNull();
  });
});

describe("resolveCompetitorDomains", () => {
  const deps = {
    searchHosts: async (name: string) => (name === "trainerize" ? ["www.capterra.it", "www.trainerize.com"] : []),
    reachable: async (domain: string) => domain === "ptdistinction.com",
  };
  it("keeps domains, resolves names by search then DNS, and reports the rest", async () => {
    const out = await resolveCompetitorDomains(
      ["https://www.truecoach.co/pricing", "trainerize", "pt distinction", "some unknown brand"],
      deps,
    );
    expect(out.domains).toEqual(["truecoach.co", "trainerize.com", "ptdistinction.com"]);
    expect(out.unresolved).toEqual(["some unknown brand"]);
  });
  it("survives a search that throws", async () => {
    const out = await resolveCompetitorDomains(["trainerize"], {
      searchHosts: async () => { throw new Error("no creds"); },
      reachable: async () => true,
    });
    expect(out.domains).toEqual(["trainerize.com"]);
  });
  it("searches by the result's site, not the host of Google's goto redirect", async () => {
    // A host read from a live url is google.com since 2026-11-06, which
    // NOT_A_RIVAL drops, so every name fell through to the .com guess.
    const goto = "https://google.com/goto?url=CAESZwHEIkXX&gsessionid=YoDO8VY";
    fetchAdvancedSerp.mockResolvedValue({
      organic: [
        { rank: 1, title: "Capterra", url: goto, description: "", domain: "www.capterra.com", wordCount: null },
        { rank: 2, title: "Trainerize", url: goto, description: "", domain: "www.trainerize.me", wordCount: null },
      ],
      peopleAlsoAsk: [],
      aiOverview: null,
    });
    const out = await resolveCompetitorDomains(["trainerize"], { reachable: async () => false });
    expect(out.domains).toEqual(["trainerize.me"]);
  });
});
