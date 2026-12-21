import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHead, Card, StatStrip } from "@/components/ui";
import { createServiceClient } from "@/lib/supabase/server";
import { getOperator, isAdminEmail } from "@/lib/auth/admin";
import { readAllPages, type PageResult } from "@/lib/supabase/read-all";
import { STEP_EVENT_SOURCE } from "@/lib/onboarding/step-names";
import { CANCEL_REASONS } from "@/lib/billing/cancellation";
import { PLAN_LABELS } from "@/lib/stripe";
import { plural } from "@/lib/utils";
import { listAllUsers } from "@/lib/admin/funnel-data";
import { isInternalEmail } from "@/lib/admin/funnel";
import {
  PLAN_TIERS,
  cancellationReasonRows,
  countSince,
  offerRows,
  planName,
  planRows,
  trialsEnding,
  type BillingAccount,
  type CancellationRow,
  type OfferRow,
} from "@/lib/admin/billing";
import { AdminTabs } from "../admin-tabs";
import { Table } from "../table";

export const metadata: Metadata = { title: "Billing" };

/**
 * Who is on a plan, who is leaving and why, and whose charge failed.
 *
 * Counts of rows the product already writes (lib/admin/billing.ts): the plan
 * Stripe's webhook mirrors onto the account, the reason picked in the cancel
 * dialog, the win-back offer's answer, and the failed-charge event. No
 * amounts: what was charged is Stripe's to say and is not stored here. Our
 * own accounts are left out, as on the Funnel page.
 *
 * Gated and read like every Operations pane: `getOperator`, then the service
 * client.
 */

/** Outside the component so the clock read is not part of render. */
function clock(): Date {
  return new Date();
}

const pct = (share: number | null) => (share === null ? "—" : `${Math.round(share * 100)}%`);
const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const reasonLabel = (id: string) => CANCEL_REASONS.find((r) => r.id === id)?.label ?? id;

type MemberRow = { user_id: string; account_id: string; role: string };
type EventRow = { account_id: string | null; message: string | null; created_at: string };

