"use client";

import { lastCopyFormat, rememberCopyFormat, subscribeToCopyFormat } from "@/lib/editor/copy-format";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Icons } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { renderMarkdownAction } from "@/app/actions/editor-ai";
import { DropMenu } from "./ai-menu";
import { trackArticleCopied } from "@/lib/onboarding/article-events";
import type { CopyFormat, CopySurface } from "@/lib/onboarding/step-props";

// ---------------------------------------------------------------------------
// Export: Markdown, clipboard, file
// ---------------------------------------------------------------------------
//
// Clipboard writes use the editor’s synchronous converter so the user
// gesture is still active. File downloads use renderMarkdownAction, which goes
// through lib/publishing/export.ts and so through the same converter the git
// adapter commits with. HTML is what the editor holds. Neither reads the
// database for the body: they export what is on screen, unsaved edits
// included, because that is what the person is looking at.

export function ExportMenu({
  workspaceId,
  articleId,
  getHtml,
  getMarkdown,
  title,
  metaDescription,
  featuredImageUrl,
}: {
  workspaceId: string;
  articleId: string;
  getMarkdown: () => string;
  getHtml: () => string;
  title: string;
  metaDescription: string | null;
  featuredImageUrl: string | null;
}) {
  const last = useSyncExternalStore(subscribeToCopyFormat, () => lastCopyFormat(workspaceId), () => null);
  const [preview, setPreview] = useState<{ markdown: string; filename: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const markdown = async () => {
    setBusy(true);
    try {
      const res = await renderMarkdownAction({ articleId, html: getHtml(), title, metaDescription, featuredImageUrl });
      if (!res.ok) throw new Error(res.error);
      return res;
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string, done: string, format: CopyFormat, surface: CopySurface) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
      rememberCopyFormat(workspaceId, format);
      trackArticleCopied(articleId, format, surface);
    } catch {
      toast.error("Could not reach the clipboard. Click into the page and try again.");
    }
  };

  const download = (text: string, filename: string) => {
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const guard = (fn: () => Promise<void>) => () =>
    fn().catch((err) => toast.error(err instanceof Error ? err.message : "Export failed"));

  const html = {
    id: "copy-html",
    label: last === "html" ? "Copy HTML again" : "Copy HTML",
    onSelect: guard(() => copy(getHtml(), "Copied the article as HTML.", "html", "export_menu")),
  };
  const md = {
    id: "copy-md",
    label: last === "markdown" ? "Copy Markdown again" : "Copy Markdown",
    onSelect: guard(() => copy(getMarkdown(), "Copied the article as Markdown, front matter included.", "markdown", "export_menu")),
  };

  return (
    <>
      <DropMenu
        label={busy ? "Exporting…" : "Export"}
        icon={<Icons.download size={13} />}
        disabled={busy}
        align="right"
        items={[
          ...(last === "markdown" ? [md, html] : [html, md]),
          {
            id: "md",
            label: "Preview Markdown",
            onSelect: guard(async () => {
              const r = await markdown();
              setPreview({ markdown: r.markdown, filename: r.filename });
            }),
          },
          {
            id: "download",
            label: "Download .md",
            onSelect: guard(async () => {
              const r = await markdown();
              download(r.markdown, r.filename);
            }),
          },
        ]}
      />
      <Dialog
        open={preview !== null}
        onOpenChange={(o) => !o && setPreview(null)}
        title="Markdown export"
        description="Includes the article metadata used for Git publishing."
        className="max-w-[720px]"
      >
        {preview && (
          <>
            <pre className="max-h-[55vh] overflow-auto rounded-[8px] border border-line bg-panel p-3 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words">
              {preview.markdown}
            </pre>
            <div className="mt-3 flex justify-end gap-1.5">
              <Button size="sm" onClick={() => copy(preview.markdown, "Copied.", "markdown", "export_preview")}>
                Copy
              </Button>
              <Button size="sm" variant="accent" onClick={() => download(preview.markdown, preview.filename)}>
                <Icons.download size={12} />
                Download {preview.filename}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </>
  );
}
