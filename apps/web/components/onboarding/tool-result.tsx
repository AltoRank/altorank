"use client";

// ---------------------------------------------------------------------------
// "From the backlink checker": the check the owner came for, on their site
// ---------------------------------------------------------------------------
//
// On both waiting screens, and nowhere after them: once there is an article,
// the article is the thing to look at. What it says and where the numbers
// come from: lib/onboarding/tool-opening.ts, lib/onboarding/tool-result.ts.
// A check with no answer takes its card away without a word.

import { useEffect, useState } from "react";
import { trackStep } from "@/lib/onboarding/track-step";
import type { ToolCheck, ToolOpening, ToolResult, ToolResultAnswer } from "@/lib/onboarding/tool-opening";

const POLL_MS = 4_000;
/** The run has these numbers within its first quarter-minute; past this they are not coming. */
const GIVE_UP_MS = 4 * 60_000;

/** The answer so far; null once there is none to show. */
export function useToolResult(workspaceId: string, opening: ToolOpening | null): ToolResult | "waiting" | null {
  const [answer, setAnswer] = useState<ToolResult | "waiting" | null>(opening ? "waiting" : null);
  const asked = opening !== null;
  useEffect(() => {
    if (!asked) return;
    const started = Date.now();
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const said = await fetch(`/api/onboard/tool-result?workspaceId=${encodeURIComponent(workspaceId)}`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<ToolResultAnswer>) : null))
        .catch(() => null);
      if (gone) return;
      if (said?.state === "ready") return setAnswer(said.result);
      if (said?.state === "none" || Date.now() - started > GIVE_UP_MS) return setAnswer(null);
      timer = setTimeout(ask, POLL_MS);
    };
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [asked, workspaceId]);
  return answer;
}

/** Links and rankings are measured by the run, which starts after the site read: said as what comes, not as under way. */
const WAITING: Record<ToolCheck, (domain: string) => string> = {
  links: (d) => `Setup will count the sites that link to ${d}. The number appears here.`,
  rankings: (d) => `Setup will look up where ${d} shows up in Google. The answer appears here.`,
  metadata: (d) => `Checking the metadata on ${d}…`,
  crawlers: (d) => `Checking which crawlers ${d} lets in…`,
};

const TONE = { pass: "text-ink", warn: "text-warn-ink", fail: "text-err-ink", info: "text-ink" } as const;

export function ToolResultCard({ workspaceId, domain, opening, result }: { workspaceId: string; domain: string; opening: ToolOpening; result: ToolResult | "waiting" }) {
  const ready = result !== "waiting";
  useEffect(() => {
    if (ready) trackStep("tool_result_shown", { workspaceId, props: { check: opening.check } });
  }, [ready, workspaceId, opening.check]);
  return (
    <section aria-label={`From the ${opening.tool}`} className="mb-4 rounded-[10px] border border-line bg-panel p-5">
      <p className="m-0 mb-1.5 text-[12px] text-ink-3">From the {opening.tool}</p>
      <div aria-live="polite">
        {ready ? (
          <>
            <p className="m-0 break-words text-[17px] font-semibold leading-snug text-ink">{result.headline}</p>
            {result.rows.length > 0 && (
              <dl className="m-0 mt-3 flex flex-col gap-2">
                {result.rows.map((row) => (
                  <div key={row.label} className="flex flex-col gap-0.5 text-[13px] leading-[1.5] sm:flex-row sm:gap-3">
                    <dt className="shrink-0 text-ink-3 sm:w-[170px]">{row.label}</dt>
                    <dd className={`m-0 min-w-0 break-words ${TONE[row.status ?? "info"]}`}>{row.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="m-0 mt-3 text-[12.5px] leading-[1.6] text-ink-2">{result.next}</p>
          </>
        ) : (
          <p className="m-0 break-words text-[14px] text-ink-2">{WAITING[opening.check](domain || "your site")}</p>
        )}
      </div>
    </section>
  );
}
