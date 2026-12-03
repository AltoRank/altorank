import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// fetchAdvancedSerp names each result's site through Google's goto redirect
// ---------------------------------------------------------------------------
//
// Seven callers read `organic[].domain` or derive a host from this SERP
// (keyword opportunity, first look, the brief, SERP rivals, competitor
// lookup). Since 2026-11-06 the live rows carry domain "google.com" and a
// goto url; the site is only in the breadcrumb.

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../client", () => ({ post }));

const { fetchAdvancedSerp } = await import("../brief-data");

const LOCALE = { languageCode: "en", locationCode: 2840 };
const GOTO = "https://google.com/goto?url=CAESXgHEIkXXzPUHfZxk&gsessionid=YoDO8VY";

beforeEach(() => post.mockReset());

describe("fetchAdvancedSerp", () => {
  it("reads the site from the breadcrumb behind the redirect, and passes the url through as given", async () => {
    post.mockResolvedValue({
      tasks: [
        {
          result: [
            {
              keyword: "backlink checker",
              items: [
                { type: "organic", rank_group: 1, title: "Free Backlink Checker by Ahrefs", url: GOTO, description: "d", domain: "google.com", breadcrumb: "https://ahrefs.com › Free SEO Tools" },
                { type: "organic", rank_group: 2, title: "A video", url: GOTO, description: "", domain: "google.com", breadcrumb: "23.2K+ views  ·  2 months ago" },
                { type: "organic", rank_group: 3, title: "Zoho CRM", url: "https://www.zoho.com/crm/", description: "", domain: "www.zoho.com", breadcrumb: "https://www.zoho.com › crm" },
              ],
            },
          ],
        },
      ],
    });
    const serp = await fetchAdvancedSerp("backlink checker", LOCALE);
    expect(serp.organic.map((r) => r.domain)).toEqual(["ahrefs.com", "", "www.zoho.com"]);
    // The page behind a redirect is unknown; the url stays what DataForSEO
    // sent rather than a guess. Readers that need the site use `domain`.
    expect(serp.organic[0].url).toBe(GOTO);
    expect(serp.organic[2].url).toBe("https://www.zoho.com/crm/");
  });
});
