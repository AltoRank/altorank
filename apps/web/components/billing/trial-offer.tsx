"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icons } from "@/components/ui";
import { StartTrialButton } from "./start-trial-button";
import { PLAN_LABELS, TRIAL_DAYS, type BillingInterval, type SelfServePlan } from "@/lib/stripe";
import { NEXT_ARTICLES_HEADING, NEXT_ARTICLES_SHOWN, nextArticlesLine, otherIntervalLine, priceAnswerLines, trialWeekLine, offeredPlans, otherPlanLine, planDetails, planPrice, planSize, priceLine, readyTopicsLine, reassuranceLine, soloLine, trialGuaranteeLine, type TrialOfferFacts } from "@/lib/billing/trial-offer";
import { observeSeenOnce } from "@/lib/onboarding/seen-once";
import type { TrialSurface } from "@/lib/onboarding/step-props";
import { useMediaQuery } from "@/lib/hooks/use-media-query";

/**
 * From Tailwind's lg the gate has a rail beside the article and the box opens
 * Stripe's form in place there. Below it the box opens the same sheet as the
 * sticky bar: Stripe keeps one Embedded Checkout per page, so an inline form
 * and a sheet both open would leave one of them an empty frame.
 */
export const INLINE_CHECKOUT_QUERY = "(min-width: 1024px)";

/** The sentence for a member who cannot buy: who can, and what it opens. */
export const MEMBER_CANNOT_BUY =
  "Only the account owner can start the trial. Ask them to: it opens the full article, approving and publishing, and the rest of the schedule.";


/**
 * The trial offer outside the gate: the free preview's box and the Articles
 * page. Every plan on sale is a choice of its own, with its price and what it
 * covers, then both intervals, what the plan includes, the charge and the
 * button. The gate has its own, fuller box below (`TrialPriceBox`).
 */
