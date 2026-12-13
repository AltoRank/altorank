import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BusinessFields } from "../business-fields";
import { EMPTY_PROFILE } from "@/lib/onboarding/profile-shape";

// 2026-12-11: a site read as "Croatian · Croatia" showed "Croatian" as the
// selected language beside "Global (English)", and saving stored English.
// The selects now show what will be saved and a note names the stand-in.
const render = (language: string, country: string) =>
  renderToStaticMarkup(<BusinessFields profile={{ ...EMPTY_PROFILE, name: "Acme", language, country }} patch={() => undefined} />);
const selected = (html: string) => [...html.matchAll(/<option[^>]*selected=""[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);

describe("BusinessFields language and market", () => {
  it("selects what the site named when we have it, and says nothing more", () => {
    const html = render("Croatian", "Croatia");
    expect(selected(html)).toEqual(["Croatian", "Croatia"]);
    expect(html).not.toContain('role="status"');
  });

  it("selects the stand-in and names it when we have no search data for the country", () => {
    const html = render("Spanish", "Ecuador");
    expect(selected(html)).toEqual(["Spanish", "Spain"]);
    expect(html).toContain("We have no search data for Ecuador yet, so research would use search data for Spain.");
  });

  it("never offers a language we do not write in as if it were one", () => {
    const html = render("Bengali", "Bangladesh");
    expect(selected(html)).toEqual(["English", "Global (English)"]);
    expect(html).not.toContain(">Bengali</option>");
    expect(html).toContain("Bengali is not a language we write in yet, so your articles would be in English.");
  });
});
