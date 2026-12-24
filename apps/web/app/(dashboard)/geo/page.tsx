import type { Metadata } from "next";
import { getWorkspaces } from "@/lib/queries/workspaces";
import { getGeoPrompts, getLatestGeoRun, summariseRows } from "@/lib/queries/geo";
import { deriveGeoActions } from "@/lib/geo/actions";
import { GeoSetup } from "@/components/dashboard/geo-setup";
import { GeoLocked, HiddenInPreview } from "@/components/dashboard/geo-locked";
import { HowItWorks } from "@/components/dashboard/how-it-works";
import { geoExplainer } from "@/lib/explainers";
import { PageHead, StatusPill, Card, StatStrip, Chip, DotSep } from "@/components/ui";
import type { AiEngine } from "@/lib/geo/ai-visibility";
import { getScopedWorkspaceId } from "@/lib/workspace-scope";
import { requireAuth } from "@/lib/auth/require-auth";
import { getRequestQuota } from "@/lib/queries/quota";
import { geoQuestionCap } from "@/lib/billing/plan-volumes";

export const metadata: Metadata = { title: "AI visibility" };

const ENGINE_LABEL: Record<AiEngine, string> = {
  chat_gpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  perplexity: "Perplexity",
  google_ai_mode: "Google AI Mode",
};

/**
 * Linked from the sidebar since 2026-09-06. It was listed as "soon", which
 * renders as unclickable grey text, while the page measured four engines,
 * ranked what to do about it and dashed anything unmeasured.
 */
