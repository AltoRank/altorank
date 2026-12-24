import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/actions/billing", () => ({}));

import { PreviewTrialProvider } from "../preview-trial";
import { GeoLocked, HiddenInPreview } from "@/components/dashboard/geo-locked";

const screen = (props: { enabled?: boolean; canBuy?: boolean; solo?: boolean } = {}) =>
  renderToStaticMarkup(
    <PreviewTrialProvider enabled canBuy included="One draft and one CMS delivery" {...props}>
      <GeoLocked domain="client.example" />
      <HiddenInPreview when>no results yet</HiddenInPreview>
      <HiddenInPreview when={false}>measured results</HiddenInPreview>
    </PreviewTrialProvider>,
  ).replace(/<[^>]+>/g, "");

describe("the free preview", () => {
  it("names what is free and the cheapest plan on sale", () => {
    expect(screen({ solo: true })).toContain("One draft and one CMS delivery. Plans from €29 a month.");
    expect(screen()).toContain("Plans from €69 a month.");
  });

  it("quotes no price to a teammate who cannot buy", () => {
    const text = screen({ canBuy: false });
    expect(text).not.toContain("Plans from");
    expect(text).toContain("Ask your account owner");
  });

  it("shows what AI visibility answers in place of empty results", () => {
    const text = screen();
    expect(text).toContain("What do AI assistants say about client.example?");
    expect(text).not.toContain("no results yet");
    expect(text).toContain("measured results");
  });

  it("changes nothing outside the preview", () => {
    expect(screen({ enabled: false })).toBe("no results yetmeasured results");
  });
});
