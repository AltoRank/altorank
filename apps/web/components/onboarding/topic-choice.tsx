"use client";

// ---------------------------------------------------------------------------
// "Which one should we write first?"
// ---------------------------------------------------------------------------
//
// The topics that passed the bar, best first, each with the numbers it was
// judged on, while the run waits (lib/onboarding/topic-choice.ts). A topic
// with no reported volume says so. Nothing counts down at the person: the
// one sentence under the list says what happens if they do nothing.

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { chooseFirstTopic } from "@/app/actions/topic-choice";
import type { TopicChoice } from "@/lib/onboarding/events";

/** "210 searches a month · Difficulty 12 of 100". Pure. */
export function choiceNumbers(choice: Pick<TopicChoice, "volume" | "difficulty">): string {
  const demand = choice.volume === null
    ? "No search volume reported yet"
    : `${choice.volume.toLocaleString("en-US")} ${choice.volume === 1 ? "search" : "searches"} a month`;
  return choice.difficulty === null ? demand : `${demand} · Difficulty ${Math.round(choice.difficulty)} of 100`;
}

export function TopicChoiceBox({ workspaceId, choices }: { workspaceId: string; choices: TopicChoice[] }) {
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Kept after the answer: the run settles its plan a moment later, and the
  // next poll replaces this box.
  const [done, setDone] = useState(false);
  const pick = (term: string) =>
    start(async () => {
      setSaid(null);
      setPicked(term);
      try {
        const answer = await chooseFirstTopic(workspaceId, term);
        if (answer.ok) return setDone(true);
        setPicked(null);
        setSaid(answer.message);
      } catch {
        setPicked(null);
        setSaid("That did not go through. Try again.");
      }
    });
  return (
    <section aria-labelledby="topic-choice-heading" data-testid="topic-choice" className="rise-in mb-4 rounded-[10px] border border-line bg-panel p-5">
      <h2 id="topic-choice-heading" className="m-0 text-[16px] font-semibold leading-snug text-ink">Which one should we write first?</h2>
      <p className="m-0 mt-1 text-[13px] leading-[1.55] text-ink-2">We checked who ranks for each one. These fit your site best.</p>
      <ul className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
        {choices.map((choice, i) => (
          <li key={choice.term} className={`rounded-[8px] border bg-bg p-4 ${picked === choice.term ? "border-accent" : "border-line"}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-5">
              <div className="min-w-0">
                {i === 0 && <p className="m-0 mb-1 text-[11.5px] font-medium text-accent-ink">Our pick</p>}
                <p className="m-0 break-words text-[14.5px] font-medium leading-snug text-ink">{choice.angle}</p>
                <p className="m-0 mt-1 break-words text-[12.5px] leading-[1.5] text-ink-2">For the search “{choice.term}”</p>
                <p className="m-0 mt-0.5 text-[12.5px] leading-[1.5] tabular-nums text-ink-2">{choiceNumbers(choice)}</p>
                <p className="m-0 mt-1.5 text-[12.5px] leading-[1.55] text-ink-3">{choice.why}</p>
              </div>
              <Button
                variant={i === 0 ? "accent" : undefined}
                className="shrink-0 self-start"
                disabled={pending || done}
                aria-label={`Write this one: ${choice.angle}`}
                onClick={() => pick(choice.term)}
              >
                {picked === choice.term ? "Starting…" : "Write this one"}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <p role="status" className="m-0 mt-3 text-[12.5px] leading-[1.55] text-ink-2">
        {said ?? (done ? "Good choice. Starting on it now." : "If you don’t choose soon, we start on our pick. The others stay ready for later.")}
      </p>
    </section>
  );
}
