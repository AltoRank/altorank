import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The card form itself is tested with billing; here it is a marker, so the
// question is only whether the ask is rendered at all.
const priceBox = vi.hoisted(() => ({ onSeen: undefined as undefined | (() => void), surface: undefined as string | undefined }));
vi.mock("@/components/billing/trial-offer", () => ({
  TrialOffer: () => <div data-testid="trial-offer">Start 7-day trial</div>,
  TrialPriceBox: ({ onSeen, surface }: { onSeen?: () => void; surface?: string }) => {
    priceBox.onSeen = onSeen;
    priceBox.surface = surface;
    return <div data-testid="trial-offer">Start 7-day trial</div>;
  },
}));
// The step a branch records, as a marker: effects do not run in static markup.
vi.mock("../track-step", () => ({
  TrackStep: ({ step, workspaceId, props }: { step: string; workspaceId?: string; props?: object }) => <i data-step={step} data-ws={workspaceId} data-props={JSON.stringify(props ?? {})} />,
}));
const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/onboarding/track-step", () => ({ trackStep: (...a: unknown[]) => track(...a) }));

import { SetupAsk, NOTHING_PLANNED_HEADING, nothingPlannedLede } from "../setup-ask";
import { asksForCard, asksWithOffer, offersTrialQuietly, setupEnding } from "@/lib/onboarding/setup-retry";
import { SETUP_ENDINGS } from "@/lib/onboarding/step-props";
import { reduceOnboarding, initialOnboardingState, stateFromRun, type EmptyPool, type OnboardingEvent, type OnboardingRunRow } from "@/lib/onboarding/events";

// renderToStaticMarkup, as the editor panels are tested: no jsdom in this repo.
const text = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

const POOL: EmptyPool = {
  stage: "qualification",
  cause: "buyer_mismatch",
  keywords: 144,
  qualified: 0,
  rejected: { buyer_mismatch: 117 },
  pending: { unjudged: 27 },
  summary: "None of 144 searches qualified.",
};

/** A first look that ran every phase and planned nothing, as the row stores it. */
const nothingPlannedRow: OnboardingRunRow = {
  id: "r1",
  workspace_id: "ws1",
  status: "nothing_planned",
  phases: [
    { phase: "scanning", status: "done", detail: "Learned how your site writes." },
    { phase: "keywords", status: "done", detail: "34 keywords found." },
    { phase: "pages", status: "done", detail: "Checked 12 pages." },
    { phase: "planning", status: "skipped", detail: "No keyword clear enough to plan yet." },
    { phase: "drafting", status: "skipped", detail: "No keyword clear enough to write to yet." },
  ],
  planned: [],
  keywords_found: 144,
  article_id: null,
  error: null,
  empty_pool: POOL,
  started_at: "2026-09-28T10:00:00.000Z",
  updated_at: "2026-09-28T10:05:00.000Z",
  finished_at: "2026-09-28T10:05:00.000Z",
};

const GATED = { hasArticle: false, writing: false, setupAllowed: true, firstAttempted: false };

describe("setupEnding: the one decision both setup screens read", () => {
  it("a run that planned nothing never asks for a card - even with setup allowed again", () => {
    const ending = setupEnding(stateFromRun(nothingPlannedRow, null), GATED);
    expect(ending).toBe("nothing-planned");
    expect(asksForCard(ending)).toBe(false);
  });

  it("the live run screen reaches the same answer from the events", () => {
    const events: OnboardingEvent[] = [
      ...nothingPlannedRow.phases.map((p) => ({ ...p, status: p.status as Exclude<typeof p.status, "pending">, ...(p.phase === "planning" ? { emptyPool: POOL, planned: [] } : {}) })),
      { phase: "ready" },
    ];
    const live = events.reduce(reduceOnboarding, initialOnboardingState());
    expect(setupEnding(live, GATED)).toBe("nothing-planned");
  });

  it("only asks for a card alongside a draft or writing in progress", () => {
    const fellShort = stateFromRun({ ...nothingPlannedRow, status: "partial", empty_pool: null, phases: [{ phase: "keywords", status: "failed", detail: "provider down" }] }, null);
    expect(setupEnding(fellShort, GATED)).toBe("retry");
    expect(setupEnding(stateFromRun(nothingPlannedRow, null), { ...GATED, hasArticle: true })).toBe("article");
    expect(setupEnding(stateFromRun(nothingPlannedRow, null), { ...GATED, writing: true })).toBe("writing");
    expect(setupEnding(null, { ...GATED, setupAllowed: false, firstAttempted: true })).toBe("first-failed");
    expect(asksForCard("retry")).toBe(false);
    for (const ending of ["article", "writing"] as const) expect(asksForCard(ending)).toBe(true);
  });
});

