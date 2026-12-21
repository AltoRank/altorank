import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHead, Card, StatStrip } from "@/components/ui";
import { createServiceClient } from "@/lib/supabase/server";
import { getOperator } from "@/lib/auth/admin";
import { ATTRIBUTION_SOURCES, attributionLabel, isAttributionSource } from "@/lib/attribution";
import { GATE_REASON_LABELS } from "@/lib/onboarding/gate-answer";
import { SIGNUP_DEVICES } from "@/lib/auth/signup-client";
import type { SetupEnding } from "@/lib/onboarding/setup-retry";
import { cn, plural } from "@/lib/utils";
import { readJourneys } from "@/lib/admin/funnel-data";
import {
  ACQUISITION_NONE,
  FUNNEL_STAGES,
  acquisitionRows,
  activationCounts,
  checkoutRows,
  depthRows,
  endingRows,
  firstUseRows,
  funnelRows,
  gateAnswerRows,
  returnRows,
  runOutcomeRows,
  signupsByDay,
  spanLabel,
  spanRows,
  type AcquisitionDimension,
  type AcquisitionRow,
  type Journey,
} from "@/lib/admin/funnel";
import { AdminTabs } from "../admin-tabs";
import { Table } from "../table";

export const metadata: Metadata = { title: "Funnel" };

/**
 * Who signed up, where from, and where each of them stopped.
 *
 * The same reads the signup export script made by hand, kept on a page: one
 * journey per account owner (lib/admin/funnel.ts), counted per stage, per
 * source and per landing page. Our own addresses and invited teammates are
 * left out, so the numbers are customers'.
 *
 * Gated and read like every Operations pane: `getOperator`, then the service
 * client. Every figure is a count of rows; a stage nobody reached reads 0.
 */

const WINDOWS = [
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
] as const;
type WindowKey = (typeof WINDOWS)[number]["key"];

/** Outside the component so the clock read is not part of render. */
function clock(): Date {
  return new Date();
}

