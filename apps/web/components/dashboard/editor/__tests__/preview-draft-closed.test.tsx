import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const scope = vi.hoisted(() => ({ active: null as null | { id: string } }));
vi.mock("@/components/dashboard/workspace-context", () => ({ useWorkspace: () => ({ active: scope.active, workspaces: [], setActiveId: () => {} }) }));
vi.mock("@/components/billing/preview-trial", () => ({ usePreviewTrial: () => () => {} }));

import { closedDraftWords, PreviewDraftClosed } from "../preview-draft-closed";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the closed-draft notice", () => {
  it("says only the owner can open it for the first draft, and for no other article", () => {
    expect(closedDraftWords(false, true).heading).toBe("Only the account owner can open this draft");
    // A later article is closed to the owner too: the same sentence would be false.
    const later = closedDraftWords(false, false);
    expect(later.heading).toBe("This article opens with a trial");
    expect(later.body).not.toContain("opens for the account owner");
    expect(later.body).toContain("Once the account owner starts a trial");
  });

  it("offers the owner the trial only once the scope is on this article's site", () => {
    scope.active = { id: "other-site" };
    expect(text(renderToStaticMarkup(<PreviewDraftClosed owner first={false} workspaceId="ws1" />))).not.toContain("View 7-day trial");
    scope.active = { id: "ws1" };
    expect(text(renderToStaticMarkup(<PreviewDraftClosed owner first={false} workspaceId="ws1" />))).toContain("View 7-day trial");
  });

  it("never offers a teammate the trial", () => {
    scope.active = { id: "ws1" };
    expect(text(renderToStaticMarkup(<PreviewDraftClosed owner={false} first workspaceId="ws1" />))).not.toContain("View 7-day trial");
  });
});
