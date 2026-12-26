"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status-pill";
import { TabRow } from "@/components/ui/tab-row";
import { Icons } from "@/components/ui/icons";
import { usePreviewTrial } from "@/components/billing/preview-trial";
import { cn, plural } from "@/lib/utils";
import {
  analyzeNow,
  cancelTask,
  dismissCandidate,
  generateBrief,
  saveBrief,
  scheduleCandidate,
} from "@/app/actions/refresh";
import { describeEvidence } from "@/lib/refresh/brief";
import { TechnicalIssues, type TechPageRow } from "./technical-issues";
import {
  OPPORTUNITY_LABELS,
  type Opportunity,
  type RefreshCandidate,
  type RefreshTask,
  type ReviewStatus,
} from "@/lib/refresh/types";

export type CandidateRow = RefreshCandidate & {
  title: string;
  /** `stale`: running for longer than any run lasts, so it was cut off (lib/refresh/tasks.ts). */
  task: (RefreshTask & { stale?: boolean }) | null;
};

export type ExecutionRow = {
  id: string;
  review_status: ReviewStatus;
  created_at: string;
  pushed_at: string | null;
  published_url: string | null;
  url: string;
  opportunity: Opportunity;
  title: string;
  changed: number;
  issues: number;
};

type Props = {
  workspaceId: string;
  gscConnected: boolean;
  cms: { connected: boolean; labels: string[]; updatable: boolean };
  refresh: { enabled: boolean; days: number[]; lastAnalyzedAt: string | null };
  candidates: CandidateRow[];
  executions: ExecutionRow[];
  /** The free, GSC-free half of this page. See `TechnicalIssues`. */
  tech: { pages: TechPageRow[]; pagesChecked: number; checkedAt: string | null };
};

const TABS: { id: "all" | ReviewStatus; label: string }[] = [
  { id: "all", label: "All" },
  { id: "awaiting_review", label: "Awaiting review" },
  { id: "pushed", label: "Pushed" },
  { id: "rejected", label: "Rejected" },
];

const REVIEW_PILL: Record<ReviewStatus, { status: string; label: string }> = {
  awaiting_review: { status: "review", label: "Awaiting review" },
  pushed: { status: "live", label: "Pushed" },
  rejected: { status: "error", label: "Rejected" },
};

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—";

/** A YYYY-MM-DD day, read at noon UTC so no timezone moves it to a neighbour. */
const fmtDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function OpportunityBadge({ opportunity }: { opportunity: Opportunity }) {
  const tone: Record<Opportunity, string> = {
    almost_there: "bg-accent-soft text-accent-ink",
    ctr_gap: "bg-warn-soft text-warn-ink",
    declining: "bg-err-soft text-err-ink",
    content_gap: "bg-panel-2 text-ink-2",
    thin: "bg-panel-2 text-ink-2",
  };
  return (
    <span className={cn("inline-flex px-[7px] py-px rounded-full text-[11px] font-medium whitespace-nowrap", tone[opportunity])}>
      {OPPORTUNITY_LABELS[opportunity]}
    </span>
  );
}

/**
 * One thing that is undone, what it costs, and the way to undo it.
 *
 * Deliberately the same object as a card in the Dashboard's Recommended
 * actions strip: same ground, same radius, same padding, a Button rather
 * than a bare underlined link. The two were the same idea drawn two ways -
 * `bg-panel` at `rounded-[9px]` here, `bg-bg` at `rounded-[10px]` there -
 * on two pages a person moves between in one session.
 */
function Blocker({ title, body, href, cta }: { title: string; body: string; href?: string; cta?: string }) {
  return (
    <div className="rounded-[10px] border border-line bg-bg px-4 py-3.5 flex flex-col gap-2">
      <div className="text-[13.5px] font-medium text-ink">{title}</div>
      <p className="text-[12.5px] text-ink-3 leading-[1.55] m-0 flex-1">{body}</p>
      {href && cta && (
        <div>
          <Link href={href}>
            <Button size="sm">{cta}</Button>
          </Link>
        </div>
      )}
    </div>
  );
}