export default async function GeoPage() {
  // Every section is about one site unless the switcher says otherwise.
  const scopeId = await getScopedWorkspaceId();
  const workspaces = await getWorkspaces();
  // The badge, the brand the actions are derived for, and the count all
  // follow the scope like the results do. Until 2026-09-07 they read the
  // whole account: on site B the header said "1 tracked" because site A
  // was, and the action list named A's domain as the brand to look for in
  // B's answers.
  const inScope = scopeId ? workspaces.filter((w) => w.id === scopeId) : workspaces;
  const tracked = inScope.filter((w) => (w as { geo_tracking?: boolean }).geo_tracking);
  // One site's sweep and prompt set, always: unscoped, the first tracked
  // site's. A mention rate blended across sites is measured against no brand
  // in particular.
  // With nothing tracked yet, the first site in scope: it is the one the setup
  // card switches on.
  const measuredId = scopeId ?? tracked[0]?.id ?? inScope[0]?.id ?? null;
  const measured = workspaces.find((w) => w.id === measuredId);
  const measuredDomain = measured?.domain ?? "";
  const [prompts, latest] = measuredId
    ? await Promise.all([getGeoPrompts(measuredId), getLatestGeoRun(measuredId)])
    : [[], null];
  // The site's own account decides how many questions are asked, as the weekly
  // job does.
  const { accountId, user } = await requireAuth();
  const questionLimit = geoQuestionCap(await getRequestQuota(measured?.account_id ?? accountId, user.email ?? null));
  const run = latest?.run ?? null;
  const rows = latest?.rows ?? [];
  const summary = summariseRows(rows);
  const actions = rows.length ? deriveGeoActions({ rows, brandDomain: measuredDomain }) : [];
  const lastChecked = run
    ? new Date(run.finished_at ?? run.started_at).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  // Per-engine breakdown: an answer engine you are invisible in is a different
  // problem from one you are merely low in, and the fix differs too.
  const byEngine = new Map<AiEngine, { total: number; mentioned: number; cited: number }>();
  for (const r of rows) {
    if (r.status !== "ok") continue;
    const e = byEngine.get(r.engine) ?? { total: 0, mentioned: 0, cited: 0 };
    e.total += 1;
    if (r.mentioned) e.mentioned += 1;
    if (r.cited) e.cited += 1;
    byEngine.set(r.engine, e);
  }

  return (
    <>
      <PageHead
        title="AI visibility"
        subtitle={
          <>
            <StatusPill
              status={tracked.length ? "on" : "setup"}
              label={tracked.length ? (scopeId ? "Tracked" : `${tracked.length} tracked`) : "Not enabled"}
            />
            <span className="truncate">
              Whether the ChatGPT app, Gemini and Google AI Mode name this
              brand, and who they name instead.
            </span>
            {lastChecked && (
              <>
                <DotSep />
                <span className="whitespace-nowrap">
                  {run?.status === "running" ? `Collecting since ${lastChecked}` : `Last measured ${lastChecked}`}
                </span>
              </>
            )}
          </>
        }
        actions={<HowItWorks explainer={geoExplainer} />}
      />

      <HiddenInPreview when={!run}>
      <StatStrip
        stats={[
          {
            label: "Mention rate",
            // Dashes, not zeroes, when nothing has been measured. A 0% that
            // means "never ran" reads as "you are invisible", which is a
            // different and much worse claim.
            value: summary.probesRun ? `${summary.mentionRate}%` : "—",
            // The interval, not just the rate: thirty answers that never name
            // the brand still allow a true rate near 10%.
            delta: summary.probesRun
              ? `95% range ${summary.mentionInterval.low}–${summary.mentionInterval.high}% · ${summary.probesRun} answers`
              : "not measured",
          },
          {
            label: "Citation rate",
            value: summary.probesRun ? `${summary.citationRate}%` : "—",
            delta: summary.probesRun ? "own domain cited" : "not measured",
          },
          {
            label: "Prompts tracked",
            value: prompts.length ? String(Math.min(questionLimit, prompts.filter((p) => p.enabled).length)) : "—",
            delta: prompts.length ? "buyer questions" : "none defined",
          },
          {
            label: run?.status === "running" ? "Sweep so far" : "Last sweep",
            value: run ? `${run.captured}/${run.planned}` : "—",
            // Partial is said, not hidden: a sweep that captured 60% of its
            // plan is a smaller measurement, not the same one.
            delta: run
              ? `${run.status === "running" ? "collecting" : run.status} · ${summary.probesFailed} failed · $${summary.totalCostUsd.toFixed(2)}`
              : "not measured",
          },
        ]}
      />
      </HiddenInPreview>

      {/* space-y-5, not `flex flex-col gap-5`. A flex column inside a
          fixed-height scroll container shrinks its children to fit, and every
          Card here is `overflow-hidden` for its rounded corners, so the
          shrink clipped them instead of scrolling: the second recommendation
          was cut mid-sentence, and "By answer engine" showed ChatGPT while
          hiding the Perplexity row underneath it. A page that silently drops
          measured rows is worse than one that shows none. Every other surface
          in the app stacks with space-y-5 for this reason. */}
      <div className="flex-1 overflow-y-auto px-8 py-6 scroll space-y-5">
        {actions.length > 0 && (
          <Card flush>
            <div className="px-5 pt-4 pb-1 font-semibold text-sm">What to do about it</div>
            <div className="px-5 pb-3 text-[12.5px] text-ink-3">
              Derived from the answers above, ranked. Each one names the
              measurement it came from.
            </div>
            <div className="px-5 pb-5 flex flex-col gap-2.5">
              {actions.map((a, i) => (
                <div key={i} className="border border-line rounded-[7px] px-3.5 py-3">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-[13px]">{a.title}</span>
                    {a.automatable && <Chip label="AltoRank can do this" soft />}
                  </div>
                  <p className="text-[12.5px] text-ink-2 leading-[1.6]">{a.detail}</p>
                  <div className="text-[11.5px] text-ink-3 font-mono mt-1.5">{a.evidence}</div>
                </div>
              ))}
            </div>
          </Card>
        )}

        {measured && !run && <GeoLocked domain={measuredDomain || measured.name} />}

        {measured && (
          <GeoSetup
            workspaceId={measured.id}
            domain={measuredDomain || measured.name}
            tracking={Boolean((measured as { geo_tracking?: boolean }).geo_tracking)}
            prompts={prompts.map((p) => ({ id: p.id, prompt: p.prompt }))}
            limit={questionLimit}
          />
        )}

        {byEngine.size > 0 && (
          <Card flush>
            <div className="px-5 pt-4 pb-2 font-semibold text-sm">By answer engine</div>
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {["Engine", "Answers", "Mentioned", "Cited"].map((h) => (
                    <th
                      key={h}
                      className={`font-medium text-[11px] text-ink-3 uppercase tracking-[0.06em] px-3.5 py-2.5 border-b border-line bg-panel ${
                        h === "Engine" ? "text-left" : "text-right"
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...byEngine.entries()].map(([engine, e]) => (
                  <tr key={engine} className="hover:[&>td]:bg-panel">
                    <td className="px-3.5 py-3 border-b border-line-soft font-medium">
                      {ENGINE_LABEL[engine]}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2">
                      {e.total}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs">
                      {Math.round((e.mentioned / e.total) * 100)}%
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs">
                      {Math.round((e.cited / e.total) * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {summary.topBrands.length > 0 && (
          <Card flush>
            <div className="px-5 pt-4 pb-1 font-semibold text-sm">Who gets named instead</div>
            <div className="px-5 pb-3 text-[12.5px] text-ink-3">
              Brands the answers named, by the share of answers that named them.
              These are the rivals; the sources below are what the engines read.
            </div>
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {["Brand", "Answers", "Named in"].map((h) => (
                    <th
                      key={h}
                      className={`font-medium text-[11px] text-ink-3 uppercase tracking-[0.06em] px-3.5 py-2.5 border-b border-line bg-panel ${
                        h === "Brand" ? "text-left" : "text-right"
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.topBrands.map((b) => (
                  <tr key={b.brand} className="hover:[&>td]:bg-panel">
                    <td className="px-3.5 py-3 border-b border-line-soft font-medium">{b.brand}</td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2">
                      {b.answers}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs">{b.rate}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {summary.topCompetitors.length > 0 && (
          <Card flush>
            <div className="px-5 pt-4 pb-1 font-semibold text-sm">
              What the engines cite
            </div>
            <div className="px-5 pb-3 text-[12.5px] text-ink-3">
              Domains the answers cited across these prompts. This is the
              outreach list: being named on these pages is how an answer comes
              to name you.
            </div>
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {["Domain", "Citations", "Share of voice"].map((h) => (
                    <th
                      key={h}
                      className={`font-medium text-[11px] text-ink-3 uppercase tracking-[0.06em] px-3.5 py-2.5 border-b border-line bg-panel ${
                        h === "Domain" ? "text-left" : "text-right"
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.topCompetitors.map((c) => (
                  <tr key={c.domain} className="hover:[&>td]:bg-panel">
                    <td className="px-3.5 py-3 border-b border-line-soft font-mono text-[12.5px]">
                      {c.domain}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right font-mono text-xs text-ink-2">
                      {c.citations}
                    </td>
                    <td className="px-3.5 py-3 border-b border-line-soft text-right">
                      <div className="flex items-center gap-2 justify-end">
                        <div className="w-[60px] h-[5px] bg-panel-2 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full bg-accent"
                            style={{ width: `${Math.min(100, c.shareOfVoice * 3)}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] w-10 text-right">
                          {c.shareOfVoice}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {prompts.length > 0 && (
          <Card flush>
            <div className="px-5 pt-4 pb-1 font-semibold text-sm">The prompt set</div>
            <div className="px-5 pb-3 text-[12.5px] text-ink-3">
              Every measurement above is the answer to one of these, asked of each
              engine.
            </div>
            <div className="px-5 pb-5 flex flex-col gap-2">
              {prompts.map((p) => {
                const forPrompt = rows.filter((r) => r.prompt === p.prompt && r.status === "ok");
                const hits = forPrompt.filter((r) => r.mentioned).length;
                return (
                  <div
                    key={p.id}
                    className="flex items-center gap-3 border border-line rounded-[7px] px-3 py-2.5"
                  >
                    <span className="flex-1 text-[13px]">{p.prompt}</span>
                    {!p.enabled && <Chip label="disabled" soft />}
                    <span className="font-mono text-[11.5px] text-ink-3">
                      {forPrompt.length ? `named in ${hits}/${forPrompt.length}` : "not measured"}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
