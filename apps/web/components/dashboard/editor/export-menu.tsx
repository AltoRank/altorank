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
import { usePreviewExported } from "@/components/billing/preview-trial";
import { emailFirstArticle } from "@/app/actions/first-look-exits";

// ---------------------------------------------------------------------------
// Copy or export: the formatted article first, then the files
// ---------------------------------------------------------------------------
//
// "Copy article" leads because it is what most people came for: it pastes
// into a page editor with its headings and links (lib/editor/copy-rich.ts).
// HTML and Markdown sit under "For developers".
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
  copyArticle,
  title,
  metaDescription,
  featuredImageUrl,
}: {
  workspaceId: string;
  /** Copies the formatted article and says how it went. The publish panel's button is the same one. */
  copyArticle: (surface: CopySurface) => void;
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
  // Non-null only in the free preview, whose one draft is the article the
  // setup screen can mail a link to.
  const exported = usePreviewExported();
  // The offer opens over the page, so the Markdown preview closes under it.
  // It says the article was copied, so the toast is for when it stays shut.
  const announce = (how: "copied" | "downloaded"): boolean => {
    const opened = exported?.(how) ?? false;
    if (opened) setPreview(null);
    return opened;
  };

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
      rememberCopyFormat(workspaceId, format);
      trackArticleCopied(articleId, format, surface);
      if (!announce("copied")) toast.success(done);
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
    announce("downloaded");
  };

  /** A link back to the draft, to the owner's own address. Never the text (app/actions/first-look-exits.ts). */
  const emailLink = async () => {
    const answer = await emailFirstArticle(workspaceId);
    if (!answer.ok) return void toast.error(answer.message);
    toast.success(answer.already ? `We already sent the link to ${answer.email}.` : `Sent a link to ${answer.email}.`);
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
        label={busy ? "Exporting…" : "Copy or export"}
        icon={<Icons.download size={13} />}
        disabled={busy}
        align="right"
        items={[
          { id: "copy-article", label: "Copy article", onSelect: () => copyArticle("export_menu") },
          ...(exported ? [{ id: "email-link", label: "Email me a link to it", onSelect: guard(emailLink) }] : []),
          ...(last === "markdown" ? [md, html] : [html, md]).map((item, i) => (i === 0 ? { ...item, section: "For developers" } : item)),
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
