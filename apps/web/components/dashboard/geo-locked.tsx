"use client";

import { usePreviewTrial } from "@/components/billing/preview-trial";
import { Button, Card, Icons } from "@/components/ui";
import { TRIAL_DAYS } from "@/lib/stripe";

/**
 * AI visibility before the trial. The sweep costs money for every question,
 * so nothing is measured yet, and the page was four dashes and a switch that
 * refused. It says what the sweep answers instead, with no invented numbers.
 */

/** What the results page shows after a sweep (app/(dashboard)/geo/page.tsx). */
const ANSWERS = [
  ["Do they name you?", "How often the answers mention your site, with the margin of error."],
  ["Who do they name instead?", "The brands that come up when you do not."],
  ["Which pages do they cite?", "The sites these answers link to, so you know where to get listed."],
] as const;

export function GeoLocked({ domain }: { domain: string }) {
  const ask = usePreviewTrial();
  if (!ask) return null;
  return (
    <Card className="p-5" flush>
      <div data-testid="geo-locked">
        <h2 className="m-0 text-[15px] font-semibold text-ink">What do AI assistants say about {domain}?</h2>
        <p className="m-0 mt-1.5 max-w-[70ch] text-[13px] leading-[1.6] text-ink-2">
          Every week AltoRank asks the ChatGPT app, Gemini and Google AI Mode the questions your buyers ask. Nothing has been measured for this site yet.
        </p>
        <ul className="m-0 mt-4 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-3">
          {ANSWERS.map(([question, answer]) => (
            <li key={question} className="rounded-[8px] border border-line px-3.5 py-3">
              <p className="m-0 flex items-center gap-1.5 text-[13px] font-medium text-ink">
                <span className="text-ink-3" aria-hidden><Icons.lock size={12} /></span>
                {question}
              </p>
              <p className="m-0 mt-1 text-[12.5px] leading-[1.55] text-ink-2">{answer}</p>
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <Button variant="accent" onClick={() => ask("visibility")}>See the {TRIAL_DAYS}-day trial</Button>
        </div>
      </div>
    </Card>
  );
}

/** Its children, except in the free preview while `when` holds. */
export function HiddenInPreview({ when, children }: { when: boolean; children: React.ReactNode }) {
  const ask = usePreviewTrial();
  return ask && when ? null : <>{children}</>;
}
