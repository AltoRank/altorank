"use client";

// ---------------------------------------------------------------------------
// "Which one should we write first?"
// ---------------------------------------------------------------------------
//
// The topics that passed the bar, best first, each with the numbers it was
// judged on, while the run waits (lib/onboarding/topic-choice.ts). A topic
// with no reported volume says so. Nothing counts down at the person, but the
// box does say it closes, above the list where it is read first, and one
// button asks for longer.

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { chooseFirstTopic, moreTimeToChoose } from "@/app/actions/topic-choice";
import type { ChoiceWindow, TopicChoice } from "@/lib/onboarding/events";

/** The 0 to 100 score in words, with the score. Low is where `isEasyWin` draws it (lib/keyword-research/funnel.ts). Pure. */
export function difficultyWords(score: number): string {
  const word = score <= 30 ? "Easier" : score <= 60 ? "Harder" : "Very hard";
  return `${word} to rank for (${Math.round(score)} of 100)`;
}

/** "210 searches a month · Easier to rank for (12 of 100)". Pure. */
export function choiceNumbers(choice: Pick<TopicChoice, "volume" | "difficulty">): string {
  const demand = choice.volume === null
    ? "No search volume reported yet"
    : `${choice.volume.toLocaleString("en-US")} ${choice.volume === 1 ? "search" : "searches"} a month`;
  return choice.difficulty === null ? demand : `${demand} · ${difficultyWords(choice.difficulty)}`;
}

/** "about 45 seconds", "about a minute and a half", "about two minutes". Pure. */
export function aboutSeconds(seconds: number): string {
  if (seconds >= 105) return "about two minutes";
  if (seconds >= 75) return "about a minute and a half";
  if (seconds >= 50) return "about a minute";
  return `about ${Math.max(5, Math.round(seconds / 5) * 5)} seconds`;
}

export function TopicChoiceBox({ workspaceId, choices, window: open = null }: { workspaceId: string; choices: TopicChoice[]; window?: ChoiceWindow | null }) {
  // Under twenty seconds more is not worth a button; the server refuses it too.
  const extendable = open !== null && open.longSeconds - open.seconds >= 20;
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Kept after the answer: the run settles its plan a moment later, and the
  // next poll replaces this box.
  const [done, setDone] = useState(false);
  const [longer, setLonger] = useState(false);
  const wait = () =>
    start(async () => {
      setSaid(null);
      try {
        const answer = await moreTimeToChoose(workspaceId);
        if (answer.ok) return setLonger(true);
        setSaid(answer.message);
      } catch {
        setSaid("That did not go through. Try again.");
      }
    });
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
      <p className="m-0 mt-1 text-[13px] leading-[1.55] text-ink-2">
        {longer && open ? `Take your time: we wait ${aboutSeconds(open.longSeconds)} in all` : open ? `Pick within ${aboutSeconds(open.seconds)}` : "Pick soon"}, or we start on our pick. The others stay ready for later.
      </p>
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
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        {extendable && !done && !longer && (
          <button
            type="button"
            disabled={pending}
            onClick={wait}
            className="inline-flex min-h-11 items-center text-[13px] font-medium text-accent-ink underline underline-offset-[3px] disabled:opacity-50"
          >
            I need more time
          </button>
        )}
        <p role="status" className="m-0 text-[12.5px] leading-[1.55] text-ink-2">
          {said ?? (done ? "Good choice. Starting on it now." : longer ? "Done. We’ll wait for you a little longer." : "")}
        </p>
      </div>
    </section>
  );
}
