import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// ---------------------------------------------------------------------------
// The cancel dialog: reason → (one offer) → confirmation
// ---------------------------------------------------------------------------
//
// No jsdom in this repo, so the dialog is rendered to markup and driven
// through a small stand-in for useState: state lives in `hooks.store` by
// hook order, a button's onClick is called directly, and the next render
// reads what it set. useTransition runs its callback at once and the promise
// it returns is awaited before re-rendering.

const hooks = vi.hoisted(() => ({ store: [] as unknown[], i: 0, pending: [] as Promise<unknown>[] }));
vi.mock("react", async (real) => {
  const R = await real<typeof import("react")>();
  return {
    ...R,
    useState: (init: unknown) => {
      const k = hooks.i++;
      if (!(k in hooks.store)) hooks.store[k] = typeof init === "function" ? (init as () => unknown)() : init;
      return [
        hooks.store[k],
        (v: unknown) => {
          hooks.store[k] = typeof v === "function" ? (v as (p: unknown) => unknown)(hooks.store[k]) : v;
        },
      ];
    },
    useTransition: () => [
      false,
      (fn: () => unknown) => {
        const p = fn();
        if (p instanceof Promise) hooks.pending.push(p);
      },
    ],
  };
});

const buttons = vi.hoisted(() => [] as { label: string; onClick?: () => void }[]);
vi.mock("@/components/ui", () => ({
  Button: (props: { onClick?: () => void; children: unknown }) => {
    const label = Array.isArray(props.children) ? props.children.join("") : String(props.children);
    buttons.push({ label, onClick: props.onClick });
    return <button>{label}</button>;
  },
  Card: ({ title, children }: { title: string; children: unknown }) => (
    <section>
      <h2>{title}</h2>
      {children as string}
    </section>
  ),
  Dialog: ({ title, children }: { title: string; children: unknown }) => (
    <div role="dialog">
      <h1>{title}</h1>
      {children as string}
    </div>
  ),
}));
vi.mock("@/components/settings/fields", () => ({ inputClass: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const actions = vi.hoisted(() => ({
  getWinbackOffer: vi.fn(),
  acceptWinbackOffer: vi.fn(),
  declineWinbackOffer: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  cancelPlan: vi.fn(async (..._a: unknown[]) => ({ ok: true, cancelsAt: "2026-12-10T00:00:00.000Z" })),
}));
vi.mock("@/app/actions/retention", () => ({
  pauseAccount: vi.fn(),
  resumeAccount: vi.fn(),
  keepPlan: vi.fn(),
  getWinbackOffer: (...a: unknown[]) => actions.getWinbackOffer(...a),
  acceptWinbackOffer: (...a: unknown[]) => actions.acceptWinbackOffer(...a),
  declineWinbackOffer: (...a: unknown[]) => actions.declineWinbackOffer(...a),
  cancelPlan: (...a: unknown[]) => actions.cancelPlan(...a),
}));

import { CancelDialog, RetentionCard } from "../retention-card";

// CancelDialog's useState order: step, offer, reason, detail, error.
const REASON = 2;

const TRIAL_OFFER = {
  kind: "trial_extension",
  days: 7,
  trialEndsAt: "2026-12-05T10:00:00.000Z",
  newTrialEndsAt: "2026-12-12T10:00:00.000Z",
} as const;
const DISCOUNT_OFFER = { kind: "discount", couponId: "WINBACK30", description: "30% off for the next 3 months" } as const;

let onDone = vi.fn();
let props: Parameters<typeof CancelDialog>[0];

function render(): string {
  hooks.i = 0;
  buttons.length = 0;
  return renderToStaticMarkup(<CancelDialog {...props} />);
}

async function press(label: string): Promise<string> {
  const b = buttons.find((x) => x.label === label);
  if (!b?.onClick) throw new Error(`no button "${label}" in ${buttons.map((x) => x.label).join(", ")}`);
  b.onClick();
  await Promise.all(hooks.pending.splice(0));
  return render();
}

/** Opens the dialog with a reason already picked (the radio is a plain input). */
function openWithReason(reason = "price"): string {
  hooks.store = [];
  render();
  hooks.store[REASON] = reason;
  return render();
}

beforeEach(() => {
  hooks.store = [];
  hooks.pending.length = 0;
  onDone = vi.fn();
  props = { open: true, onOpenChange: () => {}, periodEnd: "2026-12-05T10:00:00.000Z", trialing: true, pastDue: false, onDone };
  for (const f of Object.values(actions)) f.mockClear();
  actions.getWinbackOffer.mockReset();
  actions.acceptWinbackOffer.mockReset();
  toast.success.mockClear();
});

describe("a trialing account", () => {
  beforeEach(() => {
    actions.getWinbackOffer.mockResolvedValue(TRIAL_OFFER);
  });

  it("shows the extra days between the reason and the confirmation, in one sentence", async () => {
    openWithReason();
    const html = await press("Continue");
    expect(actions.getWinbackOffer).toHaveBeenCalledTimes(1);
    expect(html).toContain("One offer before you go");
    expect(html).toContain("Want 7 more days to try it? Your trial would end on December 12, 2026 instead");
    // One button each way, nothing else.
    expect(buttons.map((b) => b.label)).toEqual(["No thanks, continue cancelling", "Add 7 days to my trial"]);
  });

  it("accepting extends the trial and closes the dialog without cancelling", async () => {
    actions.acceptWinbackOffer.mockResolvedValue({ ok: true, kind: "trial_extension", trialEndsAt: TRIAL_OFFER.newTrialEndsAt });
    openWithReason();
    await press("Continue");
    await press("Add 7 days to my trial");
    expect(actions.acceptWinbackOffer).toHaveBeenCalledWith("trial_extension");
    expect(actions.cancelPlan).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Done. Your trial now ends on December 12.");
  });

  it("declining records it and goes straight to the existing confirmation", async () => {
    openWithReason();
    await press("Continue");
    const html = await press("No thanks, continue cancelling");
    expect(actions.declineWinbackOffer).toHaveBeenCalledWith("trial_extension");
    expect(html).toContain("Cancel your plan");
    expect(html).toContain("Cancel trial — drafting stops now");
    await press("Cancel trial — drafting stops now");
    expect(actions.cancelPlan).toHaveBeenCalledWith({ reason: "price", detail: "" });
  });

  it("costs exactly one more click than before: Continue, No thanks, Cancel", async () => {
    openWithReason();
    await press("Continue");
    await press("No thanks, continue cancelling");
    await press("Cancel trial — drafting stops now");
    expect(actions.cancelPlan).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("a refused accept stays on the offer and says why", async () => {
    actions.acceptWinbackOffer.mockResolvedValue({ ok: false, error: "This offer has already been used on this account. Nothing has changed." });
    openWithReason();
    await press("Continue");
    const html = await press("Add 7 days to my trial");
    expect(html).toContain("already been used");
    expect(html).toContain("No thanks, continue cancelling");
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("a paid account", () => {
  beforeEach(() => {
    props = { ...props, trialing: false, periodEnd: "2026-12-10T00:00:00.000Z" };
  });

  it("states the discount the server read from the coupon", async () => {
    actions.getWinbackOffer.mockResolvedValue(DISCOUNT_OFFER);
    openWithReason();
    const html = await press("Continue");
    expect(html).toContain("Stay, and get 30% off for the next 3 months.");
    expect(buttons.map((b) => b.label)).toEqual(["No thanks, continue cancelling", "Keep my plan with the discount"]);
  });

  it("accepting applies it and does not cancel", async () => {
    actions.getWinbackOffer.mockResolvedValue(DISCOUNT_OFFER);
    actions.acceptWinbackOffer.mockResolvedValue({ ok: true, kind: "discount", description: DISCOUNT_OFFER.description });
    openWithReason();
    await press("Continue");
    await press("Keep my plan with the discount");
    expect(actions.acceptWinbackOffer).toHaveBeenCalledWith("discount");
    expect(actions.cancelPlan).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Done. Your plan continues with the discount.");
  });

  it("with no offer (coupon unset, or already used) goes from the reason straight to the confirmation", async () => {
    actions.getWinbackOffer.mockResolvedValue(null);
    openWithReason();
    const html = await press("Continue");
    expect(html).not.toContain("One offer before you go");
    expect(html).toContain("Cancel plan — writing stops December 10");
    await press("Cancel plan — writing stops December 10");
    expect(actions.cancelPlan).toHaveBeenCalledTimes(1);
    expect(actions.declineWinbackOffer).not.toHaveBeenCalled();
  });

  it("an offer lookup that throws is no offer, never a blocked cancel", async () => {
    actions.getWinbackOffer.mockRejectedValue(new Error("network"));
    openWithReason();
    const html = await press("Continue");
    expect(html).toContain("Cancel plan — writing stops December 10");
  });

  it("still requires the reason before anything else", async () => {
    hooks.store = [];
    render();
    const html = await press("Continue");
    expect(html).toContain("Pick the reason that fits best.");
    expect(actions.getWinbackOffer).not.toHaveBeenCalled();
  });
});

describe("a failing renewal (past due)", () => {
  beforeEach(() => {
    props = { ...props, trialing: false, pastDue: true };
  });

  it("asks for no offer and says the plan ends now", async () => {
    openWithReason();
    const html = await press("Continue");
    expect(actions.getWinbackOffer).not.toHaveBeenCalled();
    expect(html).toContain("The plan ends now and the failed payment is not retried.");
    expect(html).toContain("Cancel plan — ends now");
  });

  it("shows only the Cancel card, with no pause", () => {
    hooks.i = 0;
    hooks.store = [];
    const html = renderToStaticMarkup(<RetentionCard pausedUntil={null} cancelsAt={null} periodEnd={null} pastDue />);
    expect(html).not.toContain("Pause instead of cancel");
    expect(html).toContain("<h2>Cancel</h2>");
    expect(html).toContain("The plan ends now and the failed payment is not retried.");
  });
});