export function ImprovementsView({ workspaceId, gscConnected, cms, refresh, candidates, executions, tech }: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<"all" | ReviewStatus>("all");
  const [analyzing, startAnalyze] = useTransition();
  const ask = usePreviewTrial();

  const visible = tab === "all" ? executions : executions.filter((e) => e.review_status === tab);
  const blockerCount =
    Number(!gscConnected) +
    Number(!cms.connected) +
    Number(cms.connected && !cms.updatable) +
    Number(!refresh.enabled);
  const count = (s: ReviewStatus) => executions.filter((e) => e.review_status === s).length;

  function runAnalyze() {
    startAnalyze(async () => {
      try {
        const res = await analyzeNow(workspaceId);
        if (!res.ok) {
          if (ask && res.trial) ask("check");
          else toast.error(res.error, { duration: 10_000 });
          return;
        }
        const r = res.result;
        if (r.reason === "gsc_not_connected") {
          toast.error("Search Console is not connected, so there is nothing to analyse.");
        } else {
          toast.success(
            `${plural(r.pages, "page")} checked: ${plural(r.created, "new candidate")}, ${r.refreshed} refreshed` +
              (r.retired ? `, ${r.retired} no longer flagged` : ""),
          );
          router.refresh();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Analysis failed");
      }
    });
  }

  return (
    <>
      <TabRow
        tabs={TABS.map((t) => ({ id: t.id, label: t.label, count: t.id === "all" ? executions.length : count(t.id) }))}
        activeTab={tab}
        onChange={(id) => setTab(id as typeof tab)}
        actions={
          <Button size="sm" onClick={runAnalyze} disabled={analyzing || !gscConnected} title={gscConnected ? undefined : "Connect Search Console first"}>
            <Icons.refresh size={13} />
            {analyzing ? "Analysing…" : "Analyze now"}
          </Button>
        }
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 scroll space-y-5">
        {/* The page used to open with "Review rewrites the system has produced
            for your existing articles. Approve the changes you like and push
            them to your CMS." - the title, the four tabs and the row actions
            below already say all three of those things. */}
        {blockerCount > 0 && (
          // Same column formula as the Recommended actions strip: as many
          // columns as there are cards, capped. `md:grid-cols-2` left the
          // third blocker alone on its own row at half width whenever three
          // things were undone at once, which is the common case on a site
          // nobody has connected anything to yet.
          <div
            className="grid gap-3 grid-cols-1 sm:grid-cols-[repeat(var(--cols),minmax(0,1fr))]"
            style={{ "--cols": Math.min(blockerCount, 3) } as React.CSSProperties}
          >
            {/* One sentence each, naming the consequence. Each of these was
                two or three: the second sentence in every one of them
                described a control that is visible on the rewrite it talks
                about, and the reader meets it there. What stays is why the
                list below is empty, which is the half nothing else says. */}
            {!gscConnected && (
              <Blocker
                title="Search Console is not connected"
                body="Candidates are read from impressions, clicks and positions, so nothing can be detected and Analyze now has nothing to read."
                href="/connect"
                cta="Connect Search Console"
              />
            )}
            {!cms.connected && (
              <Blocker
                title="Publishing is not set up yet"
                body="Rewrites are still produced and reviewed here. Push to site needs your CMS connected: WordPress you can connect yourself, other platforms we set up with you."
                href="/connect"
                cta="Set up publishing"
              />
            )}
            {cms.connected && !cms.updatable && (
              <Blocker
                title={`${cms.labels.join(", ")} cannot edit an existing post yet`}
                body="It can publish a new article but not update one in place, and a second copy of a page would be worse than no push."
              />
            )}
            {!refresh.enabled && (
              <Blocker
                title="Scheduled rewrites are off for this workspace"
                body="Analyze now still finds candidates. Scheduling a rewrite, and the weekly re-check of candidates, wait until the schedule is switched on."
                href="/settings/content?open=improvements"
                cta="Open settings"
              />
            )}
          </div>
        )}

        {/* Above the rewrites on purpose. Everything below this needs Search
            Console; this does not, so on a fresh account it is the only thing
            on the page with anything in it, and burying it under two empty
            tables would be the wrong order to read them in. */}
        <TechnicalIssues pages={tech.pages} pagesChecked={tech.pagesChecked} checkedAt={tech.checkedAt} />

        <Card
          title="Rewrites"
          meta={
            refresh.enabled && refresh.days.length
              ? `runs ${refresh.days.map((d) => DAY_LABELS[d]).join(" and ")}`
              : refresh.lastAnalyzedAt
                ? `last analysed ${fmtDate(refresh.lastAnalyzedAt)}`
                : undefined
          }
          flush
        >
          {visible.length === 0 ? (
            <div className="px-[18px] py-8 text-center text-[13px] text-ink-3">
              {executions.length === 0
                ? "No rewrites yet. Schedule a candidate below and the next enabled day produces one for review."
                : "Nothing in this tab."}
            </div>
          ) : (
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {["Article", "Opportunity", "Status", "Changes", "Generated"].map((h) => (
                    <th
                      key={h}
                      className={cn(
                        "font-medium text-[11px] text-ink-3 uppercase tracking-[0.06em] px-3.5 py-2.5 border-b border-line bg-panel text-left",
                        (h === "Generated" || h === "Changes") && "text-right",
                      )}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => (
                  <tr key={e.id} className="hover:[&>td]:bg-panel">
                    <td className="px-3.5 py-3 border-b border-line-soft" style={{ maxWidth: 0 }}>
                      <Link
                        href={`/improvements/${e.id}`}
                        className="block truncate font-medium hover:text-accent-ink hover:underline decoration-line underline-offset-[3px]"
                      >
                        {e.title}
                      </Link>
                      <div className="text-[11px] text-ink-3 mt-0.5 truncate font-mono">{e.url.replace(/^https?:\/\//, "")}</div>
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft"><OpportunityBadge opportunity={e.opportunity} /></td>
                    <td className="px-3.5 py-3 border-b border-line-soft">
                      <StatusPill status={REVIEW_PILL[e.review_status].status} label={REVIEW_PILL[e.review_status].label} />
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2">
                      {plural(e.changed, "block")}
                      {e.issues > 0 && <span className="ml-1.5 text-warn-ink">· {plural(e.issues, "check")}</span>}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2">{fmtDate(e.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Candidates" meta={candidates.length ? plural(candidates.length, "page") : undefined} flush>
          {candidates.length === 0 ? (
            <div className="px-[18px] py-8 text-center text-[13px] text-ink-3">
              {/* The blocker card at the top of this page is where the
                  missing connection is explained and where its link lives.
                  Repeating the CTA here made the same request twice on one
                  screen; what this list owes the reader is why it in
                  particular is empty. */}
              {/* The weekly pass is cron/refresh, which visits only sites with
                  scheduled rewrites on and a plan; say so rather than promise
                  a re-check that a default site never gets. */}
              {gscConnected
                ? refresh.enabled
                  ? "Nothing flagged. Analyze now reads the last 28 days of Search Console against your pages; while scheduled rewrites run on this site, a weekly pass does the same."
                  : "Nothing flagged. Analyze now reads the last 28 days of Search Console against your pages. With scheduled rewrites off, nothing re-reads them on its own; press it again after new data comes in."
                : "No candidates: pages are ranked for rewriting by their Search Console impressions, and there are none."}
            </div>
          ) : (
            <ul className="m-0 p-0 list-none divide-y divide-line-soft">
              {candidates.map((c) => (
                <CandidateItem key={c.id} candidate={c} scheduleRuns={refresh.enabled && refresh.days.length > 0} />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

/**
 * `scheduleRuns`: the site's switch is on and a weekday is picked, so the
 * cron will pick a scheduled task up. Scheduling is refused otherwise; a task
 * scheduled before the switch went off says that it is waiting on it.
 */
function CandidateItem({ candidate: c, scheduleRuns }: { candidate: CandidateRow; scheduleRuns: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState(c.brief ?? "");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const ask = usePreviewTrial();
  const [pending, start] = useTransition();

  const act = (label: string, fn: () => Promise<unknown>) =>
    start(async () => {
      try {
        await fn();
        toast.success(label);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Something went wrong");
      }
    });

  const evidence = describeEvidence(c.evidence);

  return (
    <li className="px-[18px] py-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <OpportunityBadge opportunity={c.opportunity} />
            <span className="font-medium truncate">{c.title}</span>
          </div>
          <a href={c.url} target="_blank" rel="noreferrer" className="block mt-0.5 text-[11px] font-mono text-ink-3 truncate hover:underline">
            {c.url.replace(/^https?:\/\//, "")}
          </a>
          {evidence.length > 0 && (
            <div className="mt-1.5 text-[12px] text-ink-3">
              {evidence.join(" · ")}
              {/* When these numbers were read: a candidate's evidence is
                  refreshed by each pass, and one from before the date was
                  recorded can only say when it was first raised. */}
              <span className="ml-1.5 text-ink-4">
                · {c.evidence.as_of ? `measured ${fmtDay(c.evidence.as_of)}` : `first flagged ${fmtDate(c.created_at)}`}
              </span>
            </div>
          )}
          {c.task && (
            <div className={cn("mt-1.5 text-[12px]", c.task.status === "failed" || c.task.stale ? "text-err-ink" : "text-ink-2")}>
              {c.task.status === "scheduled" &&
                (scheduleRuns
                  ? `Scheduled for ${c.task.scheduled_for}; runs on the next enabled day on or after that.`
                  : `Scheduled for ${c.task.scheduled_for}, but this site has no rewrite day switched on (Settings → Improvements), so it waits until one is.`)}
              {c.task.status === "running" && !c.task.stale && "Rewriting now…"}
              {c.task.status === "running" && c.task.stale && "The rewrite stopped before it finished. Nothing was changed; reschedule it to try again."}
              {c.task.status === "failed" && `Last run failed: ${c.task.error ?? "unknown error"}. Reschedule to try again.`}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
            <Icons.edit size={12} />
            Brief{c.brief_status === "ready" ? "" : c.brief_status === "failed" ? " (failed)" : " (none)"}
          </Button>
          {/* A waiting task can be withdrawn; one that failed or was cut off
              can be withdrawn or put back on a date (scheduleCandidate moves
              the same task); one running now is left to finish. */}
          {c.task && c.task.status === "running" && !c.task.stale ? null : (
            <>
              {(!c.task || c.task.status !== "scheduled") && (
                <>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    aria-label="Run on or after"
                    className="bg-bg border border-line rounded-[6px] px-2 py-1 text-[12px] font-mono"
                  />
                  <Button size="sm" disabled={pending || !date} onClick={() => ask ? ask("improve") : act("Scheduled", async () => {
                      const res = await scheduleCandidate(c.id, date);
                      if (!res.ok) throw new Error(res.error);
                    })}>
                    {c.task ? "Reschedule" : "Schedule"}
                  </Button>
                </>
              )}
              {c.task && (
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => act("Unscheduled", () => cancelTask(c.task!.id))}>
                  Cancel
                </Button>
              )}
            </>
          )}
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => act("Dismissed", () => dismissCandidate(c.id))}>
            Dismiss
          </Button>
        </div>
      </div>

      {open && (
        <div className="mt-3 rounded-[8px] border border-line bg-panel p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] uppercase tracking-[0.06em] text-ink-3">Brief: what the rewrite will follow</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() =>
                ask ? ask("improve") : act("Brief written", async () => {
                  const res = await generateBrief(c.id);
                  // A billing refusal arrives as data, not as a throw: a
                  // thrown server-action message is a digest in production.
                  // `act` reports a throw, so re-throwing here keeps one path
                  // for "it did not work" while carrying our own sentence.
                  if (!res.ok) throw new Error(res.error);
                  setBrief(res.text);
                })
              }
            >
              <Icons.sparkle size={12} />
              {c.brief ? "Regenerate" : "Generate brief"}
            </Button>
          </div>
          <textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            rows={8}
            placeholder="What to strengthen, which questions to add, what to keep. Generate one from the evidence or write your own."
            className="w-full bg-bg border border-line rounded-[6px] px-2.5 py-2 text-[12.5px] leading-relaxed font-mono"
          />
          <div className="mt-2 flex justify-end">
            <Button size="sm" disabled={pending || brief === (c.brief ?? "")} onClick={() => act("Brief saved", () => saveBrief(c.id, brief))}>
              Save brief
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
