import { describe, expect, it } from "vitest";
import { applicationPasswordUrl, normalizeSiteUrl } from "../wordpress-site-url";

describe("normalizeSiteUrl", () => {
  it.each([
    ["example.com", "https://example.com"],
    ["  https://example.com/  ", "https://example.com"],
    ["https://example.com/wp-admin/profile.php", "https://example.com"],
    ["https://example.com/wp-login.php", "https://example.com"],
    ["https://example.com/blog/wp-json/wp/v2", "https://example.com/blog"],
    ["https://example.com/blog/", "https://example.com/blog"],
    ["http://example.com:8080", "http://example.com:8080"],
    ["https://example.com/?p=1#top", "https://example.com"],
  ])("%s is %s", (typed, expected) => {
    expect(normalizeSiteUrl(typed)).toBe(expected);
  });

  it("leaves text that is not an address for the form to refuse", () => {
    expect(normalizeSiteUrl("my site")).toBe("my site");
    expect(normalizeSiteUrl("")).toBe("");
  });
});

describe("applicationPasswordUrl", () => {
  it("points at the profile page of the site as typed so far", () => {
    expect(applicationPasswordUrl("example.com/blog")).toBe("https://example.com/blog/wp-admin/profile.php#application-passwords-section");
  });

  it("is absent until there is a real address", () => {
    for (const typed of ["", "exam", "my site", "javascript:alert(1)"]) expect(applicationPasswordUrl(typed), typed).toBeNull();
  });
});
