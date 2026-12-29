import { describe, it, expect, vi } from "vitest";
import { addHowToVideo, isHowToSection } from "../video";
import { ARTICLE, SECTION } from "./fixtures";

const VIDEO = { videoId: "abc123", title: "Set up a CRM <fast>", channelTitle: "Acme TV", thumbnailUrl: "" };

describe("video", () => {
  it("recognises a how-to by heading or by a numbered list of steps", () => {
    expect(isHowToSection("How to set up a CRM", "<p>x</p>")).toBe(true);
    expect(isHowToSection("Come configurare il CRM", "<p>x</p>")).toBe(true);
    expect(isHowToSection("Pricing", "<ol><li>a</li><li>b</li><li>c</li></ol>")).toBe(true);
    expect(isHowToSection("Pricing", "<ol><li>a</li><li>b</li></ol>")).toBe(false);
  });

  it("embeds the top result for the how-to heading on the nocookie host, with a caption", async () => {
    const search = vi.fn(async () => [VIDEO]);
    const { html, added } = await addHowToVideo(ARTICLE, { search });
    expect(added).toBe(true);
    expect(search).toHaveBeenCalledWith("How to set up a CRM in an afternoon");
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/abc123"');
    expect(html).toContain('title="Set up a CRM &lt;fast&gt;"');
    expect(html).toContain("<figcaption>Video: Set up a CRM &lt;fast&gt; (Acme TV, YouTube)</figcaption>");
    // Inside the how-to section, after its first paragraph.
    const at = html.indexOf("<figure class=\"video-embed\">");
    expect(at).toBeGreaterThan(html.indexOf("How to set up a CRM in an afternoon"));
    expect(at).toBeLessThan(html.indexOf("What the tools cost"));
  });

  it("leaves out one whose title names an illness, when told to", async () => {
    const search = async () => [{ ...VIDEO, title: "Fennel tea cures baby colic: 3 spoons a day" }];
    expect(await addHowToVideo(ARTICLE, { search, noIllness: true, language: "en" })).toEqual({ html: ARTICLE, added: false });
    // A practice may show one.
    expect((await addHowToVideo(ARTICLE, { search, language: "en" })).added).toBe(true);
    // In its article's language or in English, whatever that language is.
    const added = async (title: string, language: string) => (await addHowToVideo(ARTICLE, { search: async () => [{ ...VIDEO, title }], noIllness: true, language })).added;
    expect(await Promise.all(["it", "nl"].map((l) => added("Fennel tea CURES baby colic", l)))).toEqual([false, false]);
    expect(await added("Tisana contro l'insonnia", "it")).toBe(false);
    // The word is another language's, with its mark written either way.
    for (const title of ["Quel goût a le thé", "Quel goût a le thé".normalize("NFD")]) expect(await added(title, "fr")).toBe(true);
  });

  it("does nothing when the site has turned video off", async () => {
    const search = vi.fn(async () => [VIDEO]);
    expect((await addHowToVideo(ARTICLE, { enabled: false, search })).added).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });

  it("skips silently with no results, no how-to section, or an existing embed", async () => {
    expect((await addHowToVideo(ARTICLE, { search: async () => [] })).added).toBe(false);
    expect((await addHowToVideo(SECTION("Pricing", "x"), { search: async () => [VIDEO] })).added).toBe(false);
    const once = (await addHowToVideo(ARTICLE, { search: async () => [VIDEO] })).html;
    const search = vi.fn(async () => [VIDEO]);
    expect((await addHowToVideo(once, { search })).added).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });
});
