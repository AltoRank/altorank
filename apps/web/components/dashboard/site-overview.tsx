"use client";

import Link from "next/link";
import { StatusPill, Card } from "@/components/ui";
import { SetupWizard } from "@/components/dashboard/setup-wizard";
import { FirstDraftLive } from "./first-draft-live";
import type { Article, Keyword, Backlink, VoiceProfile, Workspace } from "@/lib/types";

/**
 * One site at a glance: what exists, what is being written, the latest
 * articles.
 *
 * This file held seven tabs until 2026-12-02. Articles, Keywords, Calendar,
 * Brand Voice and Backlinks were read-only copies of pages in the sidebar,
 * and Settings held the only controls for pace, approval and schedule, which
 * now live under Settings > Publishing.
 */
export function SiteOverview({ workspace, articles, keywords, backlinks, voice, now }: {
  workspace: Workspace;
  articles: Article[];
  keywords: Keyword[];
  backlinks: Backlink[];
  voice: VoiceProfile | null;
  now: number;
}) {
  if (workspace.status === "setup") {
    return <SetupWizard workspace={workspace} voice={voice} keywords={keywords} articleCount={articles.length} />;
  }

  const liveCount = articles.filter((a) => a.status === "live").length;
  const recentArticles = articles.slice(0, 5);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Articles", value: articles.length, sub: `${liveCount} live` },
          { label: "Keywords", value: keywords.length, sub: "tracked" },
          { label: "Backlinks", value: backlinks.length, sub: "discovered" },
          {
            label: "Brand Voice",
            value: voice?.trained ? "Trained" : "Not set",
            // Counted from the stored sample. This read `rules.wordCount`,
            // which does not exist on VoiceRules and is never returned by the
            // analyzer, so every trained profile reported "0 words analyzed".
            // Same defect as the one fixed on /voice; it lived in two places.
            sub: voice?.trained
              ? `${(voice.sample_text ?? "").split(/\s+/).filter(Boolean).length.toLocaleString()} words analyzed`
              : "needs training",
          },
        ].map((s) => (
          <Card key={s.label} className="p-4" flush>
            <div className="text-[11px] text-ink-3 uppercase tracking-[0.06em] font-medium">{s.label}</div>
            <div className="text-2xl font-semibold font-mono mt-1">{s.value}</div>
            <div className="text-[11px] text-ink-3 mt-0.5">{s.sub}</div>
          </Card>
        ))}
      </div>

      {/* Owns all three of "writing now", "nothing yet" and "here is why it
          chose that", because they are mutually exclusive and the condition
          this replaced got it wrong: a workspace mid-draft already has an
          article row, so this card disappeared the moment drafting started. */}
      <FirstDraftLive
        articles={articles}
        keywordCount={keywords.length}
        autoGenerate={workspace.auto_generate}
        now={now}
      />

      {recentArticles.length > 0 && (
        <div>
          <h3 className="text-[13px] font-medium text-ink-2 mb-3">Recent articles</h3>
          <Card flush>
            <table className="w-full border-collapse text-[13px]">
              <tbody>
                {recentArticles.map((a) => (
                  <tr key={a.id} className="hover:[&>td]:bg-panel">
                    <td className="px-3.5 py-2.5 border-b border-line-soft">
                      <Link href={`/content/${a.id}`} className="block font-medium truncate hover:text-accent-ink">{a.title}</Link>
                    </td>
                    <td className="px-3.5 py-2.5 border-b border-line-soft font-mono text-xs text-ink-2">{a.keyword}</td>
                    <td className="px-3.5 py-2.5 border-b border-line-soft"><StatusPill status={a.status} /></td>
                    <td className="px-3.5 py-2.5 border-b border-line-soft text-right font-mono text-xs text-ink-2">
                      {a.seo_score || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}
    </div>
  );
}
