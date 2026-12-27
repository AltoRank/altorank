import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FirstArticleCard } from "@/lib/onboarding/first-article";
import { FreePreviewContext } from "../free-preview";
import { GateTop } from "../first-look-gate";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/attribution", () => ({ saveAttribution: vi.fn() }));
vi.mock("@/app/actions/first-look-exits", () => ({ emailFirstArticle: vi.fn(), emailWhenReady: vi.fn() }));
vi.mock("@/components/billing/start-trial-button", () => ({ StartTrialButton: () => <button>Start 7-day trial</button> }));

// The free preview's result screen used to be a title and a button: the
// article was not on it, and neither was what comes after it.

const WRITTEN = {
  id: "a1", title: "How to pick your first kit", keyword: "acme kits", state: "written", wordCount: 1200,
  outline: ["What a kit holds"], closing: null, sources: 4, more: 0, verdict: "clean",
} as unknown as FirstArticleCard;

const screen = (over: Partial<Parameters<typeof GateTop>[0]> = {}) =>
  renderToStaticMarkup(
    <FreePreviewContext.Provider value>
      <GateTop
        workspaceId="ws1" canBuy ending="article" heading="" lede="" firstArticle={WRITTEN} planned={[]}
        fullArticle initialHtml="<p>A kit holds six parts.</p>" held={5} nextArticles={["acme refills", "acme storage", "acme gifts"]}
        offer={{ endsAt: "2026-10-19T09:30:00.000Z", taxAdded: false, solo: true }}
        {...over}
      />
    </FreePreviewContext.Provider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the free preview's result screen", () => {
  it("shows the article, the way to edit it, and the next topics by name", () => {
    const html = screen();
    expect(text(html)).toContain("Your first draft is ready");
    expect(html).toContain('aria-label="Your first article"');
    expect(html).toContain('href="/content/a1"');
    for (const topic of ["acme refills", "acme storage", "acme gifts", "And 2 more."]) expect(text(html)).toContain(topic);
    // The offer is there to open, with its price, and is not a gate.
    expect(text(html)).toContain("See the 7-day trial");
    expect(text(html)).toContain("Then €69/month after 7 days unless you cancel.");
    expect(html).not.toContain('data-testid="trial-bar"');
  });

  it("follows the article while it is written, with nothing to edit yet", () => {
    const html = screen({ firstArticle: { ...WRITTEN, state: "outlined" } as FirstArticleCard, initialHtml: null });
    expect(text(html)).toContain("Your first draft is being written");
    expect(text(html)).toContain("Being written");
    expect(html).not.toContain("Edit my first draft");
  });

  it("does not promise text the owner cannot see yet", () => {
    const html = text(screen({ firstArticle: { ...WRITTEN, state: "outlined" } as FirstArticleCard, initialHtml: null, fullArticle: false }));
    expect(html).toContain("Follow its outline below");
    expect(html).not.toContain("Open the draft to read the full text.");
  });

  it("names no topics when there are none, and sells nothing to a teammate", () => {
    expect(screen({ nextArticles: [], held: 0 })).not.toContain("preview-next");
    const mate = text(screen({ canBuy: false, fullArticle: false, initialHtml: null }));
    expect(mate).toContain("The account owner can open the full text.");
    expect(mate).not.toMatch(/opens when your trial starts|Start 7-day trial|Edit my first draft/);
  });
});
