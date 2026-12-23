import type { Metadata } from "next";
import { planSelectionUrl } from "@/lib/shopify/billing";
import { requireAuth } from "@/lib/auth/require-auth";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { PageHead, StatusPill, Icons, Button, Card } from "@/components/ui";
import {
  PLAN_LABELS,
  PLAN_PRICES,
  PLAN_YEARLY_PRICES,
  PLAN_TAGLINES,
  PLAN_FEATURES,
  PLAN_RUNGS,
  billingEnabled,
  soloOnSale,
  type PlanTier,
} from "@/lib/stripe";
import { getSimulation } from "@/lib/dev/simulation";
import { getOperatorPreview } from "@/lib/auth/preview";
import { getQuota } from "@/lib/billing/quota";
import { usageLine } from "@/lib/billing/usage-line";
import { PlanCards, type PlanCard } from "./plan-cards";
import { RetentionCard } from "./retention-card";
import { DunningCard } from "./dunning-card";
import { dunningInfo, trialStillRunning } from "@/lib/billing/dunning";
import { trialEndsLabel, trialThenLabel } from "@/lib/billing/trial";
import { SettingsTabs } from "../settings-tabs";
import { canManageBilling } from "@/lib/team/access";
import { priceForInterval } from "@/lib/billing/plan-interval";
import { readSubscriptionInterval } from "@/lib/billing/subscription-interval";

export const metadata: Metadata = { title: "Billing" };

const PLAN_CARDS: PlanCard[] = PLAN_RUNGS.map((tier) => ({
  tier,
  label: PLAN_LABELS[tier],
  monthly: PLAN_PRICES[tier],
  yearly: PLAN_YEARLY_PRICES[tier],
  tagline: PLAN_TAGLINES[tier],
  features: PLAN_FEATURES[tier],
}));