export default async function AdminBillingPage() {
  const operator = await getOperator();
  if (!operator) notFound();

  const admin = createServiceClient();
  const now = clock();
  const since30 = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  // Every row, not the first thousand (lib/supabase/read-all.ts).
  const all = <T,>(table: string, columns: string, key = "id") =>
    readAllPages<T>(table, (from, to, count) =>
      admin.from(table).select(columns, { count }).order(key).range(from, to) as unknown as PromiseLike<PageResult<T>>,
    );
  const eventRows = "id, account_id, message, created_at";
  const failedCharges = readAllPages<EventRow>("system_events", (from, to, count) =>
    admin.from("system_events").select(eventRows, { count }).eq("source", "billing.payment_failed").order("id").range(from, to) as unknown as PromiseLike<PageResult<EventRow>>,
  );
  const firstPaymentSteps = readAllPages<EventRow>("system_events", (from, to, count) =>
    admin.from("system_events").select(eventRows, { count }).eq("source", STEP_EVENT_SOURCE).eq("context->>step", "first_payment").order("id").range(from, to) as unknown as PromiseLike<PageResult<EventRow>>,
  );

  const [users, members, everyAccount, feedback, offers, failed, firstPayments] = await Promise.all([
    listAllUsers(admin),
    all<MemberRow>("account_members", "id, user_id, account_id, role"),
    all<BillingAccount>("accounts", "id, name, plan, plan_status, trial_ends_at, cancels_at, payment_failed_at"),
    all<CancellationRow>("cancellation_feedback", "id, account_id, reason, detail, plan, created_at"),
    all<OfferRow & { account_id: string }>("retention_offers", "account_id, kind, outcome", "account_id"),
    failedCharges,
    firstPaymentSteps,
  ]);

  // Customers' accounts only: an account whose owner is one of us is ours.
  const emailOf = new Map(users.map((u) => [u.id, u.email ?? null]));
  const ours = new Set(
    members
      .filter((m) => m.role === "owner")
      .filter((m) => isAdminEmail(emailOf.get(m.user_id)) || isInternalEmail(emailOf.get(m.user_id)))
      .map((m) => m.account_id),
  );
  const theirs = <T extends { account_id?: string | null }>(rows: T[]) => rows.filter((r) => !r.account_id || !ours.has(r.account_id));
  const accounts = everyAccount.filter((a) => !ours.has(a.id));
  const nameOf = new Map(accounts.map((a) => [a.id, a.name]));
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const plans = planRows(accounts);
  const standingOf = Object.fromEntries(plans.map((r) => [r.standing, r.total]));
  const trials = trialsEnding(accounts, now);
  const cancellations = theirs(feedback).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const failures = theirs(failed).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const payments = theirs(firstPayments);

  return (
    <>
      <PageHead title="Operations" subtitle={<span>{plural(accounts.length, "customer account")} · plans as Stripe last reported them</span>} />

      <AdminTabs />

      <StatStrip
        stats={[
          { label: "In trial", value: standingOf.trialing, delta: `${trials.filter((t) => t.daysLeft <= 2).length} ending within 2 days` },
          { label: "Paying", value: standingOf.active, delta: `${countSince(payments.map((p) => p.created_at), since30)} first payments in 30 days` },
          { label: "Charge failing", value: standingOf.past_due, delta: `${countSince(failures.map((f) => f.created_at), since30)} failed charges in 30 days` },
          { label: "Cancellations", value: new Set(cancellations.map((c) => c.account_id)).size, delta: `${countSince(cancellations.map((c) => c.created_at), since30)} asked in 30 days` },
        ]}
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll flex flex-col gap-5">
        <Card
          className="shrink-0"
          title="Plans"
          meta="Every customer account sits in one row. Amounts are not shown: what was charged is Stripe's to say, and nothing here stores it."
          flush
        >
          <Table
            head={["Standing", ...PLAN_TIERS.map((tier) => PLAN_LABELS[tier]), "Accounts"]}
            rows={plans.map((r) => [r.label, ...PLAN_TIERS.map((tier) => (r.standing === "none" ? "—" : r.byPlan[tier])), r.total])}
          />
        </Card>

        <Card className="shrink-0" title="Trials running" meta="Soonest to end first. “Leaving” means the account already asked to cancel before the first charge." flush>
          <Table
            head={["Account", "Plan", "Trial ends", "Days left", "Leaving"]}
            empty="No trial is running."
            rows={trials.map((t) => [t.name ?? t.id, planName(t.plan), date(t.endsAt), t.daysLeft, t.leaving ? "Yes" : "—"])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="Why accounts cancel"
          meta="The reason picked in the cancel dialog, all time. An account that asked twice counts once, under its latest pick. The reason is written before Stripe is asked, so a row is a request to cancel, not proof the plan ended."
          flush
        >
          <Table
            head={["Reason", "Accounts", "Share"]}
            rows={cancellationReasonRows(cancellations).map((r) => [r.label, r.accounts, pct(r.share)])}
          />
        </Card>

        <Card className="shrink-0" title="Win-back offer" meta="The one offer an account is shown in the cancel dialog, and whether it took it." flush>
          <Table
            head={["Offer", "Shown", "Taken", "Share taken"]}
            rows={offerRows(theirs(offers)).map((r) => [r.label, r.shown, r.accepted, pct(r.share)])}
          />
        </Card>

        <Card className="shrink-0" title="Latest cancellations" meta="Newest first, the last 50, with what they wrote." flush>
          <Table
            head={["When", "Account", "Plan then", "Reason", "In their words", "Plan now"]}
            empty="Nobody has asked to cancel."
            rows={cancellations.slice(0, 50).map((c) => {
              const current = accountById.get(c.account_id);
              return [
                date(c.created_at),
                nameOf.get(c.account_id) ?? c.account_id,
                planName(c.plan),
                reasonLabel(c.reason),
                <span key="d" className="font-sans text-[12.5px] text-ink-2">
                  {c.detail?.trim() || "—"}
                </span>,
                current ? `${planName(current.plan)}${current.plan_status ? ` · ${current.plan_status}` : ""}` : "—",
              ];
            })}
          />
        </Card>

        <Card className="shrink-0" title="Failed charges" meta="Newest first, the last 50. Recorded since 12 Dec 2026; a failure before that left no event." flush>
          <Table
            head={["When", "Account", "What happened"]}
            empty="No charge has failed."
            rows={failures.slice(0, 50).map((f) => [date(f.created_at), (f.account_id && nameOf.get(f.account_id)) ?? f.account_id ?? "—", f.message ?? "—"])}
          />
        </Card>
      </div>
    </>
  );
}
