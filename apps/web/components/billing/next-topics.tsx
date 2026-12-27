"use client";

import { Icons } from "@/components/ui";
import { NEXT_ARTICLES_HEADING } from "@/lib/billing/trial-offer";
import type { ReadyTopics } from "@/lib/onboarding/ready-topics";

/** The site's next topics by name, and how many more wait behind them. Nothing without a name to show. */
export function NextTopicsList({ topics, heading = true }: { topics: ReadyTopics; heading?: boolean }) {
  if (topics.names.length === 0) return null;
  const more = topics.count - topics.names.length;
  return (
    <div data-testid="next-topics">
      {heading && <p className="m-0 mb-1.5 text-[12.5px] font-medium text-ink">{NEXT_ARTICLES_HEADING}</p>}
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label={NEXT_ARTICLES_HEADING}>
        {topics.names.map((name) => (
          <li key={name} className="flex items-start gap-2 text-[13.5px] leading-[1.45] text-ink">
            <span className="mt-[2px] shrink-0 text-ink-3" aria-hidden>
              <Icons.articles size={12} />
            </span>
            <span className="min-w-0 break-words">{name}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="m-0 mt-1.5 text-[12.5px] text-ink-3">And {more} more.</p>}
    </div>
  );
}