export default async function BillingPage(props: { searchParams?: Promise<{ return?: string; upgraded?: string }> }) {
  const returnTo = (await props.searchParams)?.return;
  const { accountId, user, role } = await requireAuth();
  const supabase = await createClient();
  // Editors and admins read this page; only the owner changes what it pays.
  const canManage = canManageBilling(role);

  // Independent reads. Each needs only the account and user requireAuth
  // just returned; none consumes another's result, and the plan and status
  // below are computed from them afterwards rather than between them. Awaited
  // one after the other they were as many round trips on the page people open
  // when they are about to pay.
  const [{ data: account, error: accountError }, { data: invoices }, simulation, preview, quota, { data: pausedRows }, { count: siteCount }] =
    await Promise.all([
      supabase
        .from("accounts")
        .select("plan, plan_status, current_period_end, stripe_customer_id, stripe_subscription_id, cancels_at, payment_failed_at, billing_provider, trial_ends_at")
        .eq("id", accountId)
        .single(),
      supabase
        .from("invoices")
        .select("number, period, articles, amount, status, pdf_url")
        .eq("account_id", accountId)
        .order("created_at", { ascending: false })
        .limit(12),
      // Dev-only: the simulator cookie can stand in for a plan the local DB
      // does not have, so each tier's billing view is checkable before Stripe
      // is even configured. Null everywhere outside development.
      getSimulation(),
      // The production preview overrides the same way the dev simulator does,
      // and takes precedence: if an operator asked to see the Managed screens,
      // showing them their real row instead answers a question they did not ask.
      getOperatorPreview(),
      getQuota(supabase, accountId, user.email ?? null),
      // The account pause writes the same date on every workspace; one row is
      // enough to know it is on. Rows paused by hand carry no date.
      supabase
        .from("workspaces")
        .select("paused_until")
        .eq("account_id", accountId)
        .eq("status", "paused")
        .not("paused_until", "is", null)
        .order("paused_until", { ascending: false })
        .limit(1),
      // How many sites there are, for the plan that covers one.
      supabase.from("workspaces").select("id", { count: "exact", head: true }).eq("account_id", accountId),
    ]);
  // The `?? "starter"` and `?? "inactive"` below are a sensible default for an
  // account with no row yet and a lie for an account whose row would not load:
  // a Managed customer was shown "Starter plan - inactive" and a ladder
  // inviting them to buy what they already pay for, on the one page whose job
  // is to state what they are paying for. A preview or simulation still
  // overrides, because those are deliberate.
  if (accountError && !preview?.plan && !simulation?.plan) {
    throw new Error(`could not read this account's plan (${accountError.message})`);
  }
  const pausedUntil = (pausedRows?.[0]?.paused_until as string | undefined) ?? null;

  // Monthly or yearly: the price the header states and the card that counts
  // as "your plan" both depend on it. Read from the subscription, after the
  // row has said there is one; a preview or simulation has none to read.
  const interval =
    preview?.plan || simulation?.plan ? null : await readSubscriptionInterval(account?.stripe_subscription_id as string | null | undefined);

  const plan = (preview?.plan ?? simulation?.plan ?? account?.plan ?? "starter") as PlanTier;
  // The preview overrides the plan, so it has to override the status with it.
  // Reading the real row here produced "Managed plan · inactive" beside a card
  // badged "Your plan" - two contradictory answers to the same question, on
  // the screen whose whole job is to state what you are paying for.
  const status = preview?.plan ? "active" : (account?.plan_status ?? "inactive");

  // A failing renewal is its own state, not "no plan": the tier is still the
  // one being paid for and the fix is the card. The ladder is replaced by
  // the one action that helps, because "Choose Managed" to a Managed
  // customer opened a second Checkout and a second subscription.
  const dunning = preview?.plan || simulation?.plan ? null : dunningInfo(account ?? {});

  const isActive =
    Boolean(preview?.plan) ||
    Boolean(simulation?.plan) ||
    status === "active" ||
    // A trial past its end is a webhook that never arrived, not a plan
    // (lib/billing/dunning.ts), and the page says what the gates do.
    (status === "trialing" && trialStillRunning(account ?? {}));
  // A self-hosted install runs with billing off (no STRIPE_SECRET_KEY): there
  // is no plan to buy and no bill. This page used to say "No plan" and offer
  // Choose Managed / Choose Agency, and every one of those clicks failed at
  // checkout because the install has no Stripe prices. A preview or a
  // simulation still shows the hosted screens, on purpose. An operator
  // (ADMIN_EMAILS) is answered "operator" before "self-host" by getQuota, so
  // billing being off is read directly too: the operator of a self-hosted
  // install is the one person most likely to open this page.
  const selfHosted =
    (quota.reason === "self-host" || !billingEnabled) && !preview?.plan && !simulation?.plan;
  // Owner only, like every other change to what the account pays, and only
  // when there is a subscription to pause or end.
  const showRetention = canManage && isActive && Boolean(account?.stripe_subscription_id);
  // A failing renewal still has a subscription the owner may want to end, and
  // the dunning card offers only the card update. Cancel is shown under it,
  // with no pause and no offer; it ends the plan at once (cancelPlan).
  const showPastDueCancel =
    canManage && Boolean(dunning) && Boolean(account?.stripe_subscription_id) && account?.billing_provider !== "shopify";
  const euros = (n: number | string | null) =>
    new Intl.NumberFormat("en-IE", {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: 2,
    }).format(Number(n ?? 0));

  // Solo is a card where it is sold, and for whoever is on it.
  const cards = PLAN_CARDS.filter((card) => card.tier !== "solo" || soloOnSale() || (isActive && plan === "solo"));

  const usage = usageLine(quota);

  const renews = account?.current_period_end
    ? new Date(account.current_period_end).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

  return (
    <>
      <PageHead
        title="Billing"
        subtitle={
          <>
            <StatusPill
              status={dunning ? "error" : isActive || selfHosted ? "on" : "setup"}
              label={
                dunning
                  ? `${PLAN_LABELS[plan]} plan · payment failed`
                  : isActive
                    ? `${PLAN_LABELS[plan]} plan · ${quota.trial ? "trial" : status}`
                    : selfHosted
                      ? "Self-hosted · no plan needed"
                      : "No plan"
              }
            />
            {(isActive || dunning) && (
              <span>
                {/* A trial has not renewed anything and has charged nothing:
                    say when it ends and what the card pays then. */}
                {quota.trial && !dunning
                  ? trialThenLabel(quota.trial, priceForInterval({ monthly: PLAN_PRICES[plan], yearly: PLAN_YEARLY_PRICES[plan] }, interval, { sales: plan === "scale" }))
                  : <>
                      {priceForInterval({ monthly: PLAN_PRICES[plan], yearly: PLAN_YEARLY_PRICES[plan] }, interval, { sales: plan === "scale" })}
                      {renews ? ` · renews ${renews}` : ""}
                    </>}
              </span>
            )}
          </>
        }
      />

      <SettingsTabs />

      {/* Capped. These cards hold one line of copy and a row of buttons;
          left unbounded they stretch to the whole window, so on a wide
          display the plan sentence sits hard left and its buttons hard
          right with a thousand pixels of nothing between them, and the card
          reads as empty rather than as a sentence and its controls. 1140px
          is the width this page already had on a 1440 screen. */}
      <div className="flex-1 overflow-y-auto px-8 py-6 scroll">
        <div className="max-w-[1140px] space-y-6">
          <Card title="Usage this month">
            <div className="flex items-center justify-between gap-5 flex-wrap">
              {/* Copy derived from the same Quota the generation gate reads,
                  in lib/billing/usage-line.ts, so this card cannot tell
                  someone to subscribe before anything is actually blocked. */}
              <div className="text-[13px] text-ink-2">
                <span className="font-mono font-semibold text-ink">{usage.figure}</span>{" "}
                {usage.sentence}
              </div>
              {usage.fraction !== null && (
                <div className="w-[220px] h-1.5 rounded-full bg-panel-2 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${usage.exhausted ? "bg-err" : "bg-accent"}`}
                    style={{ width: `${usage.fraction * 100}%` }}
                  />
                </div>
              )}
            </div>
          </Card>

          {account?.billing_provider === "shopify" ? (
            <Card title="Your plan">
              <ShopifyBilledNote accountId={accountId} planLabel={isActive ? PLAN_LABELS[plan] : null} />
            </Card>
          ) : dunning ? (
            <Card title="Your plan" flush>
              <DunningCard planLabel={PLAN_LABELS[plan]} dunning={dunning} canManage={canManage} />
            </Card>
          ) : selfHosted ? (
            <Card title="Your plan">
              <p className="text-[13px] text-ink-2">
                This install is self-hosted, with billing turned off. There is no plan to choose and
                nothing is charged here. Your own accounts with the model and data providers (Anthropic,
                DataForSEO and any others you set up) bill you directly for what it uses.
              </p>
            </Card>
          ) : (
          <Card title={isActive ? "Your plan" : "Choose a plan"} flush>
            <div className="p-[18px]">
              <PlanCards
                plans={cards}
                siteCount={siteCount ?? 0}
                /* Null unless something is actually being paid for: `plan`
                   defaults to "starter" on an empty row, and this page has
                   already once presented that default as a purchase. */
                currentTier={isActive ? plan : null}
                currentInterval={isActive ? interval : null}
                isActive={isActive}
                hasCustomer={!!account?.stripe_customer_id}
                hasSubscription={!!account?.stripe_subscription_id}
                returnTo={returnTo}
                canManage={canManage}
                cancelHandledBelow={showRetention}
                trialEligible={Boolean(quota.trialEligible)}
                trialEndsLabel={quota.trial ? trialEndsLabel(quota.trial) : null}
              />
            </div>
          </Card>
          )}

          {/* Only when there is something to pause or end. Self-host and
              accounts without a subscription have no billing to stop, and a
              pause control over nothing would be theatre. Owner only, like
              every other change to what the account pays. */}
          {showRetention && (
            <RetentionCard
              pausedUntil={pausedUntil}
              cancelsAt={account?.cancels_at ?? null}
              // During a trial the period that ends is the trial, and its end
              // is the date the cancel copy has to give. `trial_ends_at` is
              // stamped from `sub.trial_end` on every subscription event;
              // `current_period_end` depends on where the API version puts
              // the period end, and a card that read it could say "the end of
              // the current billing period" with no date on a trial cancel.
              periodEnd={quota.trial?.endsAt ?? account?.current_period_end ?? null}
              trialing={Boolean(quota.trial)}
            />
          )}

          {showPastDueCancel && (
            <RetentionCard
              pausedUntil={null}
              cancelsAt={account?.cancels_at ?? null}
              periodEnd={account?.current_period_end ?? null}
              pastDue
            />
          )}

          {!selfHosted && (
          <Card title="Recent invoices" flush className="scroll-mt-6" id="invoices">
            {invoices && invoices.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] border-collapse text-[13px]">
                  <thead>
                    <tr>
                      {["Invoice", "Period", "Articles", "Amount", "Status", ""].map((h) => (
                        <th
                          key={h}
                          className={`font-medium text-[11px] text-ink-3 uppercase tracking-[0.06em] px-3.5 py-2.5 border-b border-line bg-panel ${
                            ["Articles", "Amount"].includes(h) ? "text-right" : "text-left"
                          }`}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.number} className="hover:[&>td]:bg-panel">
                        <td className="px-3.5 py-3 border-b border-line-soft font-mono text-xs">{inv.number}</td>
                        <td className="px-3.5 py-3 border-b border-line-soft">{inv.period}</td>
                        <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2 tabular-nums">{inv.articles}</td>
                        <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2 tabular-nums">{euros(inv.amount)}</td>
                        <td className="px-3.5 py-3 border-b border-line-soft">
                          <StatusPill status="on" label={inv.status ?? "—"} />
                        </td>
                        <td className="px-3.5 py-3 border-b border-line-soft">
                          {inv.pdf_url ? (
                            <a href={inv.pdf_url} target="_blank" rel="noopener noreferrer">
                              <Button size="sm"><Icons.download size={13} />PDF</Button>
                            </a>
                          ) : (
                            <span className="text-ink-3">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              /* Nothing in this app writes the `invoices` table: the Stripe
                 webhook syncs subscription state and clears the dunning flag
                 on `invoice.paid`, but it stores no invoice row. The old
                 empty state said they would appear after the first payment,
                 which on the payment screen is the worst place to be wrong.
                 Until an invoice sync exists, this points at the one place
                 the invoices really are. */
              <div className="text-[13px] text-ink-3 p-[18px]">
                {account?.stripe_customer_id ? (
                  // The "Invoices and billing" button is owner-only, so an
                  // editor reading this was told to press something that is
                  // not on their screen.
                  canManage ? (
                    <>
                      Invoices and receipts live in the Stripe billing portal — open it with
                      &ldquo;Invoices and billing&rdquo; above. They are not mirrored here.
                    </>
                  ) : (
                    <>
                      Invoices and receipts live in the Stripe billing portal, which only the
                      account owner can open. They are not mirrored here.
                    </>
                  )
                ) : (
                  <>
                    Nothing has been billed yet. Once you are on a plan, invoices and receipts
                    live in the Stripe billing portal rather than on this page.
                  </>
                )}
              </div>
            )}
          </Card>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * An account a Shopify store installed: Shopify bills it (App Store rule),
 * so the plan is changed or cancelled in the Shopify admin, never here. The
 * Stripe ladder would have sold it a second subscription.
 */
async function ShopifyBilledNote({ accountId, planLabel }: { accountId: string; planLabel: string | null }) {
  const { data } = await createServiceClient()
    .from("shopify_installations")
    .select("shop_domain")
    .eq("account_id", accountId)
    .is("uninstalled_at", null)
    .limit(1)
    .maybeSingle();
  const url = data?.shop_domain ? planSelectionUrl(data.shop_domain as string) : null;
  return (
    <div className="space-y-2 text-[13px] text-ink-2">
      <p>
        {planLabel ? `${planLabel}, billed` : "This account is billed"} through Shopify, on your store&apos;s
        Shopify invoice. Change or cancel the plan from your Shopify admin.
      </p>
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-[3px]">
          Manage the plan in Shopify
        </a>
      )}
    </div>
  );
}
