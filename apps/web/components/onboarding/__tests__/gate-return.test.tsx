import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { GateTop } from "../first-look-gate";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/attribution", () => ({ saveAttribution: vi.fn() }));
vi.mock("@/components/billing/start-trial-button", () => ({
  StartTrialButton: ({ returnTo }: { returnTo: string }) => <button data-next={returnTo} />,
}));

it("keeps the run's draft on a trial click before the server refresh supplies its card", () => {
  const html = renderToStaticMarkup(
    <GateTop
      workspaceId="ws1" canBuy ending="article" heading="" lede=""
      firstArticle={null}
      pending={{ id: "just-saved", title: "Coffee", keyword: "roast", wordCount: 1500, outlined: true }}
      planned={[]} fullArticle initialHtml={null}
      offer={{ endsAt: "2026-10-19T09:30:00.000Z", taxAdded: false }}
    />,
  );
  expect(html).toContain('data-next="/content/just-saved"');
  expect(html).not.toContain('data-next="/dashboard"');
});