describe("SetupAsk", () => {
  it("renders the honest note, and no card ask, for a run that planned nothing", () => {
    const ending = setupEnding(stateFromRun(nothingPlannedRow, null), GATED);
    const html = text(renderToStaticMarkup(<SetupAsk ending={ending} canBuy />));
    expect(html).not.toContain("trial-offer");
    expect(html).not.toMatch(/trial/i);
    // No reply is promised: nobody is waiting to write one (2026-10-25).
    expect(html).not.toMatch(/24 hours|writes to you|our team/i);
    expect(html).toContain("nothing to pay");
  });

  it("with no quiet offer, a retry names no trial and says nothing was charged", () => {
    const html = text(renderToStaticMarkup(<SetupAsk ending="retry" canBuy />));
    expect(html).not.toContain("trial-offer");
    expect(html).not.toMatch(/trial|€/i);
    expect(html).toContain("Nothing has been charged");
  });

  it("renders the card ask beside an article", () => {
    expect(renderToStaticMarkup(<SetupAsk ending="article" canBuy />)).toContain("trial-offer");
  });

  it("with no quiet offer, a missing draft gets support only", () => {
    for (const ending of ["first-failed", "no-article"] as const) {
      const markup = renderToStaticMarkup(<SetupAsk ending={ending} canBuy />);
      expect(markup).toContain("mailto:hello@altorank.co");
      expect(text(markup)).toContain("Nothing has been charged.");
      expect(markup).not.toMatch(/trial-offer|start-trial|quiet-trial|<button/);
      expect(asksForCard(ending)).toBe(false);
      expect(asksWithOffer(ending)).toBe(false);
    }
    expect(asksWithOffer("article")).toBe(true);
    expect(asksWithOffer("writing")).toBe(true);
  });

  it("the heading and lede say nothing cleared the bar and promise no reply", () => {
    expect(NOTHING_PLANNED_HEADING).toBe("We did not find a clear first topic yet");
    const lede = nothingPlannedLede("acme-clinic.example", POOL);
    // The 117 a judge decided, not the 27 it never reached.
    expect(lede).toContain("checked 117 searches");
    expect(lede).toContain("Nothing has been charged");
    expect(lede).not.toMatch(/24 hours|our team|hear back/i);
    expect(lede).not.toMatch(/trial|card/i);
    expect(nothingPlannedLede("", null)).toContain("We read your site and did not find a search");
  });
});

