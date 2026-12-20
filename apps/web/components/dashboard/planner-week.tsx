import { isoDay } from "@/lib/plan/day-groups";
import type { PlannerItem } from "./planner-grid";
import { PlannerCard, type WriteGate } from "./planner-card";

const day = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** An agenda, so all seven days fit without horizontal scrolling or dragging. */
export function PlannerWeek({ dates, items, now, writeGate, frozenCount }: {
  dates: string[];
  items: PlannerItem[];
  now: number;
  writeGate: WriteGate;
  frozenCount: number;
}) {
  return (
    <ol aria-label="Seven-day plan" className="m-0 list-none divide-y divide-line-soft p-0">
      {dates.map((date, index) => {
        const entries = items.filter(item => isoDay(item.entry.scheduled_date) === date);
        const at = new Date(date);
        return (
          <li key={date} className="grid gap-3 px-4 py-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-6 sm:px-6">
            <time dateTime={date} aria-current={index === 0 ? "date" : undefined}
              className="flex items-baseline gap-2 text-sm sm:block">
              <span className={index === 0 ? "font-semibold text-accent-ink" : "font-medium text-ink"}>
                {index === 0 ? "Today" : day.format(at)}
              </span>
              <span className="text-xs text-ink-3 sm:mt-1 sm:block">{shortDate.format(at)}</span>
            </time>
            {!entries.length ? (
              <span className="text-[13px] text-ink-3">Nothing scheduled</span>
            ) : (
              <ul className="m-0 min-w-0 list-none space-y-3 p-0">
                {entries.map(item => (
                  <li key={item.entry.id} className="min-w-0 rounded-lg border border-line bg-panel p-3 [overflow-wrap:anywhere]">
                    <PlannerCard agenda {...item} now={now} writeGate={writeGate} frozenCount={frozenCount} />
                    {item.keyword?.reason && (
                      <details className="mt-2 text-[13px] leading-relaxed text-ink-2">
                        <summary className="cursor-pointer font-medium text-accent-ink">Why this topic?</summary>
                        <p className="mb-0 mt-1 max-w-prose">{item.keyword.reason}</p>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}