const pct = (share: number | null) => (share === null ? "—" : `${Math.round(share * 100)}%`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function SignupBars({ days }: { days: Array<{ day: string; n: number }> }) {
  const max = Math.max(1, ...days.map((d) => d.n));
  return (
    <div className="flex h-[88px] items-end gap-[3px]" role="img" aria-label={`Signups per day, ${days.length} days`}>
      {days.map((d) => (
        <div key={d.day} className="flex h-full flex-1 flex-col justify-end" title={`${day(d.day)}: ${plural(d.n, "signup")}`}>
          <div
            className={cn("w-full rounded-[2px]", d.n ? "bg-ink" : "bg-line")}
            style={{ height: d.n ? `${Math.max(8, (d.n / max) * 100)}%` : "2px" }}
          />
        </div>
      ))}
    </div>
  );
}

function AcquisitionTable({ rows, first, label }: { rows: AcquisitionRow[]; first: string; label?: (value: string) => string }) {
  return (
    <Table
      head={[first, "Signups", "Draft", "Gate or preview", "Used draft", "Trial click", "Trial", "Paying", "Signup → trial"]}
      empty="No signups in this window."
      rows={rows.map((r) => [
        <span key="v" className="font-sans text-[13px] text-ink">
          {label ? label(r.value) : r.value}
        </span>,
        r.signups,
        r.drafts,
        r.gate,
        r.used,
        r.trialClicks,
        r.trials,
        r.paid,
        pct(r.signups ? r.trials / r.signups : null),
      ])}
    />
  );
}

const DIMENSIONS: Array<{ key: AcquisitionDimension; title: string; first: string; meta: string }> = [
  { key: "source", title: "By source", first: "Source", meta: "The campaign on the signup link, else the site that sent them, else the page." },
  { key: "page", title: "By landing page", first: "Page", meta: "The first page of the visit, else the page signup was clicked on." },
  { key: "declared", title: "By their own answer", first: "How they heard", meta: "What the account picked when asked how it heard of us." },
];

const declaredLabel = (value: string) => (isAttributionSource(value) ? attributionLabel(value) : value);

/**
 * The cuts a signup's own facts allow, one at a time (`?cut=`): six more
 * tables on one page would bury the three above. `known` values are listed at
 * 0 too.
 */
const languageName = new Intl.DisplayNames(["en"], { type: "language" });
const languageLabel = (value: string) => {
  if (Object.values(ACQUISITION_NONE).includes(value)) return value;
  try {
    return `${languageName.of(value) ?? value} (${value})`;
  } catch {
    return value;
  }
};
const CUTS: Array<{ key: Exclude<AcquisitionDimension, "source" | "page" | "declared">; label: string; first: string; meta: string; known?: readonly string[]; show?: (value: string) => string }> = [
  { key: "tool", label: "Free tool", first: "Tool used", meta: "The free tools run in the visit that signed up. A visit that ran two counts under each, so the rows can add up to more than the signups." },
  { key: "campaign", label: "Campaign", first: "Campaign", meta: "utm_campaign on the signup link." },
  { key: "device", label: "Device", first: "Device", meta: "Phone, tablet or desktop, and the app whose own browser opened the page, read from the browser at signup. Recorded for signups from the day this shipped; an iPad on desktop Safari reads as desktop.", known: SIGNUP_DEVICES },
  { key: "language", label: "Browser language", first: "Language", meta: "The first language the browser asks for, region dropped. Recorded for signups from the day this shipped.", show: languageLabel },
  { key: "platform", label: "Site platform", first: "Platform", meta: "What the first site was detected to run on." },
  { key: "siteLanguage", label: "Site language", first: "Language", meta: "The language the first site is written in, as setup read it.", show: languageLabel },
];
type CutKey = (typeof CUTS)[number]["key"];

/** What the setup screen's last ending said, in an operator's words (lib/onboarding/setup-retry.ts). */
const ENDING_LABEL: Record<SetupEnding, string> = {
  article: "An article to read",
  writing: "Still being written",
  "provider-down": "A provider did not answer; retried overnight",
  recovering: "Fell short; retried overnight",
  retry: "Fell short; offered “Run setup again”",
  "first-failed": "The one article failed on our side",
  "nothing-planned": "Nothing on the site cleared the bar",
  "no-article": "Ended some other way with no article",
  proposal: "A topic proposed, with “Write this”",
  "owner-question": "Asked the owner what the site sells",
};

const days = (n: number | null) => (n === null ? "—" : n < 1 ? "< 1 d" : `${Math.round(n)} d`);

export default async function AdminFunnelPage({ searchParams }: { searchParams: Promise<{ window?: string; cut?: string }> }) {
  const operator = await getOperator();
  if (!operator) notFound();

  const { window: asked, cut: askedCut } = await searchParams;
  const win = WINDOWS.find((w) => w.key === asked) ?? WINDOWS[0];
  const cut = CUTS.find((c) => c.key === askedCut) ?? CUTS[0];
  const href = (to: { window?: WindowKey; cut?: CutKey }) => {
    const w = to.window ?? win.key;
    const c = to.cut ?? cut.key;
    const query = [w === "30" ? null : `window=${w}`, c === CUTS[0].key ? null : `cut=${c}`].filter(Boolean).join("&");
    return query ? `/admin/funnel?${query}` : "/admin/funnel";
  };
  const now = clock();
  const since = win.days ? new Date(now.getTime() - win.days * 86_400_000).toISOString() : null;

  const everyone = await readJourneys(createServiceClient());
  const cohort: Journey[] = since ? everyone.filter((j) => j.createdAt >= since) : everyone;

  const funnel = funnelRows(cohort);
  const activation = activationCounts(cohort, now);
  const attempts = cohort.filter((j) => j.firstRun !== null);
  const stage = Object.fromEntries(funnel.map((r) => [r.key, r]));
  const outcomes = runOutcomeRows(cohort);
  const labelOf = Object.fromEntries(FUNNEL_STAGES.map((s) => [s.key, s.label]));
  const lastSignup = everyone[0]?.createdAt ?? null;
  const quietDays = lastSignup ? Math.floor((now.getTime() - new Date(lastSignup).getTime()) / 86_400_000) : null;

  return (
    <>
      <PageHead
        title="Operations"
        subtitle={
          <span>
            {plural(cohort.length, "signup")} · {win.label.toLowerCase()}
            {quietDays !== null && quietDays >= 3 ? ` · none for ${quietDays} days` : ""}
          </span>
        }
        actions={
          <div className="flex items-center gap-1">
            {WINDOWS.map((w) => (
              <Link
                key={w.key}
                href={href({ window: w.key })}
                className={cn(
                  "rounded-[7px] px-2.5 py-1.5 text-[12.5px]",
                  w.key === win.key ? "bg-panel-2 font-medium text-ink" : "text-ink-3 hover:text-ink",
                )}
              >
                {w.label}
              </Link>
            ))}
          </div>
        }
      />

      <AdminTabs />

      <StatStrip
        stats={[
          { label: "Signups", value: cohort.length, delta: lastSignup ? `last on ${day(lastSignup)}` : "none yet" },
          { label: "Draft written", value: stage.draft_written.reached, delta: `${pct(stage.draft_written.ofCohort)} of signups` },
          { label: "Used the draft", value: stage.draft_used.reached, delta: `${pct(stage.draft_used.ofWithin)} of drafts written` },
          { label: "Clicked start trial", value: stage.trial_clicked.reached, delta: `${pct(stage.trial_clicked.ofCohort)} of signups` },
          { label: "Trials", value: stage.trial_started.reached, delta: `${stage.paid.reached} paying` },
        ]}
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll flex flex-col gap-5">
        <Card className="shrink-0" title="Signups per day" meta={`Customers only, UTC days, the last ${win.days ?? 90} days.`}>
          <SignupBars days={signupsByDay(everyone, win.days ?? 90, now)} />
        </Card>

        <Card
          className="shrink-0"
          title="Funnel"
          meta="Each stage counts the accounts with that stage's own record. A share of an earlier stage is printed only where every account at this stage must have passed that one; the gate, the preview, the offer and the trial have more than one way in, so they show a share of signups alone. “Stopped here” is the last stage an account reached, so that column adds up to the signups."
          flush
        >
          <Table
            head={["Stage", "Reached", "Of signups", "Of the stage it follows", "Stopped here", "Median time from signup", "9 in 10 within", ""]}
            rows={funnel.map((r) => [
              <span key="s" className="font-sans text-[13px] font-medium text-ink">
                {r.label}
                {r.biggestDrop ? (
                  <span className="ml-2 rounded-[5px] bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-ink-2" title="Of the stages contained in an earlier one, this lost the most accounts.">
                    biggest drop
                  </span>
                ) : null}
              </span>,
              r.reached,
              pct(r.ofCohort),
              r.within === null ? "—" : `${pct(r.ofWithin)} of ${labelOf[r.within].toLowerCase()}`,
              r.stoppedHere || "—",
              spanLabel(r.medianMinutes),
              spanLabel(r.p90Minutes),
              <span key="bar" className="block h-[6px] w-[160px] rounded-full bg-line" aria-hidden>
                <span className="block h-full rounded-full bg-ink" style={{ width: `${Math.round(r.ofCohort * 100)}%` }} />
              </span>,
            ])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="Time between steps"
          meta="Among accounts with both ends recorded, in that order. A trial or a payment known only from the plan on the account has no time of its own and is left out."
          flush
        >
          <Table
            head={["From → to", "Accounts", "Median", "9 in 10 within"]}
            rows={spanRows(cohort).map((r) => [r.label, r.accounts, spanLabel(r.medianMinutes), spanLabel(r.p90Minutes)])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="Came back another day"
          meta="Signups at least two days old. A return is something a person did in the app on a later UTC day than they signed up: a screen opened, a draft opened or copied, the gate shown again. Work the server did by itself (a run, an overnight retry, a webhook) is not one. A visit that left no step is not seen."
          flush
        >
          <Table
            head={["Group", "Signups", "Came back", "Share", "Median time to the first return"]}
            rows={returnRows(cohort, now).map((r) => [r.group, r.eligible, r.returned, pct(r.share), days(r.medianDaysToReturn)])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="How much each account did"
          meta="Every signup in the window sits in one bucket of each row."
          flush
        >
          <Table
            head={["Measure", "Accounts in each bucket"]}
            rows={depthRows(cohort).map((r) => [
              r.measure,
              <span key="b" className="flex flex-wrap gap-x-4 gap-y-1 font-sans text-[13px]">
                {r.buckets.map((b) => (
                  <span key={b.label} className={b.n ? "text-ink" : "text-ink-3"}>
                    {b.label}: <span className="font-mono">{b.n}</span>
                  </span>
                ))}
              </span>,
            ])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="Where setup left them"
          meta="The last ending the setup screen showed each account, for accounts that reached one. Recorded since the ending had an event; earlier signups have none."
          flush
        >
          <Table
            head={["Last ending shown", "Accounts", "Have a draft", "Used the draft", "Clicked start trial"]}
            rows={endingRows(cohort).map((r) => [ENDING_LABEL[r.ending], r.accounts, r.drafts, r.used, r.trialClicks])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="Why they did not start the trial"
          meta="The account's own pick, at the gate or from the follow-up email's link. The first answer is the one kept."
          flush
        >
          <Table
            head={["Their answer", "Accounts", "At the gate", "From the email"]}
            rows={gateAnswerRows(cohort).map((r) => [GATE_REASON_LABELS[r.reason], r.accounts, r.atGate, r.byEmail])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="First thing they chose"
          meta="The first act an account took on a draft we wrote, at any time since signup: one row per account. Opening the editor is not counted, since the setup screen leads there. Edits are recorded in the preview only."
          flush
        >
          <Table
            head={["First act", "Accounts", "Of drafts written", "Median time from the draft"]}
            rows={firstUseRows(cohort).map((r) => [
              r.label,
              r.accounts,
              pct(stage.draft_written.reached ? r.accounts / stage.draft_written.reached : null),
              spanLabel(r.medianMinutesFromDraft),
            ])}
          />
        </Card>

        <Card
          className="shrink-0"
          title="First attempt and recovery"
          meta="First recorded run per owner. A recovery means a later run linked a draft. Offer visible means at least half the price box entered the viewport."
          flush
        >
          <Table
            head={["First attempt", "Signups", "Offer visible", "Trial clicked"]}
            rows={([["wrote", "Draft on first run"], ["recovered", "Draft on later run"], ["missed", "No draft linked"], ["running", "First run in progress"]] as const).map(([key, label]) => {
              const group = attempts.filter((j) => j.firstRun === key);
              return [label, group.length, group.filter((j) => j.at.offer_seen).length, group.filter((j) => j.at.trial_clicked).length];
            })}
          />
        </Card>
        <Card
          className="shrink-0"
          title="Stripe checkout attempts"
          meta="Distinct sessions first recorded within seven days of signup. A handoff means a redirect began or the form mounted. Outcomes can overlap. A plan change can expire a session."
          flush
        >
          <Table
            head={["Checkout", "Ready", "Handoff", "Closed in app", "Failed after setup", "Completed", "Expired"]}
            empty="No session starts recorded for these signups."
            rows={checkoutRows(cohort).map((r) => [
              r.ui === "hosted" ? "Hosted" : "Embedded", r.ready, r.handoff,
              r.ui === "embedded" ? r.closed : "—", r.failed, r.completed, r.expired,
            ])}
          />
        </Card>
        <Card
          className="shrink-0"
          title="First day of trial"
          meta="Signups at least eight days old. Confirmed trial within seven days, then actions in its first 24 hours across the account. Actions can overlap."
          flush
        >
          <Table
            head={["Eligible signups", "Confirmed trials", "Opened editor", "Copied", "Approved", "Copied or approved", "Of eligible signups"]}
            rows={[[activation.mature, activation.trials, activation.opened, activation.copied, activation.approved, activation.used, pct(activation.mature ? activation.used / activation.mature : null)]]}
          />
        </Card>
        <Card
          className="shrink-0"
          title="Why a first look wrote nothing"
          meta="The run's own reason, for accounts that still have no draft. Numbers are folded so one cause reads as one row."
          flush
        >
          <Table
            head={["Reason", "Accounts", "Sites"]}
            empty="Every account that ran a first look has a draft."
            rows={outcomes.map((o) => [
              <span key="r" className="font-sans text-[13px] text-ink">
                {o.reason}
              </span>,
              o.users,
              <span key="s" className="font-sans text-[12.5px]" title={o.sites.join(", ")}>
                {o.sites.slice(0, 4).join(", ")}
                {o.sites.length > 4 ? ` +${o.sites.length - 4}` : ""}
              </span>,
            ])}
          />
        </Card>

        {DIMENSIONS.map((d) => (
          <Card key={d.key} className="shrink-0" title={d.title} meta={d.meta} flush>
            <AcquisitionTable
              rows={acquisitionRows(cohort, d.key, d.key === "declared" ? ATTRIBUTION_SOURCES.map((s) => s.id) : [])}
              first={d.first}
              label={d.key === "declared" ? declaredLabel : undefined}
            />
          </Card>
        ))}

        <Card
          className="shrink-0"
          title={`By ${cut.label.toLowerCase()}`}
          meta={cut.meta}
          id="cut"
          flush
        >
          <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
            {CUTS.map((c) => (
              <Link
                key={c.key}
                href={`${href({ cut: c.key })}#cut`}
                className={cn("rounded-[7px] px-2.5 py-1.5 text-[12.5px]", c.key === cut.key ? "bg-panel-2 font-medium text-ink" : "text-ink-3 hover:text-ink")}
              >
                {c.label}
              </Link>
            ))}
          </div>
          <AcquisitionTable rows={acquisitionRows(cohort, cut.key, cut.known ?? [])} first={cut.first} label={cut.show} />
        </Card>

        <Card className="shrink-0" title="Signups in this window" meta="Newest first. Open one for everything recorded about it." flush>
          <Table
            head={["Site", "Source", "Signed up", "Got as far as", "If no draft, why"]}
            empty="No signups in this window."
            rows={cohort.slice(0, 100).map((j) => [
              <Link key="u" href={`/admin/users/${j.userId}`} className="font-medium text-ink underline-offset-2 hover:underline">
                {j.site ?? j.email ?? j.userId}
              </Link>,
              <span key="o" className="font-sans text-[13px]" title={j.origin.detail ?? undefined}>
                {j.origin.label}
              </span>,
              day(j.createdAt),
              <span key="f" className="font-sans text-[13px]">
                {labelOf[j.furthest]}
              </span>,
              <span key="w" className="font-sans text-[12.5px] text-ink-3">
                {j.runOutcome ? j.runOutcome.slice(0, 90) : "—"}
              </span>,
            ])}
          />
        </Card>
      </div>
    </>
  );
}
