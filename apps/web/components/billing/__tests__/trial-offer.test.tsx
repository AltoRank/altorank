import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The pricing page's Agency card says "7-day free trial, then €199", and the
// trial screen could only start Managed: Agency was "a click away on
// Billing", a page an account behind the trial gate is redirected away from.

const { buttons, screen } = vi.hoisted(() => ({ buttons: [] as Array<Record<string, unknown>>, screen: { wide: null as boolean | null } }));
vi.mock("../start-trial-button", () => ({
  StartTrialButton: (props: Record<string, unknown>) => {
    buttons.push(props);
    return <button>Start 7-day trial</button>;
  },
}));
// The real hook unless a test says how wide the screen is: on the server it
// answers false, as every first paint does.
vi.mock("@/lib/hooks/use-media-query", async (real) => {
  const actual = await real<typeof import("@/lib/hooks/use-media-query")>();
  return { useMediaQuery: (query: string) => screen.wide ?? actual.useMediaQuery(query) };
});

import { INLINE_CHECKOUT_QUERY, PriceAnswer, TrialOffer, TrialPriceBox } from "../trial-offer";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("TrialOffer", () => {
  it("offers both hosted plans", () => {
    const html = text(renderToStaticMarkup(<TrialOffer />));
    expect(html).toContain("Managed");
    expect(html).toContain("Agency");
  });

  it("opens Managed by default, at the Managed price", () => {
    buttons.length = 0;
    const html = text(renderToStaticMarkup(<TrialOffer />));
    expect(buttons[0]).toMatchObject({ plan: "starter", interval: "month" });
    expect(html).toContain("then Managed at €69 per month");
  });

  it("starts the Agency trial at the Agency price when Agency is the plan", () => {
    buttons.length = 0;
    const html = text(renderToStaticMarkup(<TrialOffer initialPlan="growth" />));
    expect(buttons[0]).toMatchObject({ plan: "growth" });
    expect(html).toContain("then Agency at €199 per month");
    expect(html).toContain("€1,990 per year");
  });

  it("says what the plan includes, above the price it is the price of", () => {
    const html = text(renderToStaticMarkup(<TrialOffer />));
    expect(html).toContain("Up to 100 articles a month");
    expect(html.indexOf("Up to 100 articles a month")).toBeLessThan(html.indexOf("then Managed at €69 per month"));
    expect(text(renderToStaticMarkup(<TrialOffer initialPlan="growth" />))).toContain("Up to 400 articles a month");
  });

  it("quotes yearly per month, the way the pricing page does", () => {
    expect(text(renderToStaticMarkup(<TrialOffer />))).toContain("€58 per month, billed €690 per year");
    expect(text(renderToStaticMarkup(<TrialOffer initialPlan="growth" />))).toContain("€166 per month, billed €1,990 per year");
  });

  it("names VAT only when it is switched on, and does not promise it: checkout decides per price", () => {
    expect(text(renderToStaticMarkup(<TrialOffer />))).not.toContain("VAT");
    expect(text(renderToStaticMarkup(<TrialOffer taxAdded />))).toContain("€69 per month (VAT may be added at checkout).");
  });
});

// Stripe keeps one Embedded Checkout per page: below lg the box's inline form
// and the sticky bar's sheet could both mount, and the second destroyed the
// first, leaving the box an empty frame with only "Not now".
describe("TrialPriceBox: one checkout at a time", () => {
  const FACTS = { endsAt: "2026-10-19T09:30:00.000Z", taxAdded: false };
  const box = () => renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => undefined} facts={FACTS} />);

  it("asks for the width at Tailwind's lg, where the gate gets its rail", () => {
    expect(INLINE_CHECKOUT_QUERY).toBe("(min-width: 1024px)");
  });

  it("opens the sheet below lg, the same one the sticky bar opens", () => {
    buttons.length = 0;
    screen.wide = false;
    box();
    expect(buttons[0]).toMatchObject({ embed: "sheet" });
  });

  it("opens the form in place from lg, in the rail beside the article", () => {
    buttons.length = 0;
    screen.wide = true;
    box();
    expect(buttons[0]).toMatchObject({ embed: "inline" });
  });

  it("renders the sheet on the server, so the closed button is the same either way", () => {
    buttons.length = 0;
    screen.wide = null;
    box();
    expect(buttons[0]).toMatchObject({ embed: "sheet" });
  });
});

