import { describe, expect, it } from "vitest";
import { ownPagesFrom, slugWords } from "../own-pages";

describe("what the site already answers", () => {
  it("lists titled pages, the rest by their address, and the questions under headings", () => {
    const own = ownPagesFrom(
      [
        { url: "https://shop.example/pages/how-to-wear-a-sleep-mask", path: "/pages/how-to-wear-a-sleep-mask", title: "How to Wear a Sleep Mask | Shop", keyword: "Sleep mask  fitting" },
        { url: "https://shop.example/faq", path: "/faq", title: "FAQ", extract: { headings: ["How often should a mask be washed?", "Shipping", "how often should a mask be washed?"] } },
      ],
      [
        { url: "https://shop.example/blogs/sleep/white-noise-benefits", path: "/blogs/sleep/white-noise-benefits", title: null },
        // The same page as a crawled one: listed once.
        { url: "https://shop.example/faq/", path: "/faq/", title: null },
        { url: "https://shop.example/blogs/sleep/2024", path: "/blogs/sleep/2024", title: null },
      ],
    );
    expect(own.titled).toEqual([
      { title: "How to Wear a Sleep Mask | Shop", path: "/pages/how-to-wear-a-sleep-mask" },
      { title: "FAQ", path: "/faq" },
    ]);
    expect(own.slugs).toEqual(["white noise benefits"]);
    expect(own.questions).toEqual(["How often should a mask be washed?"]);
    // A page owns its title without the site's name, its address, and each question; never one word.
    expect(own.owned.map((o) => o.term)).toEqual([
      "how to wear a sleep mask",
      "sleep mask fitting",
      "how often should a mask be washed",
      "white noise benefits",
    ]);
    expect(own.owned.every((o) => o.kind === "page" && o.stage === "live")).toBe(true);
  });

  it("reads an address's last segment as words", () => {
    expect(slugWords("https://a.example/blog/Best-Sleep_Masks.html?x=1")).toBe("best sleep masks");
    expect(slugWords("/guides/boiler-service-cost-2025/")).toBe("boiler service cost");
    expect(slugWords("https://a.example/")).toBe("");
  });
});
