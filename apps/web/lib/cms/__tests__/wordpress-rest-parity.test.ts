import { describe, it, expect } from "vitest";
import { seoPluginMeta, SEO_META_KEYS } from "../wordpress-seo-meta";
import { remoteImageUrls, filenameFor, fingerprintedFilename } from "../remote-image";

// What the REST adapter shares with the plugin. The adapter itself is tested in
// wordpress.test.ts.

describe("seoPluginMeta", () => {
  it("omits empty values rather than writing empty strings", () => {
    const meta = seoPluginMeta({ title: "T" });
    expect(meta[SEO_META_KEYS.yoast.title]).toBe("T");
    expect(SEO_META_KEYS.yoast.description in meta).toBe(false);
    expect(SEO_META_KEYS.rankMath.focusKeyword in meta).toBe(false);
  });
});

describe("remote-image helpers", () => {
  it("remoteImageUrls() keeps only absolute images not on the destination host", () => {
    const html =
      '<img src="https://a.test/1.png"><img src="/2.png"><img src="https://example.com/3.png"><img src="https://a.test/1.png">';
    expect(remoteImageUrls(html, "example.com")).toEqual(["https://a.test/1.png"]);
  });

  it("filenameFor() derives a safe name with the right extension", () => {
    expect(filenameFor("https://a.test/path/My%20Photo.JPG", "image/jpeg")).toBe("My-Photo.JPG");
    expect(filenameFor("https://a.test/storage/v1/object/abc123", "image/webp")).toBe("abc123.webp");
    expect(filenameFor("https://a.test/", "image/png")).toBe("image.png");
  });

  it("fingerprintedFilename() tells two addresses with the same file name apart", () => {
    const a = fingerprintedFilename("https://a.test/1/chart.png", "image/png");
    expect(a).toMatch(/^chart-[0-9a-f]{10}\.png$/);
    expect(fingerprintedFilename("https://a.test/1/chart.png", "image/png")).toBe(a);
    expect(fingerprintedFilename("https://a.test/2/chart.png", "image/png")).not.toBe(a);
  });
});