// 2026-12-11: the box named two topics and never said how many articles the
// trial week holds; "It costs too much" was answered with a thank-you.
describe("what the trial buys, by number", () => {
  const FACTS = { endsAt: "2026-10-19T09:30:00.000Z", taxAdded: false, weeklyPace: 7 };

  it("says the trial week's articles in the box, above the price", () => {
    const html = text(renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => undefined} facts={FACTS} nextArticles={["one topic"]} />));
    expect(html).toContain("In your trial week: up to 7 articles, one a day. After that, up to 14 a week, or the pace you set.");
    expect(html.indexOf("In your trial week")).toBeLessThan(html.indexOf("Card required"));
  });

  it("says nothing about the week when the pace is not known, or the site is paused", () => {
    const unknown = renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => undefined} facts={{ endsAt: FACTS.endsAt, taxAdded: false }} />);
    const paused = renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => undefined} facts={{ ...FACTS, weeklyPace: 0 }} />);
    expect(unknown).not.toContain("In your trial week");
    expect(paused).not.toContain("In your trial week");
  });

  it("answers the price objection with the numbers, the yearly price in the open, and the trial button", () => {
    buttons.length = 0;
    const html = text(renderToStaticMarkup(<PriceAnswer interval="month" onInterval={() => undefined} facts={FACTS} returnTo="/articles/a1" />));
    expect(html).toContain("€69 a month is about 61 articles at 14 a week, about €1.13 an article");
    expect(html).toContain("Paying yearly is €690: two months free (save €138).");
    expect(html).toContain("Either way it is €0 today.");
    expect(html).toContain("Or pay yearly: €690/year");
    expect(buttons[0]).toMatchObject({ plan: "starter", interval: "month", surface: "price_answer", returnTo: "/articles/a1" });
  });
});

describe("the guarantee, beside every card ask", () => {
  const facts = { endsAt: "2026-12-28T12:00:00.000Z", taxAdded: false, weeklyPace: 7 };
  const box = (over: Partial<Parameters<typeof TrialPriceBox>[0]> = {}) => text(renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => {}} facts={facts} {...over} />));

  it("is in the gate's box, with the topics that are ready", () => {
    expect(box({ readyTopics: 7 })).toContain("7 topics are checked and ready to write. In your trial week: up to 7 articles, one a day.");
    expect(box()).not.toContain("ready to write");
    expect(box()).toContain("If we write fewer than 5 new articles in your trial, we add 7 more free days before any charge.");
  });

  it("is in the plain offer, and not promised to a site its owner paused", () => {
    expect(text(renderToStaticMarkup(<TrialOffer />))).toContain("we add 7 more free days before any charge");
    expect(box({ facts: { ...facts, weeklyPace: 0 } })).not.toContain("more free days");
  });
});

describe("Solo, as the second line", () => {
  const facts = { endsAt: "2026-12-30T00:00:00.000Z", taxAdded: false, weeklyPace: 7 };
  const box = (over: object, plan?: "solo" | "starter" | "growth") =>
    text(renderToStaticMarkup(<TrialPriceBox canBuy interval="month" onInterval={() => undefined} onPlan={() => undefined} plan={plan} facts={{ ...facts, ...over }} />));

  it("is named only where it is on sale", () => {
    expect(box({})).not.toContain("Solo");
    expect(box({ solo: true })).toContain("Only one site? Solo is €29/month");
    expect(text(renderToStaticMarkup(<TrialOffer />))).not.toContain("Solo");
    expect(text(renderToStaticMarkup(<TrialOffer solo />))).toContain("Only one site? Solo is €29/month");
  });

  it("leaves Managed as the plan the offer opens on", () => {
    buttons.length = 0;
    box({ solo: true });
    expect(buttons[0]).toMatchObject({ plan: "starter" });
  });

  it("quotes its own price, articles and guarantee once chosen, with the way back to Managed", () => {
    buttons.length = 0;
    const html = box({ solo: true }, "solo");
    expect(buttons[0]).toMatchObject({ plan: "solo" });
    expect(html).toContain("€29/month");
    expect(html).toContain("Up to 10 articles a month");
    expect(html).toContain("Managed is €69/month");
    expect(html).toMatch(/2 new articles/);
    expect(html).not.toMatch(/5 new articles/);
    expect(html).not.toContain("Agency");
    expect(text(renderToStaticMarkup(<TrialOffer solo initialPlan="solo" />))).toMatch(/2 new articles/);
  });
});
