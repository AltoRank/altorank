import { describe, it, expect } from "vitest";
import { breadcrumbHost, isGotoUrl, organicSite } from "../organic-site";

// Rows as DataForSEO returned them for "backlink checker", US desktop, on
// 2026-12-03 (live/advanced; the payloads are cut short). Every organic row
// said domain "google.com" and carried a different goto payload.
const GOTO = "https://google.com/goto?url=CAESXgHEIkXXzPUHfZxkdJqp2owgi6mK_Dspd8icaaC4x0kWsnlH06Jh_3YJaP&gsessionid=YoDO8VY-2ffH8NHH2fICl";
const wrapped = (breadcrumb: string) => ({ domain: "google.com", url: GOTO, breadcrumb });

describe("isGotoUrl", () => {
  it("knows Google's redirect, on any Google host, absolute or relative", () => {
    expect(isGotoUrl(GOTO)).toBe(true);
    expect(isGotoUrl("https://www.google.co.uk/goto?url=CAES")).toBe(true);
    expect(isGotoUrl("/goto?url=CAES")).toBe(true);
  });

  it("leaves every other link alone, Google's own pages included", () => {
    expect(isGotoUrl("https://ahrefs.com/backlink-checker")).toBe(false);
    expect(isGotoUrl("https://ahrefs.com/goto")).toBe(false);
    expect(isGotoUrl("https://support.google.com/websearch/answer/35890")).toBe(false);
    expect(isGotoUrl("https://www.google.com/search?q=x")).toBe(false);
    expect(isGotoUrl("")).toBe(false);
    expect(isGotoUrl(null)).toBe(false);
  });
});

describe("breadcrumbHost", () => {
  it("reads the origin Google prints at the start of the breadcrumb", () => {
    expect(breadcrumbHost("https://ahrefs.com › Free SEO Tools")).toBe("ahrefs.com");
    expect(breadcrumbHost("https://www.semrush.com › analytics › backlinks")).toBe("www.semrush.com");
    expect(breadcrumbHost("https://blog.linkforce.io › Tools & Pricing")).toBe("blog.linkforce.io");
    expect(breadcrumbHost("https://www.youtube.com · Oct 19, 2026")).toBe("www.youtube.com");
    expect(breadcrumbHost("https://www.seoreviewtools.com › valuable-backlinks-c...")).toBe("www.seoreviewtools.com");
    expect(breadcrumbHost("https://ahrefs.com")).toBe("ahrefs.com");
    expect(breadcrumbHost("HTTPS://Ahrefs.COM:443/blog")).toBe("ahrefs.com");
  });

  it("finds no host in a video or forum row", () => {
    expect(breadcrumbHost("23.2K+ views  ·  2 months ago")).toBeNull();
    // A first word with a dot in it is still not a host.
    expect(breadcrumbHost("1.2M views · 3 years ago")).toBeNull();
    expect(breadcrumbHost("")).toBeNull();
    expect(breadcrumbHost(null)).toBeNull();
  });

  it("refuses a host Google cut short rather than half-match it", () => {
    expect(breadcrumbHost("https://www.averyveryverylongsubdomainname.exa… › x")).toBeNull();
    expect(breadcrumbHost("https://www.averyveryverylongsubdomainname.example...")).toBeNull();
    expect(breadcrumbHost("https://localhost › admin")).toBeNull();
  });
});

describe("organicSite", () => {
  it("takes the site from the breadcrumb when the link is Google's redirect, and keeps no url", () => {
    expect(organicSite(wrapped("https://ahrefs.com › Free SEO Tools"))).toEqual({ domain: "ahrefs.com", url: null });
    expect(organicSite(wrapped("https://www.semrush.com › analytics › backlinks"))).toEqual({ domain: "www.semrush.com", url: null });
  });

  it("names no site for a wrapped row whose breadcrumb names none", () => {
    // Never google.com: the redirect is Google's address, not the result's.
    expect(organicSite(wrapped("23.2K+ views  ·  2 months ago"))).toEqual({ domain: null, url: null });
  });

  it("keeps a real link and the domain DataForSEO read from it", () => {
    expect(organicSite({ domain: "www.zoho.com", url: "https://www.zoho.com/crm/agencies/", breadcrumb: "https://www.zoho.com › crm" })).toEqual({
      domain: "www.zoho.com",
      url: "https://www.zoho.com/crm/agencies/",
    });
  });

  it("lets a resolved link correct a domain left saying Google", () => {
    expect(organicSite({ domain: "google.com", url: "https://ahrefs.com/backlink-checker" })).toEqual({
      domain: "ahrefs.com",
      url: "https://ahrefs.com/backlink-checker",
    });
  });

  it("does not take Google's own results for wrappers", () => {
    expect(organicSite({ domain: "support.google.com", url: "https://support.google.com/websearch/answer/35890" })).toEqual({
      domain: "support.google.com",
      url: "https://support.google.com/websearch/answer/35890",
    });
    expect(organicSite({ domain: "www.google.com", url: "https://www.google.com/intl/en/about/" })).toEqual({
      domain: "www.google.com",
      url: "https://www.google.com/intl/en/about/",
    });
  });

  it("keeps a site DataForSEO named behind a wrapper, and a row with no link at all", () => {
    expect(organicSite({ domain: "ahrefs.com", url: GOTO, breadcrumb: "4K+ views · 6 years ago" })).toEqual({ domain: "ahrefs.com", url: null });
    expect(organicSite({ domain: "Example.com" })).toEqual({ domain: "example.com", url: null });
    expect(organicSite({})).toEqual({ domain: null, url: null });
  });
});
