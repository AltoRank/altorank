import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ScoringCheck } from "@/lib/seo/scoring";
import { scoreSummary } from "./score-summary";

/**
 * A score ring. `null` is unmeasured and renders hollow with a dash: a full
 * grey ring at 0 would read as a measured zero, which is the mistake this repo
 * has made in four other places.
 */
export function ScoreRing({
  value,
  label,
  caption,
  checks,
  basis,
}: {
  value: number | null;
  label: string;
  caption: string;
  /** The per-check breakdown, so hovering explains the number. */
  checks?: ScoringCheck[] | null;
  basis: string;
}) {
  const known = typeof value === "number";
  const tone = !known
    ? "var(--panel-2)"
    : value >= 80
      ? "var(--ok)"
      : value >= 60
        ? "var(--warn)"
        : "var(--err)";

  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <div className="flex items-center gap-2.5 cursor-default" tabIndex={0}>
          <div
            className="w-12 h-12 rounded-full grid place-items-center"
            style={{
              background: known
                ? `conic-gradient(${tone} 0 ${value}%, var(--panel-2) ${value}% 100%)`
                : "var(--panel-2)",
            }}
          >
            <span className="w-9 h-9 rounded-full bg-bg grid place-items-center font-mono font-semibold text-[13px] tabular-nums">
              {known ? value : "—"}
            </span>
          </div>
          <div>
            <div className="font-semibold text-[12.5px]">{label}</div>
            <div className="text-[11px] text-ink-3">{caption}</div>
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[280px] whitespace-normal text-left">
        {scoreSummary(value, checks, basis)}
      </TooltipContent>
    </Tooltip>
  );
}
