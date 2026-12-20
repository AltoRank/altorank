"use client";

// ---------------------------------------------------------------------------
// What we understood: the site read, beside the run it started
// ---------------------------------------------------------------------------
//
// The check screen used to stand between the site read and the run: a form of
// five sections and one button, "Write my first article", and it was the
// screen people left on. Now the run starts as soon as the read lands
// (wizard.tsx, `autoStart`), and what the read found is shown here, beside the
// run, as the facts it is building on. It is not edited here: the worker
// read the language, the market and the profile when the run started, and
// /api/onboard/start would hand back that run rather than start another.
//
// While the run is still reading the site, its owner may stop it and start
// over: "Wrong? Fix it and start over" (`onRestart`) closes the run and opens
// "Change what we found", whose button starts the next one. The run screen
// decides when it shows (lib/onboarding/stop-to-change.ts): before the
// searches are found, and only when the spend gate would start another
// setup run. Otherwise the panel says where a correction can go, and that
// Settings opens with the trial (lib/billing/gate-paths.ts).

import { useContext } from "react";
import type { BusinessProfile } from "@/lib/onboarding/profile-shape";
import { FreePreviewContext } from "./free-preview";
import { businessLine, localeLine } from "@/lib/onboarding/wizard-rules";

function Chips({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="m-0 text-[12.5px] text-ink-3">{empty}</p>;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {items.map((item) => (
        <li key={item} className="rounded-full border border-line bg-panel px-2.5 py-1 text-[12.5px] leading-tight text-ink">
          {item}
        </li>
      ))}
    </ul>
  );
}

function Row({ label, children, last = false }: { label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <div className={`flex flex-col gap-1.5 px-3.5 py-3 ${last ? "" : "border-b border-line-soft"}`}>
      <div className="text-[11.5px] text-ink-3">{label}</div>
      {children}
    </div>
  );
}

export function WhatWeUnderstood({
  profile,
  domain,
  onRestart,
  restarting = false,
  restartError = null,
}: {
  profile: BusinessProfile;
  domain: string;
  /** Stop the run and open "Change what we found"; absent when a restart is not on offer. */
  onRestart?: () => void;
  /** The stop is on its way. */
  restarting?: boolean;
  /** Why the last stop was refused, kept after the link goes. */
  restartError?: string | null;
}) {
  const preview = useContext(FreePreviewContext);
  const offerings = (profile.offerings ?? []).filter((o) => o.trim());
  const rivals = [...profile.competitors, ...(profile.competitorNames ?? [])].filter((r) => r.trim());
  return (
    <section aria-labelledby="understood-heading" className="flex flex-col rounded-[10px] border border-line bg-panel">
      <div className="px-4 pb-2.5 pt-3.5">
        <h2 id="understood-heading" className="m-0 text-[14px] font-semibold text-ink">
          What we understood
        </h2>
        <p className="m-0 mt-0.5 text-[12.5px] leading-[1.5] text-ink-3">From {domain || "your site"}. Your first article is built on this.</p>
      </div>
      <div className="mx-2.5 mb-2.5 flex flex-col rounded-[8px] border border-line bg-bg">
        <Row label="Who buys">
          <Chips items={profile.audiences.slice(0, 4)} empty="Not found on the site" />
        </Row>
        <Row label="Business">
          {/* The whole description, clamped by CSS with a real ellipsis:
              businessLine's first-sentence cut stops at 140 characters
              mid-word, which read as "...can read your si" on altorank.co. */}
          <p className="m-0 line-clamp-4 text-[13px] leading-[1.5] text-ink" title={profile.description.trim() || undefined}>
            {profile.description.trim() || businessLine(profile) || "Not read yet"}
          </p>
        </Row>
        <Row label="What you sell">
          <Chips items={offerings.slice(0, 6)} empty="Read from your description" />
        </Row>
        <Row label="Language and market">
          <p className="m-0 text-[13px] text-ink">{localeLine(profile)}</p>
        </Row>
        <details className="px-3.5 py-3">
          <summary className="cursor-pointer text-[12.5px] text-ink-2">Competitors</summary>
          <div className="mt-2">
            <Chips items={rivals.slice(0, 5)} empty="We’ll compare your site with pages that rank for these searches." />
          </div>
        </details>
      </div>
      <div className="border-t border-line px-4 py-3 text-[12px] leading-[1.5] text-ink-3">
        {onRestart ? (
          <p className="m-0">
            <button
              type="button"
              onClick={onRestart}
              disabled={restarting}
              className="text-[12.5px] text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink disabled:opacity-60"
            >
              {restarting ? "Stopping…" : "Wrong? Fix it and start over"}
            </button>
            <span className="mt-0.5 block">This setup stops, and you correct what we found before it runs again.</span>
          </p>
        ) : (
          <p className="m-0">{preview
            // Settings is open in the free preview (lib/billing/gate-paths.ts, PREVIEW_PATHS).
            ? "Something off? Change it in Settings once your first draft is ready, and the articles after this one follow it."
            : "Something off? Settings opens when your trial starts. Change it there, and the articles after this one follow it."}</p>
        )}
        {restartError && (
          <p role="alert" className="m-0 mt-1.5 text-[12px] leading-[1.5] text-ink-2">
            {restartError}
          </p>
        )}
      </div>
    </section>
  );
}