export function TrialOffer({
  canBuy = true,
  returnTo = "/dashboard",
  secondary,
  compact = false,
  initialPlan = "starter",
  surface,
  taxAdded = false,
  solo = false,
  endsAt,
}: {
  canBuy?: boolean;
  returnTo?: string;
  secondary?: { href: string; label: string };
  compact?: boolean;
  initialPlan?: SelfServePlan;
  surface?: TrialSurface;
  /** VAT is switched on for checkout (STRIPE_TAX_ENABLED). Checkout still decides per price (lib/billing/tax-guard.ts), so the line says "where it applies". */
  taxAdded?: boolean;
  /** Solo is on sale here (lib/stripe.ts soloOnSale). */
  solo?: boolean;
  /** When a trial started now would end: ISO, from the server's clock. Without it the line counts days instead of naming one. */
  endsAt?: string;
}) {
  const [plan, setPlan] = useState<SelfServePlan>(initialPlan);
  const [interval, setInterval] = useState<BillingInterval>("month");
  const [error, setError] = useState<string | null>(null);
  // Nothing here is readable before the trial (lib/billing/trial.ts,
  // draftBodyLocked), so the sentence for a member who cannot buy says who
  // can, and what it opens.
  if (!canBuy) return <p className="text-sm text-ink-2">{MEMBER_CANNOT_BUY}</p>;
  const choice = (on: boolean) => `rounded-lg border text-left transition-colors ${on ? "border-accent bg-accent/10" : "border-line hover:border-ink-4"}`;
  return (
    <div className={`rounded-lg border border-line bg-panel ${compact ? "p-3" : "p-4"}`}>
      <div role="group" aria-label="Plan" className="mb-2 grid gap-2">
        {offeredPlans(solo).map((tier) => (
          <button
            key={tier}
            type="button"
            aria-pressed={plan === tier}
            data-testid={`plan-${tier}`}
            onClick={() => {
              setPlan(tier);
              setError(null);
            }}
            className={`${choice(plan === tier)} px-3 py-2.5`}
          >
            <span className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-sm font-medium text-ink">{PLAN_LABELS[tier]}</span>
              <span className="text-[13px] tabular-nums text-ink">{planPrice(interval, tier)}</span>
            </span>
            <span className="mt-0.5 block text-[12.5px] text-ink-2">{planSize(tier)}</span>
          </button>
        ))}
      </div>
      <div role="group" aria-label="Billing" className="mb-3 grid grid-cols-2 gap-2">
        {([["month", "Monthly"], ["year", "Yearly · 2 months free"]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={interval === id}
            onClick={() => {
              setInterval(id);
              setError(null);
            }}
            className={`${choice(interval === id)} px-3 py-2 text-[13px]`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* What the price buys beyond its size, which each choice already says. */}
      <ul className="m-0 mb-3 flex list-none flex-col gap-1 p-0" aria-label="What the plan includes">
        {planDetails(plan).slice(1).map((line) => (
          <li key={line} className="flex items-start gap-2 text-[13px] leading-[1.5] text-ink-2">
            <span className="mt-[3px] shrink-0 text-ok-ink" aria-hidden>
              <Icons.check size={11} />
            </span>
            {line}
          </li>
        ))}
      </ul>
      {/* The charge, its date and the way out, before the button is pressed. */}
      <p className="m-0 text-sm font-medium text-ink" data-testid="trial-charge-line">
        {priceLine(interval, { endsAt, taxAdded }, plan)}
      </p>
      <p className="m-0 mb-3 mt-1 text-[13px] leading-[1.5] text-ink-2">{reassuranceLine()}</p>
      <StartTrialButton plan={plan} interval={interval} returnTo={returnTo} onError={setError} surface={surface} embed={surface === "preview" ? "inline" : "sheet"} />
      {secondary && (
        <Link className="ml-4 text-accent underline" href={secondary.href}>
          {secondary.label}
        </Link>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-err-ink">
          {error}{" "}
          <Link className="underline" href="/checkout/cancelled">
            Manage open checkout
          </Link>
        </p>
      )}
      <p className="m-0 mt-3 text-[12.5px] leading-[1.5] text-ink-2" data-testid="trial-guarantee-line">
        {trialGuaranteeLine(undefined, plan)}
      </p>
    </div>
  );
}

/**
 * The gate's price box: the next articles the trial writes, by name, what to
 * do with them, the price line directly above the one full-width button,
 * the reminder and the way out, and the plan's terms, yearly and Agency
 * folded under "Plan details". The interval is the gate's, not this box's:
 * the sticky bar's button opens the same checkout (#9: it always opened a
 * monthly one). Every line comes from lib/billing/trial-offer.ts, where each
 * is checked against the code that makes it true.
 */
export function TrialPriceBox({
  canBuy,
  interval,
  onInterval,
  plan = "starter",
  onPlan,
  facts,
  nextArticles = [],
  readyTopics = 0,
  returnTo = "/dashboard",
  surface = "price_box",
  onSeen,
}: {
  canBuy: boolean;
  interval: BillingInterval;
  onInterval: (next: BillingInterval) => void;
  /** Managed unless the owner switches to Solo or Agency; shared with the sticky bar like the interval. */
  plan?: SelfServePlan;
  onPlan?: (next: SelfServePlan) => void;
  facts: TrialOfferFacts;
  /** The site's next topics, by name, that the trial would write (lib/onboarding/next-articles.ts). */
  nextArticles?: string[];
  /** How many topics are held for the trial, checked and writable (lib/onboarding/plan.ts `heldTopics`). */
  readyTopics?: number;
  returnTo?: string;
  /** Which offer the button belongs to, for the funnel. */
  surface?: TrialSurface;
  /** Told once, the first time the box is actually on screen (lib/onboarding/seen-once.ts). */
  onSeen?: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const inline = useMediaQuery(INLINE_CHECKOUT_QUERY);
  const box = useRef<HTMLElement | null>(null);
  const seen = useRef(onSeen);
  useEffect(() => {
    seen.current = onSeen;
  }, [onSeen]);
  useEffect(() => (canBuy ? observeSeenOnce(box.current, () => seen.current?.()) : undefined), [canBuy]);
  if (!canBuy) return <p className="m-0 rounded-[10px] border border-line bg-panel p-5 text-[13px] leading-[1.6] text-ink-2">{MEMBER_CANNOT_BUY}</p>;
  const other: BillingInterval = interval === "month" ? "year" : "month";
  const named = nextArticles.slice(0, NEXT_ARTICLES_SHOWN);
  const weekLine = facts.weeklyPace === undefined ? null : trialWeekLine(facts.weeklyPace, plan);
  const readyLine = readyTopicsLine(readyTopics);
  return (
    <section ref={box} aria-labelledby="trial-offer-heading" className="rounded-[10px] border border-line bg-panel p-5">
      {/* The plan's name means nothing yet to someone on their first visit,
          so the box leads with the trial and names a plan only once someone
          has switched away from the default (UX clarity audit 2026-10-18). */}
      {plan !== "starter" && <p className="m-0 mb-1 text-[11px] uppercase tracking-wide text-ink-3">{PLAN_LABELS[plan]} plan</p>}
      <h2 id="trial-offer-heading" className="m-0 text-[16px] font-semibold leading-snug text-ink">
        Start your free {TRIAL_DAYS}-day trial
      </h2>
      {named.length > 0 && (
        <>
          <p className="m-0 mt-3 text-[11px] uppercase tracking-wide text-ink-3" id="next-articles-heading">
            {NEXT_ARTICLES_HEADING}
          </p>
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0" aria-labelledby="next-articles-heading">
            {named.map((topic) => (
              <li key={topic} className="flex items-start gap-2 text-[13.5px] leading-[1.45] text-ink">
                <span className="mt-[2px] shrink-0 text-ink-3" aria-hidden>
                  <Icons.articles size={12} />
                </span>
                <span className="min-w-0 break-words">{topic}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="m-0 mt-3 text-[13px] leading-[1.55] text-ink-2">{nextArticlesLine(named.length > 0)}</p>
      {/* What the week being bought holds, by number (lib/billing/trial-offer.ts). */}
      {weekLine && (
        <p className="m-0 mt-1.5 text-[13px] leading-[1.55] text-ink-2" data-testid="trial-week-line">
          {readyLine ? `${readyLine} ` : ""}{weekLine}
        </p>
      )}
      {weekLine && (
        <p className="m-0 mt-1.5 text-[13px] font-medium leading-[1.55] text-ink" data-testid="trial-guarantee-line">
          {trialGuaranteeLine(facts.weeklyPace, plan)}
        </p>
      )}
      {/* The price, directly above the button it is the price of. */}
      <p className="m-0 mt-4 text-[13.5px] font-medium leading-[1.5] text-ink" data-testid="trial-charge-line">
        {priceLine(interval, facts, plan)}
      </p>
      <div className="mt-2.5">
        <StartTrialButton
          plan={plan}
          interval={interval}
          returnTo={returnTo}
          onError={setError}
          surface={surface}
          label={`Start ${TRIAL_DAYS}-day trial`}
          className="w-full justify-center py-2.5 text-[14px]"
          // From lg the form opens in place of the button, in the rail
          // beside the article; below lg in the sheet, like the bar's.
          embed={inline ? "inline" : "sheet"}
        />
      </div>
      <p className="m-0 mt-2.5 text-[12.5px] leading-[1.55] text-ink-2">{reassuranceLine()}</p>
      {/* The smaller plan, in sight: it answers "that is a lot for one site"
          before the box is closed over it. Only where it is sold. */}
      {onPlan && facts.solo && (
        <button
          type="button"
          data-testid="solo-line"
          onClick={() => {
            onPlan(plan === "solo" ? "starter" : "solo");
            setError(null);
          }}
          className="mt-2 block text-left text-[12.5px] text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink"
        >
          {soloLine(plan, interval)}
        </button>
      )}
      {/* The plan's terms, yearly and Agency: one quiet "Plan details", open
          once another interval or plan has been picked. */}
      <details className="mt-2" open={interval !== "month" || plan !== "starter" || undefined}>
        <summary className="cursor-pointer list-none text-[12.5px] text-ink-3 underline decoration-line underline-offset-[3px] hover:text-ink-2 [&::-webkit-details-marker]:hidden">
          Plan details
        </summary>
        <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0" aria-label="What the plan includes">
          {planDetails(plan).map((line) => (
            <li key={line} className="flex items-start gap-2 text-[12.5px] leading-[1.5] text-ink-2">
              <span className="mt-[3px] shrink-0 text-ok-ink" aria-hidden>
                <Icons.check size={11} />
              </span>
              {line}
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => {
            onInterval(other);
            setError(null);
          }}
          className="mt-2 block text-left text-[12.5px] text-ink-3 underline decoration-line underline-offset-[3px] hover:text-ink-2"
        >
          {otherIntervalLine(interval, plan)}
        </button>
        {onPlan && plan !== "solo" && (
          <button
            type="button"
            onClick={() => {
              onPlan(plan === "starter" ? "growth" : "starter");
              setError(null);
            }}
            className="mt-1 block text-left text-[12.5px] text-ink-3 underline decoration-line underline-offset-[3px] hover:text-ink-2"
          >
            {otherPlanLine(plan, interval)}
          </button>
        )}
      </details>
      {error && (
        <p role="alert" className="m-0 mt-2 text-[12.5px] text-err-ink">
          {error}{" "}
          <Link className="underline" href="/checkout/cancelled">
            Manage open checkout
          </Link>
        </p>
      )}
    </section>
  );
}

/**
 * What "It costs too much" is answered with, under the offer
 * (components/onboarding/gate-question.tsx): what the price buys at this
 * site's pace, the yearly price, and the same trial button. It was a
 * thank-you and nothing else, with the yearly price folded away above it
 * (2026-12-11).
 */
export function PriceAnswer({
  interval,
  onInterval,
  plan = "starter",
  facts,
  returnTo = "/dashboard",
}: {
  interval: BillingInterval;
  onInterval: (next: BillingInterval) => void;
  plan?: SelfServePlan;
  facts: TrialOfferFacts;
  returnTo?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const other: BillingInterval = interval === "month" ? "year" : "month";
  return (
    <div role="status" className="rounded-[10px] border border-line bg-panel p-3">
      <p className="m-0 text-[12.5px] font-medium text-ink">Thank you. Here is what that price is for.</p>
      {priceAnswerLines(facts.weeklyPace, plan).map((line) => (
        <p key={line} className="m-0 mt-1.5 text-[12.5px] leading-[1.55] text-ink-2">
          {line}
        </p>
      ))}
      <div className="mt-2.5">
        <StartTrialButton
          plan={plan}
          interval={interval}
          returnTo={returnTo}
          onError={setError}
          surface="price_answer"
          label={`Start ${TRIAL_DAYS}-day trial${interval === "year" ? ", paid yearly" : ""}`}
          variant="default"
          className="w-full justify-center"
        />
      </div>
      <button
        type="button"
        onClick={() => {
          onInterval(other);
          setError(null);
        }}
        className="mt-2 block text-left text-[12.5px] text-ink-3 underline decoration-line underline-offset-[3px] hover:text-ink-2"
      >
        {otherIntervalLine(interval, plan)}
      </button>
      {error && (
        <p role="alert" className="m-0 mt-2 text-[12.5px] text-err-ink">
          {error}
        </p>
      )}
    </div>
  );
}
