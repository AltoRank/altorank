import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/actions/first-look-exits", () => ({ emailWhenReady: async () => ({ ok: true }), emailFirstArticle: async () => ({ ok: true }) }));
vi.mock("@/app/actions/topic-choice", () => ({ chooseFirstTopic: async () => ({ ok: true }) }));

import { ToolResultCard } from "../tool-result";
import { SetupLoading } from "../setup-loading";
import { initialOnboardingState } from "@/lib/onboarding/events";
import { linksResult } from "@/lib/onboarding/tool-opening";

const choice = (term: string) => ({ term, volume: 10, difficulty: 1, angle: "", why: "" });
const opening = { tool: "backlink checker", check: "links" } as const;
const card = (result: Parameters<typeof ToolResultCard>[0]["result"]) => <ToolResultCard workspaceId="ws1" domain="acme.example" opening={opening} result={result} />;

describe("the card setup opens with", () => {
  it("says what is coming before the number is in, without claiming to be counting", () => {
    const html = renderToStaticMarkup(card("waiting"));
    expect(html).toContain("From the backlink checker");
    expect(html).toContain("Setup will count the sites that link to acme.example.");
  });

  it("leads with the answer, then what setup does about it", () => {
    const html = renderToStaticMarkup(card(linksResult("acme.example", { referring_domains: 7, authority: 3 })!));
    expect(html.indexOf("7 sites link to acme.example")).toBeLessThan(html.indexOf("Setup is preparing your first one."));
  });

  it("sits above the run, and under the choice of topic when there is one", () => {
    const screen = (choices?: boolean) =>
      renderToStaticMarkup(
        <SetupLoading
          workspaceId="ws1" domain="acme.example" report={null} startedAt={null} log={null} opening={card("waiting")}
          state={{ ...initialOnboardingState(), steps: [{ phase: "planning", status: "active", ...(choices ? { choices: [choice("acme kits"), choice("acme parts")] } : {}) }] }}
        />,
      );
    const run = screen();
    expect(run.indexOf("From the backlink checker")).toBeLessThan(run.indexOf("Setup details"));
    const choosing = screen(true);
    expect(choosing.indexOf("acme kits")).toBeLessThan(choosing.indexOf("From the backlink checker"));
  });
});