describe("the trial after a setup that failed: folded shut, under the free way on", () => {
  const offer = { interval: "month" as const, onInterval: () => undefined, facts: { endsAt: "2027-01-01T00:00:00.000Z", taxAdded: false } };
  const render = (ending: (typeof SETUP_ENDINGS)[number], canBuy = true) =>
    text(renderToStaticMarkup(<SetupAsk ending={ending} canBuy={canBuy} offer={offer} workspaceId="ws1" quietTrial={offersTrialQuietly(ending, null, true)} />));

  it("is there for the endings a trial helps, closed, after the free way on", () => {
    for (const ending of ["retry", "first-failed", "no-article"] as const) {
      const html = render(ending);
      expect(html).toContain("Or start a 7-day trial");
      expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*data-testid="quiet-trial"/);
      expect(html.indexOf("Nothing has been charged")).toBeLessThan(html.indexOf("quiet-trial"));
      expect(priceBox.surface).toBe("quiet_box");
      // Not the gate: no gate_shown, no sticky bar.
      expect(html).not.toContain("gate_shown");
      expect(asksWithOffer(ending)).toBe(false);
    }
    expect(render("retry")).toContain("Setup is free to run, so try that first.");
    expect(render("first-failed")).toContain("You do not need one to get help with the missing draft.");
  });

  it("is on no other ending", () => {
    const offered = SETUP_ENDINGS.filter((e) => offersTrialQuietly(e, null, true));
    expect(offered).toEqual(["retry", "first-failed", "no-article"]);
    for (const ending of SETUP_ENDINGS.filter((e) => !offered.includes(e))) expect(render(ending)).not.toContain("quiet-trial");
  });

  it("is never there with no saved topics: a trial plans from them and runs no setup", () => {
    expect(SETUP_ENDINGS.filter((e) => offersTrialQuietly(e, null, false))).toEqual([]);
  });

  it("is never there after an outage of ours, even once it is too old for the free overnight retry", () => {
    const outage = stateFromRun({ ...nothingPlannedRow, status: "partial", empty_pool: null, phases: [{ phase: "keywords", status: "failed", cause: "provider", detail: "provider down" }] }, null);
    const ending = setupEnding(outage, { ...GATED, providerRetryOpen: false });
    expect(ending).toBe("retry");
    expect(offersTrialQuietly(ending, outage, true)).toBe(false);
  });

  it("is not shown to a member, who cannot start it", () => {
    for (const ending of ["retry", "first-failed", "no-article"] as const) expect(render(ending, false)).not.toMatch(/trial-offer|quiet-trial/);
  });

  it("keeps the gate's own box counted as the gate's", () => {
    priceBox.surface = undefined;
    render("article");
    expect(priceBox.surface).toBeUndefined();
  });
});

describe("SetupAsk says which ending was on screen (onboarding.step)", () => {
  const stepsIn = (html: string) => [...html.matchAll(/data-step="([^"]+)"(?: data-ws="([^"]*)")? data-props="([^"]*)"/g)].map((m) => ({ step: m[1], ws: m[2], props: JSON.parse(m[3].replace(/&quot;/g, '"')) }));

  it("on every branch, with the ending, for the site it ran for", () => {
    for (const ending of ["article", "writing", "retry", "first-failed", "no-article", "nothing-planned", "provider-down"] as const) {
      const steps = stepsIn(renderToStaticMarkup(<SetupAsk ending={ending} canBuy workspaceId="ws1" />));
      expect(steps.filter((s) => s.step === "setup_ending_shown")).toEqual([{ step: "setup_ending_shown", ws: "ws1", props: { ending } }]);
      expect(steps.some((s) => s.step === "gate_shown")).toBe(asksForCard(ending));
    }
  });

  it("counts recovery as an ending without recording a gate impression", () => {
    for (const ending of ["no-article", "first-failed"] as const) {
      const html = renderToStaticMarkup(<SetupAsk ending={ending} canBuy workspaceId="ws1" />);
      expect(html).toContain("setup-recovery");
      expect(stepsIn(html).map((s) => s.step)).toEqual(["setup_ending_shown"]);
    }
  });

  it("says the offer was seen only when the price box says it was on screen, with the viewport bucket", () => {
    track.mockClear();
    priceBox.onSeen = undefined;
    const offer = { interval: "month" as const, onInterval: () => undefined, facts: { trialEndsOn: "2026-10-26", vatAdded: false } as never, fullArticle: true };
    renderToStaticMarkup(<SetupAsk ending="article" canBuy offer={offer} workspaceId="ws1" />);
    expect(track).not.toHaveBeenCalledWith("offer_seen", expect.anything());
    vi.stubGlobal("window", { innerWidth: 800 });
    // Read through the hoisted object's type: the reset above narrowed it to undefined.
    const onSeen: (() => void) | undefined = (priceBox as { onSeen?: () => void }).onSeen;
    expect(onSeen).toBeTypeOf("function");
    try {
      onSeen?.();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(track).toHaveBeenCalledWith("offer_seen", { workspaceId: "ws1", props: { viewport: "tablet" } });
  });
});
