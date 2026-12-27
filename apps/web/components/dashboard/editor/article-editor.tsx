"use client";

import layout from "./article-layout.module.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePreviewExported, usePreviewTrial } from "@/components/billing/preview-trial";
import { PreviewPublish, type PreviewDelivery } from "./preview-publish";
import posthog from "posthog-js";
import { trackStep } from "@/lib/onboarding/track-step";
import { useRouter } from "next/navigation";
import { useEditor, EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
// Without these the editor treats a stored table as an unknown node and drops
// it on the next save, which would turn a rendering bug into data loss.
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Placeholder from "@tiptap/extension-placeholder";
import { enrichmentNodes } from "@/components/dashboard/editor/enrichment-nodes";
import { toast } from "sonner";
import { Icons } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { ConnectPrompt } from "@/components/ui/connect-prompt";
import { ConnectCmsDialog } from "@/components/dashboard/connect-cms-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { PLATFORM_HINT, PLATFORM_LABEL, PLATFORM_CONNECT_TYPE, platformState } from "@/lib/cms/platforms";
import { updateArticle } from "@/app/actions/articles";
import { publishArticle, approveArticle, requestChanges, markPublishedManually, retryPublish, holdArticle, releaseHold } from "@/app/actions/publish";
import { renderArticleMarkdown } from "@/lib/publishing/export";
import type { Destination } from "@/lib/publishing/destinations";
import { IntegrationIcon } from "@/components/dashboard/integration-icon";
import { canRetryPublish, type LastPublish } from "@/lib/publishing/log";
import { publishVerb } from "@/lib/cms/publish-mode";
import { SchedulePicker } from "@/components/dashboard/editor/schedule-picker";
import { ResearchPanel, FactCheckPanel } from "@/components/dashboard/editor/research-panel";
import { WhyPanel } from "@/components/dashboard/editor/why-panel";
import { AuditPanel } from "@/components/dashboard/editor/audit-panel";
import { InternalLinksPanel } from "@/components/dashboard/editor/internal-links-panel";
import { IndexingStatus } from "@/components/dashboard/check-indexing-button";
import { inspectionFrom } from "@/lib/google/inspection";
import { TabRow } from "@/components/ui/tab-row";
import { auditArticle } from "@/lib/seo/article-audit";
import { removeTitleHeading } from "@/lib/content/on-page";
import { ArticleImage } from "@/lib/editor/image-node";
import { NO_CHANGES, pendingCount, pendingLabel, outlineOf, type PendingChanges } from "@/lib/editor/proposals";
import { EditorAiContext, type EditorMode } from "@/components/dashboard/editor/editor-ai-context";
import { MetaFields } from "@/components/dashboard/editor/meta-fields";
import { FeaturedImage, ImageNodeView } from "@/components/dashboard/editor/image-tools";
import { SelectionBar } from "@/components/dashboard/editor/selection-bar";
import { LinkPopover } from "@/components/dashboard/editor/link-popover";
import { RewritePanel } from "@/components/dashboard/editor/rewrite-panel";
import { rememberCopyFormat } from "@/lib/editor/copy-format";
import { copyRich, richArticle } from "@/lib/editor/copy-rich";
import type { CopySurface } from "@/lib/onboarding/step-props";
import { ExportMenu } from "@/components/dashboard/editor/export-menu";
import { trackArticleCopied, trackArticleOpened } from "@/lib/onboarding/article-events";
import { FoundOnSiteNotice, FoundOnSiteBlindNote } from "@/components/dashboard/editor/found-on-site-notice";
import { notFoundOnSite } from "@/app/actions/found-on-site";
import { blindNote, foundOnSiteView } from "@/lib/found-on-site/state";
import type { Article, Workspace, PublishingCadence, Integration } from "@/lib/types";

// The body's image node, drawn with the per-image toolbar. Defined once at
// module level: a new extension object on every render would rebuild the
// editor's schema each time.
const ArticleImageWithTools = ArticleImage.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});
import type { ScoringCheck } from "@/lib/seo/scoring";
import type { LinkTarget } from "@/lib/seo/link-resolver";
import type { TrafficValue } from "@/lib/queries/value";
import { describeOrganicValue, formatOrganicValue } from "@/lib/analytics/value";

/** Said when the browser refuses a clipboard write: it needs a focused, permitted page. */
const CLIPBOARD_REFUSED = "Could not reach the clipboard. Click into the page and try again.";

type Props = {
  article: Article;
  workspace: Workspace;
  cadence?: PublishingCadence | null;
  /** Cloud account with no active plan: the draft is theirs to read and
      edit, approving or publishing it is where the plan is asked for. */
  needsPlan?: boolean;
  previewDelivery?: PreviewDelivery | null;
  /**
   * The workspace's connected CMSs. These decide whether a Publish button
   * exists. `article.cms` used to, and only the manual New-article form ever
   * set it, so every generated draft was shown the copy-and-paste path even
   * with WordPress connected.
   */
  destinations?: Destination[];
  /**
   * The CMS integration rows, needed only so the connection dialog can open
   * over this page. Connecting from here never leaves the editor: a draft with
   * unsaved edits is a bad thing to navigate away from to fill in a form.
   */
  integrations?: Integration[];
  /**
   * How many live articles this site has for the draft to link to. Zero turns
   * the audit's "no internal links" from a defect into "nothing to point at
   * yet". Undefined when the page did not count.
   */
  linkableArticles?: number | null;
  /** The pages the draft was offered, so the sidebar can name where each link goes. */
  linkTargets?: LinkTarget[];
  /** Every page we can show exists; the audit's internal-link item reads this, not the offered slice. */
  knownPages?: { url: string }[];
  /** Internal links per article the site asked for in its output settings. */
  internalLinksWanted?: number | null;
  /**
   * The most recent publish_log row for this article. A failed one turns the
   * panel into the recovery path - the error, and a Retry that goes back
   * through the same connection - instead of a Publish button that has
   * quietly vanished because the status is 'error'.
   */
  lastPublish?: LastPublish | null;
  /**
   * What this article's clicks would have cost as ads, priced at its target
   * keyword. Null for anything not live: the page only asks for live
   * articles, because a draft has no clicks and a dash over it would read
   * as a verdict.
   */
  value?: TrafficValue | null;
  /**
   * When this article ships, read in the site's timezone ("Tue 10:00"): the
   * slot Approve gives a draft in review, or the one a scheduled article
   * holds (lib/publishing/ship-date.ts). Null where Approve takes no slot.
   */
  shipsAt?: string | null;
};

export function ArticleEditor({
  article,
  workspace,
  cadence,
  needsPlan = false,
  previewDelivery = null,
  destinations = [],
  integrations = [],
  linkableArticles,
  linkTargets = [],
  knownPages,
  internalLinksWanted = null,
  lastPublish = null,
  value = null,
  shipsAt = null,
}: Props) {
  const router = useRouter();
  const ask = usePreviewTrial();
  const exported = usePreviewExported();
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);
  // Live because the nightly check found it on the site, not because we
  // published it (lib/found-on-site). Null for everything else.
  const foundOnSite = foundOnSiteView(article);
  const [undoError, setUndoError] = useState<string | null>(null);
  // With nothing connected, the nightly check is the only way a copy the
  // person publishes by hand gets counted. When it cannot see the site, say
  // so here, where the draft is copied out, rather than leave "not published"
  // standing as a silent guess.
  const blind =
    destinations.length === 0 && !foundOnSite && article.status !== "live" ? blindNote(workspace, article.status) : null;

  // What the first analysis observed, so the empty state can name the platform
  // and its credential, or say plainly that the site runs nothing we can post
  // to. A detection is only ever a suggestion: the user still connects it.
  const platform = platformState(workspace);
  // Which connection this publish goes through. One connection needs no
  // choice; several get a picker, defaulting to the first, which is also what
  // the scheduler would pick.
  const [destinationId, setDestinationId] = useState<string | null>(destinations[0]?.id ?? null);
  const destination = destinations.find((d) => d.id === destinationId) ?? destinations[0] ?? null;
  // The connection dialog, opened in place from the Publish panel. `connectType`
  // is the tab it opens on, taken from what detection saw.
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectType, setConnectType] = useState<string | null>(null);
  function openConnect(type: string | null) {
    setConnectType(type);
    setConnectOpen(true);
  }
  const [generating, setGenerating] = useState(false);
  // Generation now has phases before any text appears. Without this the button
  // reads "Generating…" through a SERP round trip with nothing on screen.
  const [phase, setPhase] = useState<"idle" | "researching" | "writing" | "checking">("idle");

  // Review is read-only with the AI actions; Editor is direct editing. Both
  // stage changes; neither writes. Save is the one commit, below.
  const [mode, setMode] = useState<EditorMode>("review");
  const [pane, setPane] = useState<"article" | "rewrite" | "details">("article");
  const [reviewingRewrite, setReviewingRewrite] = useState(false);
  // The staged values of the fields outside the document. They start as what
  // was loaded and diverge as proposals are accepted or, in Editor mode, typed.
  const [title, setTitle] = useState(article.title);
  const [meta, setMeta] = useState(article.meta_description ?? "");
  const [featured, setFeatured] = useState<string | null>(article.featured_image_url);
  const [pending, setPending] = useState<PendingChanges>(NO_CHANGES);
  // The document as last saved (or as last applied), so "Discard edits" has
  // something to return to and "Apply to article" can tell whether anything
  // changed.
  const snapshot = useRef<string>("");
  // Typed since the snapshot. Kept as state (set from the update debounce)
  // rather than read off the ref in render, so the header can show it.
  const [dirty, setDirty] = useState(false);
  const documentRef = useRef<HTMLDivElement>(null);
  const publishRef = useRef<HTMLDivElement>(null);
  // Set once the editor exists; declared here so the editor's own callbacks
  // can reach it. An accepted body proposal counts as one change and becomes
  // the new snapshot, otherwise the same edit would be counted twice: once as
  // the proposal, once as "typed since the snapshot".
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const bumpBody = useCallback(() => {
    setPending((p) => ({ ...p, body: p.body + 1 }));
    const ed = editorRef.current;
    if (ed) {
      snapshot.current = JSON.stringify(ed.getJSON());
      setDirty(false);
    }
  }, []);

  // Which sidebar tab is showing. "draft" is everything that was here before:
  // why it exists, its scores, the fact check, research and publishing. "audit"
  // is what it is missing, computed from the text on screen.
  const [sidebarTab, setSidebarTab] = useState<"draft" | "audit">("draft");
  // The document as HTML, refreshed shortly after each edit so the audit tracks
  // what is on screen rather than what was saved at generation time. The
  // persisted scores go stale the moment a reviewer starts editing; this does
  // not.
  const [docHtml, setDocHtml] = useState("");
  const auditTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Use stored Tiptap JSON content if available, otherwise show placeholder
  const initialContent = article.content
    ? article.content
    : `<h1>${article.title}</h1><p>Start writing your article about <strong>${article.keyword}</strong>…</p>`;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      ArticleImageWithTools,
      Placeholder.configure({ placeholder: "Start writing…" }),
      // Images, video embeds, inline charts and heading ids from the enrichment
      // pipeline. Without these Tiptap drops the whole document on load.
      ...enrichmentNodes,
    ],
    content: initialContent,
    // Review mode first. Editor mode flips this on.
    editable: false,
    // Required under the App Router. Without it Tiptap builds an editor during
    // the server render, throws "SSR has been detected", and React recovers by
    // discarding the server tree and re-rendering the whole route on the
    // client. The page still appears, which is why this went unnoticed, but
    // every load was erroring into the boundary and losing the server render.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[400px]",
      },
    },
    onCreate: ({ editor }) => {
      setDocHtml(editor.getHTML());
      snapshot.current = JSON.stringify(editor.getJSON());
    },
    onUpdate: ({ editor }) => {
      // The audit re-reads the document a beat after typing stops: short,
      // because nothing is written; it only has to avoid serialising the whole
      // document on every keystroke. There is no auto-save any more. Every
      // change, typed or proposed, is staged until the Save button, which is
      // the one place the article is written from this screen.
      if (auditTimer.current) clearTimeout(auditTimer.current);
      auditTimer.current = setTimeout(() => {
        setDocHtml(editor.getHTML());
        setDirty(JSON.stringify(editor.getJSON()) !== snapshot.current);
      }, 300);
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Opened, and from where (onboarding.step): the funnel after the trial.
  useEffect(() => {
    trackArticleOpened(article.id);
  }, [article.id]);

  useEffect(() => {
    editor?.setEditable(mode === "editor");
  }, [editor, mode]);

  // Editor mode's two buttons. Apply keeps what was typed and counts it as
  // one change; Discard returns to the snapshot. Neither writes.
  const applyEdits = useCallback(() => {
    if (!editor) return;
    const now = JSON.stringify(editor.getJSON());
    if (now === snapshot.current) {
      toast.info("Nothing typed since the last apply.");
      return;
    }
    snapshot.current = now;
    setDirty(false);
    bumpBody();
    toast.success("Applied. Save to keep it.");
  }, [editor, bumpBody]);
  const discardEdits = useCallback(() => {
    if (!editor || !snapshot.current) return;
    editor.commands.setContent(JSON.parse(snapshot.current), { emitUpdate: false });
    setDocHtml(editor.getHTML());
    setDirty(false);
  }, [editor]);

  /** The whole-article rewrite, accepted: swap the body, count it once. */
  const replaceBody = useCallback(
    (html: string) => {
      if (!editor) return;
      editor.commands.setContent(html, { emitUpdate: false });
      snapshot.current = JSON.stringify(editor.getJSON());
      setDocHtml(editor.getHTML());
      setDirty(false);
      bumpBody();
      setPane("article");
    },
    [editor, bumpBody],
  );

  // Accepted proposals stage the field; typing in Editor mode does the same.
  const stageTitle = useCallback(
    (next: string) => {
      setTitle(next);
      setPending((p) => ({ ...p, title: next !== article.title }));
    },
    [article.title],
  );
  const stageMeta = useCallback(
    (next: string) => {
      setMeta(next);
      setPending((p) => ({ ...p, meta: next !== (article.meta_description ?? "") }));
    },
    [article.meta_description],
  );
  const stageFeatured = useCallback(
    (next: string | null) => {
      setFeatured(next);
      setPending((p) => ({ ...p, featuredImage: next !== article.featured_image_url }));
    },
    [article.featured_image_url],
  );

  // The one write. Typed edits not yet applied go too: a person who pressed
  // Save meant what is on screen.
  const handleSave = useCallback(async () => {
    if (!editor) return;
    setSaving(true);
    try {
      const json = editor.getJSON();
      const wordCount = editor.getText().split(/\s+/).filter(Boolean).length;
      const saved = await updateArticle(article.id, {
        content: json,
        title: title.trim() || article.title,
        meta_description: meta.trim() || null,
        featured_image_url: featured,
        word_count: wordCount,
      });
      snapshot.current = JSON.stringify(json);
      setPending(NO_CHANGES);
      setDirty(false);
      // An approval is of the text as it was; an edit sends it back.
      if (previewDelivery) {
        trackStep("preview_draft_saved", { articleId: article.id });
        posthog.capture("preview_draft_saved", { workspace_id: workspace.id });
      }
      toast.success(saved.sentBackToReview ? "Saved. It is back in Review: approve it again to publish this version." : "Saved");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }, [editor, article.id, article.title, title, meta, featured, router, previewDelivery, workspace.id]);

  const outline = useMemo(() => outlineOf(docHtml), [docHtml]);
  const aiContext = useMemo(
    () => ({ articleId: article.id, mode, outline, docHtml, onBodyChange: bumpBody }),
    [article.id, mode, outline, docHtml, bumpBody],
  );
  // Typed-but-unapplied edits count as one change: Save takes them too.
  const changes = pendingCount(pending) + (dirty ? 1 : 0);
  // Approve, publish and retry send the saved version, not what is on screen.
  // The header hides its shortcut while this is true; the rail disables its
  // buttons and says why.
  const unsaved = changes > 0 || saving;
  const getHtml = useCallback(() => editor?.getHTML() ?? "", [editor]);

  const handleAskAI = useCallback(async () => {
    if (ask) return ask("draft");
    setGenerating(true);

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: workspace.id,
          keyword: article.keyword,
          title: article.title,
          // Generate into this article rather than a new one. Without it the
          // run created a second article and left this one empty.
          articleId: article.id,
        }),
      });

      if (!res.ok) throw new Error("Generation failed");

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No stream");

      const decoder = new TextDecoder();
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });
        const lines = text.split("\n");

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const data = JSON.parse(line.slice(6));
            if (data.type === "researching") {
              setPhase("researching");
            } else if (data.type === "research") {
              const unavailable = (data.layers ?? []).filter(
                (l: { status: string }) => l.status !== "ok",
              );
              toast.success(
                `Researched: ${data.competitors} ranking pages, ${data.questions} questions, ${data.intent} intent`,
                unavailable.length
                  ? {
                      description: `Not available: ${unavailable
                        .map((l: { id: string }) => l.id)
                        .join(", ")}`,
                    }
                  : undefined,
              );
            } else if (data.type === "chunk") {
              setPhase("writing");
              accumulated += data.html;
              // Feed into editor.
              //
              // `emitUpdate: false` matters: setContent fires Tiptap's
              // onUpdate by default, and onUpdate debounce-saves the document
              // back to this same article. Left on, the client's 2s save races
              // the server's final write of the same run and can land after
              // it, overwriting the saved title, scores and fact checks with a
              // half-streamed body.
              if (editor) {
                editor.commands.setContent(accumulated, { emitUpdate: false });
              }
              // With onUpdate suppressed the audit would not see the streamed
              // text; feed it directly.
              setDocHtml(accumulated);
            } else if (data.type === "factcheck") {
              setPhase("checking");
              if (data.verdict === "high_risk") {
                toast.warning(data.summary, {
                  description: "Review the flagged claims before approving.",
                });
              }
            } else if (data.type === "complete") {
              // Generation wrote to this article, so there is nowhere to
              // navigate: pick up the server's status, scores and word count
              // and leave the editor - and the text just streamed into it -
              // standing.
              router.refresh();
            } else if (data.type === "error") {
              throw new Error(data.error);
            }
          } catch {
            // Skip malformed SSE lines
          }
        }
      }
    } catch (err) {
      console.error("AI generation error:", err);
      toast.error(err instanceof Error ? err.message : "Generation failed");
    } finally {
      setGenerating(false);
      setPhase("idle");
    }
  }, [ask, workspace.id, article.id, article.keyword, article.title, editor, router]);

  /**
   * Select a flagged claim inside the document.
   *
   * Searches the claim fragment ("73%") rather than the whole sentence: a
   * sentence with bold or a link inside it spans several text nodes and would
   * never match as one string, whereas the fragment is short enough to sit in
   * a single node.
   */
  const locateInEditor = useCallback(
    (needle: string) => {
      if (!editor) return;

      let found: { from: number; to: number } | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found) return false;
        if (!node.isText || !node.text) return;
        const idx = node.text.indexOf(needle);
        if (idx >= 0) found = { from: pos + idx, to: pos + idx + needle.length };
      });

      if (found) {
        setPane("article");
        const selection = found;
        requestAnimationFrame(() => {
          if (!editor.isDestroyed) editor.chain().focus().setTextSelection(selection).scrollIntoView().run();
        });
      } else {
        toast.info(`"${needle}" is no longer in the article`);
      }
    },
    [editor],
  );

  const handlePublish = useCallback(async () => {
    setPublishing(true);
    try {
      const result = await publishArticle(article.id, destination?.id);
      toast.success(
        // The WordPress plugin can hold a post as a draft on its own side
        // (result.status), and the core then leaves the article Approved.
        result.publishMode === "draft" || result.status === "draft"
          ? `Saved as a draft on ${destination?.label ?? "the CMS"}`
          : destination ? `Published to ${destination.label}` : "Article published",
        result?.url ? { description: result.url } : undefined,
      );
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to publish article");
    } finally {
      setPublishing(false);
    }
  }, [article.id, destination, router]);

  // Same connection the failed attempt used - the action reads it off the log
  // - so this is not a chance to pick a different one.
  const handleRetry = useCallback(async () => {
    setPublishing(true);
    try {
      const result = await retryPublish(article.id);
      toast.success(
        result.publishMode === "draft" || result.status === "draft" ? "Saved as a draft this time" : "Published this time",
        result?.url ? { description: result.url } : undefined,
      );
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The retry failed too");
    } finally {
      setPublishing(false);
    }
  }, [article.id, router]);
  const retryable = canRetryPublish(lastPublish, article.status);

  // Both render from what is on screen right now, synchronously inside the
  // click, so the clipboard write stays within the user gesture Safari
  // requires. Markdown is the file a git publish would commit, front matter
  // included; HTML is for pasting into a CMS we have no adapter for.
  const copyToClipboard = useCallback(async (text: string, done: string, format: "markdown" | "html") => {
    try {
      await navigator.clipboard.writeText(text);
      rememberCopyFormat(workspace.id, format);
      trackArticleCopied(article.id, format, "publish_panel");
      // The free preview's offer says it was copied; otherwise the toast does.
      if (!exported?.("copied")) toast.success(done);
    } catch {
      // Clipboard access needs a focused, permitted document; when it is
      // refused, say so rather than claiming a copy that did not happen.
      toast.error(CLIPBOARD_REFUSED);
    }
  }, [article.id, workspace.id, exported]);
  // The formatted article, for pasting into a page editor. Like the two
  // files, it takes what is on screen, unsaved edits included.
  const copyArticle = useCallback(async (surface: CopySurface) => {
    try {
      await copyRich(richArticle(editor?.getHTML() ?? "", `https://${workspace.domain}`));
      trackArticleCopied(article.id, "rich", surface);
      if (!exported?.("copied")) toast.success("Article copied. Paste it into your website’s editor.");
    } catch {
      toast.error(CLIPBOARD_REFUSED);
    }
  }, [article.id, workspace.domain, editor, exported]);
  const copyHtml = useCallback(
    () => copyToClipboard(editor?.getHTML() ?? "", "Copied the article as HTML.", "html"),
    [editor, copyToClipboard],
  );
  const getMarkdown = useCallback(() => {
    return renderArticleMarkdown(
      {
        title,
        slug: article.slug,
        html: editor?.getHTML() ?? "",
        metaDescription: meta || null,
        keyword: article.keyword,
        featuredImageUrl: featured,
        publishedAt: article.published_at,
      },
      `https://${workspace.domain}`,
    );
  }, [editor, article, title, meta, featured, workspace.domain]);
  const copyMarkdown = () => copyToClipboard(getMarkdown(), "Copied the article as Markdown, front matter included.", "markdown");

  /**
   * The two ways out for a site we cannot post to. Rendered both before and
   * after approval: it used to appear only once the article was approved,
   * which left a user with no CMS looking at a panel whose single button said
   * "Connect a CMS" and no sign that approving was safe.
   */
  const copyPair = (
    <div className="grid grid-cols-2 gap-2">
      <Button size="sm" className="col-span-2 justify-center" onClick={() => copyArticle("publish_panel")}>
        <Icons.articles size={13} />
        Copy article
      </Button>
      <Button size="sm" variant="ghost" className="justify-center" onClick={copyMarkdown}>
        <Icons.download size={13} />
        Copy as Markdown
      </Button>
      <Button size="sm" variant="ghost" className="justify-center" onClick={copyHtml}>
        <Icons.download size={13} />
        Copy as HTML
      </Button>
    </div>
  );

  /** Bring the rail's Publish section into view: where the next step lives. */
  const showPublish = useCallback(() => {
    setPane("details");
    setSidebarTab("draft");
    requestAnimationFrame(() => publishRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, []);

  const handleApprove = useCallback(async () => {
    setPublishing(true);
    try {
      const { status } = await approveArticle(article.id);
      toast.success(
        status === "scheduled"
          ? `Approved. It ships ${shipsAt ?? "at the next publishing slot"}; change the date in Publish.`
          : destinations.length > 0
            ? "Approved. Publish it whenever you are ready."
            : "Approved. Copy it out, publish it on your site, then paste the URL back here.",
      );
      showPublish();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to approve article");
    } finally {
      setPublishing(false);
    }
  }, [article.id, destinations.length, shipsAt, showPublish, router]);

  const handleHold = useCallback(async () => {
    setPublishing(true);
    try {
      await holdArticle(article.id);
      toast.success("Held. It waits for someone to approve it.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not hold the draft");
    } finally {
      setPublishing(false);
    }
  }, [article.id, router]);

  const handleReleaseHold = useCallback(async () => {
    setPublishing(true);
    try {
      await releaseHold(article.id);
      toast.success("Released. The rule may publish it after its hold.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not release the hold");
    } finally {
      setPublishing(false);
    }
  }, [article.id, router]);

  const handleRequestChanges = useCallback(async () => {
    setPublishing(true);
    try {
      await requestChanges(article.id);
      toast.success("Sent back for changes");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send back");
    } finally {
      setPublishing(false);
    }
  }, [article.id, router]);

  // Pure and cheap: a handful of regexes over the HTML. Memoised on the
  // document and the article facts it reads, so a sidebar re-render for any
  // other reason does not recompute it.
  const audit = useMemo(
    () =>
      // The staged title, description and image, not the saved ones: the
      // audit should answer for what the person is about to save.
      auditArticle({
        // As it will publish: the publisher takes the title's <h1> out of the
        // body, and the title is the page's H1 (lib/content/on-page.ts).
        html: removeTitleHeading(docHtml, title).html,
        titleIsPageH1: true,
        keyword: article.keyword,
        siteDomain: workspace.domain,
        title,
        metaDescription: meta || null,
        slug: article.slug,
        featuredImageUrl: featured,
        linkableArticles,
        // The pool this draft was offered, so a same-domain link to a page
        // not in it fails the item rather than counting towards a pass.
        knownPages: knownPages ?? linkTargets,
        linkChecks: article.link_checks,
        // Prose items read the site's language; one the locale contract does
        // not describe gets "not checked" rather than English rules.
        language: workspace.language,
      }),
    [
      docHtml,
      article.keyword,
      title,
      meta,
      article.slug,
      featured,
      article.link_checks,
      workspace.domain,
      workspace.language,
      linkableArticles,
      knownPages,
      linkTargets,
    ],
  );
  const auditOpen = audit.counts.fail + audit.counts.warn;

  const editing = mode === "editor";

  /**
   * The page's one decision, in the header beside Save: approve, then
   * publish. It lived only at the bottom of the rail, under six sections and
   * a screen below the fold on a laptop, while the header offered a disabled
   * "Generate draft". The rail keeps the full controls; this is the shortcut
   * to them. Hidden while there are unsaved edits, because approving takes
   * the saved version: Save comes first, then this returns.
   */
  const nextStep =
    foundOnSite || changes > 0 ? null : previewDelivery ? (
      <Button size="sm" variant="accent" onClick={showPublish}>
        {previewDelivery === "available" ? "Publish options" : "Delivery status"}
      </Button>
    ) : article.status === "review" && needsPlan ? (
      <Link
        href="/settings/billing"
        className="ml-1 inline-flex items-center rounded-[7px] border border-accent bg-accent px-[9px] py-[5px] text-[12.5px] font-medium text-white hover:bg-accent-2"
      >
        Choose a plan to approve
      </Link>
    ) : article.status === "review" ? (
      <Button size="sm" variant="accent" className="ml-1" onClick={handleApprove} disabled={publishing}>
        <Icons.check size={13} />
        {publishing ? "Approving…" : shipsAt ? `Approve · ships ${shipsAt}` : "Approve"}
      </Button>
    ) : article.status === "approved" && destinations.length > 0 && !retryable && !needsPlan ? (
      <Button size="sm" variant="accent" className="ml-1" onClick={handlePublish} disabled={publishing}>
        {publishing
          ? destination?.publishMode === "draft" ? "Saving…" : "Publishing…"
          : publishVerb(destination?.publishMode, destination?.label ?? "CMS")}
      </Button>
    ) : article.status === "approved" && destinations.length === 0 ? (
      <Button size="sm" variant="accent" className="ml-1" onClick={showPublish}>
        Publish it yourself
      </Button>
    ) : null;

  return (
    <EditorAiContext.Provider value={aiContext}>
    <div className={layout.shell}>
      {/* Keep all panes mounted so switching views preserves edits and proposals. */}
      <div className={layout.switcher} role="group" aria-label="Article panels">
        {([["article", "Article"], ["details", "Checks & publish"], ["rewrite", "Rewrite"]] as const).map(([id, label]) => (
          <button type="button" key={id} aria-pressed={pane === id} onClick={() => setPane(id)}>
            {label}
          </button>
        ))}
      </div>
    <div className={layout.panes} data-pane={pane} data-reviewing={reviewingRewrite}>
      {/* Rewrite panel: the whole-article proposal, reviewed hunk by hunk.
          It gets more room while a review is open so blocks read as prose. */}
      <RewritePanel
        articleId={article.id}
        getHtml={getHtml}
        onReplace={replaceBody}
        onReviewingChange={setReviewingRewrite}
        className={layout.rewrite}
      />

      {/* Editor pane */}
      <div className={layout.article}>
        {/* Header: mode, formatting (Editor mode only), changes, export, save */}
        <div className={layout.toolbar}>
          <div className="mr-3 inline-flex rounded-[7px] border border-line bg-panel p-0.5" role="tablist" aria-label="Mode">
            {(["review", "editor"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  mode === m ? "bg-bg text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]" : "text-ink-3 hover:text-ink"
                }`}
              >
                {m === "review" ? "Review" : "Editor"}
              </button>
            ))}
          </div>
          {/* Formatting only where it can act: in Review mode these were five
              disabled buttons taking the room the Approve button needs. */}
          {editing && (
            <>
              <ToolbarBtn icon={<Icons.h1 size={14} />} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()} active={editor?.isActive("heading")} />
              <ToolbarBtn icon={<Icons.bold size={14} />} onClick={() => editor?.chain().focus().toggleBold().run()} active={editor?.isActive("bold")} />
              <ToolbarBtn icon={<Icons.italic size={14} />} onClick={() => editor?.chain().focus().toggleItalic().run()} active={editor?.isActive("italic")} />
              <ToolbarBtn icon={<Icons.list size={14} />} onClick={() => editor?.chain().focus().toggleBulletList().run()} active={editor?.isActive("bulletList")} />
              <ToolbarBtn
                icon={<Icons.link size={14} />}
                active={editor?.isActive("link")}
                onClick={() => {
                  if (!editor) return;
                  if (editor.isActive("link")) {
                    // Selecting into the link opens the Edit URL popover.
                    editor.chain().focus().extendMarkRange("link").run();
                    return;
                  }
                  if (editor.state.selection.empty) {
                    toast.info("Select the words to link first.");
                    return;
                  }
                  editor.chain().focus().setLink({ href: "https://" }).extendMarkRange("link").run();
                }}
              />
            </>
          )}
          <div className="flex-1" />
          <span className="mr-2 font-mono text-[11px] text-accent-ink" aria-live="polite">
            {changes === 0 ? "" : pendingLabel({ ...NO_CHANGES, body: changes })}
          </span>
          {/* Parked, not removed: the streaming first-draft generation behind
              this works and is exercised by /api/generate. Turning it off in
              the editor is a product decision, so the handler stays wired and
              the button simply cannot be pressed. Shown only on an empty
              document, the one place "Generate draft" means anything: on a
              written draft it was a dead button beside Save. */}
          {editor?.isEmpty && (
            <Button size="sm" variant="ghost" onClick={handleAskAI} disabled title="Coming soon">
              {phase === "researching"
                ? "Researching…"
                : phase === "writing"
                  ? "Writing…"
                  : phase === "checking"
                    ? "Checking claims…"
                    : generating
                      ? "Generating…"
                      : "Generate draft"}
            </Button>
          )}
          <ExportMenu
            workspaceId={workspace.id}
            getMarkdown={getMarkdown}
            articleId={article.id}
            getHtml={getHtml}
            copyArticle={copyArticle}
            title={title}
            metaDescription={meta || null}
            featuredImageUrl={featured}
          />
          <Button
            size="sm"
            variant={nextStep && changes === 0 ? "ghost" : "primary"}
            onClick={handleSave}
            disabled={saving || changes === 0}
            className={!editing && !saving && changes === 0 ? "hidden sm:inline-flex ml-1" : "ml-1"}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          {nextStep}
        </div>

        {/* Editor mode: the typed-edit session's two buttons. */}
        {editing && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-1.5 text-[12px] text-ink-3">
            <Icons.edit size={12} />
            <span>Editing directly. Click a link to edit its URL; alt text sits under each image.</span>
            <div className="flex-1" />
            <Button size="sm" variant="ghost" onClick={discardEdits}>
              Discard edits
            </Button>
            <Button size="sm" onClick={applyEdits}>
              Apply to article
            </Button>
          </div>
        )}

        {/* Document */}
        <div ref={documentRef} className="relative flex-1 overflow-y-auto scroll">
          <div className="max-w-[720px] mx-auto px-4 sm:px-8 py-6 pb-20 [overflow-wrap:anywhere]">
            <details className="mb-4 border-b border-line" open={editing || undefined}>
              <summary className="cursor-pointer py-3 text-sm font-medium text-ink-2">
                Title, description &amp; featured image
              </summary>
              <MetaFields
                articleId={article.id}
                title={title}
                meta={meta}
                editable={editing}
                outline={outline}
                onTitle={stageTitle}
                onMeta={stageMeta}
              />
              <FeaturedImage articleId={article.id} url={featured} onChange={stageFeatured} />
            </details>
            <div className="[&_.ProseMirror_h1]:text-[32px] [&_.ProseMirror_h1]:font-semibold [&_.ProseMirror_h1]:tracking-[-0.02em] [&_.ProseMirror_h1]:leading-[1.15] [&_.ProseMirror_h1]:mb-3.5 [&_.ProseMirror_h2]:text-xl [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:mt-7 [&_.ProseMirror_h2]:mb-2.5 [&_.ProseMirror_p]:text-[14.5px] [&_.ProseMirror_p]:leading-[1.65] [&_.ProseMirror_p]:mb-3.5 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-5 [&_.ProseMirror_ol]:mb-3.5 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-5 [&_.ProseMirror_ul]:mb-3.5 [&_.ProseMirror_li]:mb-1.5 [&_.ProseMirror_strong]:font-semibold [&_.ProseMirror_em]:italic [&_.ProseMirror_a]:text-accent-ink [&_.ProseMirror_a]:border-b [&_.ProseMirror_a]:border-accent-soft [&_.ProseMirror_.is-editor-empty:first-child::before]:text-ink-4 [&_.ProseMirror_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)] [&_.ProseMirror_.is-editor-empty:first-child::before]:float-left [&_.ProseMirror_.is-editor-empty:first-child::before]:h-0 [&_.ProseMirror_.is-editor-empty:first-child::before]:pointer-events-none">
              <EditorContent editor={editor} />
            </div>
          </div>
          <SelectionBar editor={editor} container={documentRef} />
          <LinkPopover editor={editor} container={documentRef} enabled={editing} />
        </div>
      </div>

      {/* Right sidebar — SEO panel */}
      <aside className={layout.details}>
        {/* Two tabs, two questions. "Draft" is why this exists and whether it
            ships; "Audit" is what it is missing. The audit count on the tab is
            the number of open items, so a reviewer on the first tab can see
            there is something on the second. */}
        <TabRow
          className="sticky top-0 z-[1] px-3 bg-panel"
          activeTab={sidebarTab}
          onChange={(id) => setSidebarTab(id as "draft" | "audit")}
          tabs={[
            { id: "draft", label: "Draft" },
            { id: "audit", label: "SEO audit", count: auditOpen > 0 ? auditOpen : undefined },
          ]}
        />

        <div className="p-6">
        {sidebarTab === "audit" && <AuditPanel audit={audit} onLocate={locateInEditor} />}

        {sidebarTab === "draft" && (
        <>
        {/* Publish to. First, because it holds the one decision this page
            exists for: approve, then publish. It sat last, under six
            sections, a screen below the fold on a laptop. */}
        <div ref={publishRef} className="scroll-mt-14">
        <SidebarSection title="Publish to">
          {unsaved && !foundOnSite && article.status !== "live" && (
            <p className="mb-2.5 text-[12px] leading-[1.45] text-ink-2">
              Save your edits first. Approving and publishing send the saved version.
            </p>
          )}
          {previewDelivery && !foundOnSite ? (
            <PreviewPublish article={article} destinations={destinations} delivery={previewDelivery}
              disabled={unsaved || publishing} connect={() => openConnect(null)} />
          ) : (
          <>
          {foundOnSite ? (
            <FoundOnSiteNotice
              view={foundOnSite}
              pending={publishing}
              error={undoError}
              onUndo={async () => {
                setPublishing(true);
                setUndoError(null);
                try {
                  await notFoundOnSite(article.id);
                  toast.success("Put back as it was. That page will not be matched to this article again.");
                  router.refresh();
                } catch (err) {
                  setUndoError(err instanceof Error ? err.message : "Could not undo it");
                } finally {
                  setPublishing(false);
                }
              }}
            />
          ) : destinations.length > 0 ? (
            <>
              {destinations.length === 1 ? (
                <div className="flex items-center gap-2.5 p-2.5 bg-bg border border-line rounded-[7px]">
                  <IntegrationIcon
                    id={destinations[0].integrationId}
                    name={destinations[0].label}
                    size={28}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-medium truncate">
                      {destinations[0].label} — {workspace.domain}
                    </div>
                  </div>
                  <StatusPill
                    status="on"
                    label={
                      article.status === "live"
                        ? lastPublish?.status === "success" && lastPublish.publish_mode === "draft"
                          ? "Draft on CMS"
                          : "Live"
                        : "Connected"
                    }
                  />
                </div>
              ) : (
                <label className="block">
                  <span className="mb-1 block font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-ink-3">
                    Destination
                  </span>
                  <select
                    value={destination?.id ?? ""}
                    onChange={(e) => setDestinationId(e.target.value)}
                    disabled={article.status === "live"}
                    aria-label="Publishing destination"
                    className="w-full px-2.5 py-2 bg-bg border border-line rounded-[7px] text-[13px] focus:outline-0 focus:border-accent"
                  >
                    {destinations.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {article.status === "approved" && needsPlan && (
                <Link
                  href="/settings/billing"
                  className="mt-3 block w-full rounded-[7px] bg-accent px-3 py-2 text-center text-[13px] font-medium text-white hover:bg-accent-2"
                >
                  Choose a plan to publish
                </Link>
              )}
              {/*
                The recovery path. Shown for an approved article whose last
                attempt failed, and for an 'error' article - which the cron
                leaves behind and which otherwise had no button at all.
              */}
              {retryable && !needsPlan && (
                <div className="mt-3 rounded-[7px] border border-[var(--err)]/40 bg-[var(--err)]/5 p-2.5">
                  <div className="text-[12px] font-medium text-[var(--err)]">Last publish failed</div>
                  {lastPublish?.error && (
                    <div className="mt-1 text-[12px] text-ink-2 break-words leading-[1.45]">
                      {lastPublish.error}
                    </div>
                  )}
                  <Button
                    size="sm"
                    className="w-full justify-center mt-2"
                    onClick={handleRetry}
                    disabled={publishing || unsaved}
                  >
                    {publishing ? "Retrying…" : "Retry publish"}
                  </Button>
                </div>
              )}
              {article.status === "approved" && !needsPlan && (
                <>
                  {!retryable && (
                    <Button
                      size="sm"
                      className="w-full justify-center mt-3"
                      onClick={handlePublish}
                      disabled={publishing || unsaved}
                    >
                      {publishing
                        ? destination?.publishMode === "draft" ? "Saving…" : "Publishing…"
                        : publishVerb(destination?.publishMode, destination?.label ?? "CMS")}
                    </Button>
                  )}
                  <button
                    type="button"
                    className="w-full text-center mt-2 text-[12px] text-ink-3 hover:text-ink transition-colors disabled:opacity-50"
                    onClick={handleRequestChanges}
                    disabled={publishing}
                  >
                    Request changes
                  </button>
                </>
              )}
              <SchedulePicker article={article} cadence={cadence ?? null} shipsAt={shipsAt} locked={unsaved} />
              {/* Approving takes the next slot now; this is the way out of
                  waiting for it, which the Publish button used to be. */}
              {article.status === "scheduled" && !needsPlan && !retryable && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="w-full justify-center mt-2"
                  onClick={handlePublish}
                  disabled={publishing || unsaved}
                >
                  {publishing
                    ? destination?.publishMode === "draft" ? "Saving…" : "Publishing…"
                    : `${publishVerb(destination?.publishMode, destination?.label ?? "CMS")} now`}
                </Button>
              )}
            </>
          ) : platform.state === "matched" ? (
            // The analysis recognised the platform: name it and open the
            // connection dialog on its tab, credential named in the hint.
            <ConnectPrompt
              icon="integrations"
              service={`Looks like ${PLATFORM_LABEL[platform.platform]}`}
              title="No publishing destination yet"
              body={`${PLATFORM_HINT[platform.platform]} Approve the draft whenever you are ready; nothing publishes on its own either way.`}
              onClick={() => openConnect(PLATFORM_CONNECT_TYPE[platform.platform] ?? null)}
              cta={
                PLATFORM_CONNECT_TYPE[platform.platform]
                  ? `Connect ${PLATFORM_LABEL[platform.platform]}`
                  : "See the options"
              }
            />
          ) : platform.state === "checked" ? (
            // We fetched the site and nothing matched, which is the honest
            // answer for a hand-built or headless site. Saying so beats a
            // sixteen-tile grid: the options are three, and the first of them
            // appears in this panel the moment the draft is approved.
            <ConnectPrompt
              icon="integrations"
              title={`No CMS found on ${workspace.domain}`}
              body={`We fetched ${workspace.domain} on ${new Date(platform.checkedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} and saw nothing we can post to directly. Sites like this publish by hand, by webhook, or from a git repository: approve the draft and copy it as Markdown or HTML below, or connect a webhook or repository.`}
              onClick={() => openConnect("webhook")}
              cta="Connect a webhook or repository"
            />
          ) : (
            <ConnectPrompt
              icon="integrations"
              title="No publishing destination yet"
              body="Two ways out of here: connect a CMS and the draft can go out from this panel, or approve it and take the file — Markdown or HTML — to publish wherever you already do. Nothing publishes on its own either way."
              onClick={() => openConnect(null)}
              cta="Connect a CMS"
            />
          )}
          {blind && <FoundOnSiteBlindNote text={blind} />}

          {article.status === "review" && needsPlan && (
            <div className="mt-3">
              <Link
                href="/settings/billing"
                className="block w-full rounded-[7px] bg-accent px-3 py-2 text-center text-[13px] font-medium text-white hover:bg-accent-2"
              >
                Choose a plan to approve
              </Link>
              <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">
                This draft is yours to read and edit. Nothing has been charged; approving and
                publishing need a plan, and you cancel it yourself from the billing page.
              </p>
            </div>
          )}
          {article.status === "review" && !needsPlan && (
            <>
              <Button
                size="sm"
                className="w-full justify-center mt-3"
                onClick={handleApprove}
                disabled={publishing || unsaved}
              >
                {publishing ? "Approving…" : shipsAt ? `Approve · ships ${shipsAt}` : "Approve for publishing"}
              </Button>
              {/* Approve stays available with nothing connected on purpose. The
                  manual path — copy the file, publish it yourself, paste the
                  URL back — only unlocks after approval, so gating approval on
                  a connection would strand every site that will never have one:
                  a headless build, a repo-published site, a hand-written app. */}
              {destinations.length === 0 && (
                <div className="mt-2 flex flex-col gap-2">
                  <div className="text-[12px] text-ink-3 leading-relaxed">
                    Or take the file and publish it yourself — you can paste the URL
                    back here once it is live.
                  </div>
                  {copyPair}
                </div>
              )}
            </>
          )}
          {/* No connection, and the site may have nothing to connect: a hand-
              built app, or a Next.js, Astro or Hugo build that publishes from
              a repository. Rather than leave an approved article stranded,
              hand over the file in the shape the site wants and record where
              it went. A URL is required because without one there is no
              evidence it is anywhere. */}
          {/* An automatic approval is attributed, and says so where the
              article is read: the rule's owner is `approved_by`, the mode is
              `approval_kind` (migration 079). A draft waiting on its hold
              window says when it will go, so "it published without me" is a
              sentence nobody can say. */}
          {article.approval_kind === "auto" && article.approved_at && (
            <div className="mt-3 text-[12px] text-ink-3 leading-relaxed">
              Approved automatically on {new Date(article.approved_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })},
              under the publishing rule set in this workspace&rsquo;s settings.
            </div>
          )}
          {article.status === "review" && article.auto_approve_after && !article.held_by && (
            <div className="mt-3 flex flex-col gap-2">
              <div className="text-[12px] text-ink-3 leading-relaxed">
                Publishes on its own after {new Date(article.auto_approve_after).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} unless held.
                {article.auto_approve_hold_reason && article.auto_approve_hold_reason !== "held by a person" && !article.auto_approve_hold_reason.startsWith("hold window") && (
                  <> Currently not approved: {article.auto_approve_hold_reason}.</>
                )}
              </div>
              <Button size="sm" variant="ghost" className="justify-center" disabled={publishing} onClick={handleHold}>
                Hold this one
              </Button>
            </div>
          )}
          {article.status === "review" && article.held_by && (
            <div className="mt-3 flex flex-col gap-2">
              <div className="text-[12px] text-ink-3 leading-relaxed">
                Held by a person; it will not publish until someone approves it.
              </div>
              {article.auto_approve_after && (
                <Button size="sm" variant="ghost" className="justify-center" disabled={publishing} onClick={handleReleaseHold}>
                  Release the hold
                </Button>
              )}
            </div>
          )}
          {article.status === "approved" && destinations.length === 0 && (
            <div className="mt-3 flex flex-col gap-2">
              <div className="text-[12px] text-ink-3 leading-relaxed">
                Approved. Publish it yourself and paste the URL, or connect a destination
                above to have it go out from here.
              </div>
              {/* A Next.js site reading the blog API (@altorank/next-blog)
                  shows live articles only, and an article becomes live here:
                  the page exists once this is marked, at the slug below. */}
              <div className="text-[12px] text-ink-3 leading-relaxed">
                On a site using the AltoRank blog API, marking it published is what puts it on
                the site: enter the address it will have, <code className="font-mono text-[11.5px] break-all">https://{workspace.domain}/blog/{article.slug}</code>,
                and it appears at the site&apos;s next refresh.
              </div>
              {copyPair}
              <input
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder={`https://${workspace.domain}/blog/${article.slug}`}
                aria-label="Published URL"
                className="w-full px-2.5 py-1.5 bg-bg border border-line rounded-[6px] text-[12.5px]"
              />
              <Button
                size="sm"
                className="justify-center"
                disabled={publishing || !manualUrl.trim()}
                onClick={async () => {
                  setPublishing(true);
                  setManualError(null);
                  try {
                    await markPublishedManually(article.id, manualUrl);
                    router.refresh();
                  } catch (err) {
                    setManualError(err instanceof Error ? err.message : "Could not record it");
                  } finally {
                    setPublishing(false);
                  }
                }}
              >
                {publishing ? "Recording…" : "Mark as published"}
              </Button>
              {manualError && (
                <div className="text-[11.5px] text-ink-3">{manualError}</div>
              )}
            </div>
          )}
          </>
          )}
          {article.published_url && !foundOnSite && (
            <a
              href={article.published_url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 flex items-center gap-1.5 text-[12px] text-accent-ink hover:underline"
            >
              <Icons.externalLink size={12} />
              View published article
            </a>
          )}
          {/* Whether Google has the page, asked of Google. Only offered once
              there is a URL to ask about. */}
          {article.published_url && (
            <IndexingStatus
              articleId={article.id}
              inspection={inspectionFrom(article.indexing_status)}
              published={Boolean(article.published_url)}
            />
          )}
        </SidebarSection>
        </div>

        {/* Then why, because the reviewer's next question is "why am I looking
            at this?" rather than "what did it score?". */}
        <SidebarSection title="Why this draft">
          <WhyPanel
            reasons={article.selection_reasons}
            score={article.selection_score}
            volume={article.volume}
            difficulty={article.keyword_difficulty}
            intent={article.search_intent}
            checks={article.seo_checks}
            seoScore={article.seo_score}
            aeoChecks={article.aeo_checks as never}
            aeoScore={article.aeo_score}
          />
        </SidebarSection>

        <SidebarSection title="Scores">
          {/* Two rings, because they answer two different questions and a
              reviewer needs both. SEO is "will Google rank it"; citation
              readiness is "will an AI answer quote it", which is the thing this
              product actually claims. One ring was hiding the second. */}
          <TooltipProvider>
            <div className="flex items-center gap-5">
              <ScoreRing
                value={article.seo_score > 0 ? article.seo_score : null}
                label="SEO"
                caption="Google ranking"
                checks={article.seo_checks as ScoringCheck[] | null}
                basis="Weighted from keyword placement, density, heading tree, meta length, length and readability."
              />
              <ScoreRing
                value={article.aeo_score}
                label="GEO"
                caption="AI citation"
                checks={article.aeo_checks as ScoringCheck[] | null}
                basis="Weighted from answer-first opening, a liftable definition, quotable figures with sources, question headings and structure."
              />
            </div>
          </TooltipProvider>
          <p className="mt-2.5 text-[11.5px] text-ink-3">
            {article.seo_score > 0 || article.aeo_score !== null
              ? "Both are computed from the draft, no model call. The checks below are what they are made of."
              : "Generate content to score."}
          </p>
        </SidebarSection>

        {/* Fact check — placed high because it is the thing that blocks approval */}
        {article.fact_checks && (
          <SidebarSection
            title={
              article.fact_checks.counts.total
                ? `Fact check (${article.fact_checks.counts.total})`
                : "Fact check"
            }
          >
            <FactCheckPanel report={article.fact_checks} onLocate={locateInEditor} />
          </SidebarSection>
        )}

        {/* Internal links: which words link where, against the configured count */}
        <SidebarSection title="Internal links">
          <InternalLinksPanel
            html={docHtml}
            siteDomain={workspace.domain}
            targets={linkTargets}
            wanted={internalLinksWanted}
          />
        </SidebarSection>

        {/* What it is worth. Live articles only: the number is the article's
            Search Console clicks × the cost-per-click of its keyword, which is
            an estimate of what the same visits would have cost as ads, and
            the caption says exactly that. Null renders as an em dash, never
            $0: no synced rows or no CPC on file is "not measured", and only a
            priced keyword with zero clicks earns a zero. */}
        {article.status === "live" && value && (
          <SidebarSection title="What this article is worth">
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="cursor-help">
                    <div className="text-[22px] font-semibold tracking-tight text-ink">
                      {formatOrganicValue(value.value, workspace.language)}
                    </div>
                    <div className="text-[11.5px] font-mono text-ink-3 mt-1">
                      {value.value === null
                        ? value.clicks > 0
                          ? `${value.clicks.toLocaleString()} clicks, no cost-per-click on file for "${article.keyword}"`
                          : `no Search Console clicks in the last ${value.days} days`
                        : `${value.clicks.toLocaleString()} clicks × CPC of "${article.keyword}", ${value.days}d · estimate`}
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent className="max-w-[300px] font-normal">
                  {describeOrganicValue(value, value.days)} Clicks are the
                  article&apos;s own, from Search Console; the price is the
                  keyword it was written for, so it undercounts an article that
                  ranks for more than that.
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </SidebarSection>
        )}

        {/* Target keywords */}
        <SidebarSection title="Target keywords">
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between px-2.5 py-1.5 rounded-[6px] text-[12.5px] border bg-accent-soft text-accent-ink border-transparent font-medium">
              <span>{article.keyword}</span>
              <span className="font-mono text-[11px] text-accent-ink">{typeof article.volume === "number" ? article.volume.toLocaleString() : "—"}</span>
            </div>
          </div>
        </SidebarSection>

        {/* Research */}
        <SidebarSection title="Research" last>
          {article.research ? (
            <ResearchPanel research={article.research} />
          ) : (
            // Said "Regenerate to pull the live search results", but the
            // editor's Generate draft button is disabled ("Coming soon"), so
            // there was nothing to press.
            <div className="text-[12.5px] text-ink-3 italic">
              No research is stored for this draft. It was written by hand, or before drafts kept the search
              results, questions and intent they were written from.
            </div>
          )}
        </SidebarSection>

        {/* The "Voice check" section is gone: it always read "available after
            content generation", and nothing ever filled it, generated or not. */}

        </>
        )}
        </div>
      </aside>

      {/*
        Connecting happens over the editor, not on /connect. On success the
        dialog closes and the route refreshes, so this panel re-renders with a
        destination and a Publish button — which the user then presses. Saving
        a credential is not consent to publish, and the empty state above
        promises exactly that.
      */}
      <ConnectCmsDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        // Only this article's workspace: the picker exists for the settings
        // page, where several are in play. Here, choosing another one would
        // connect a CMS this draft cannot reach.
        workspaces={[workspace]}
        integrations={integrations}
        initialCmsType={connectType}
        onConnected={() => {
          toast.success("Connected. Publish it whenever you are ready.");
          router.refresh();
        }}
      />
    </div>
    </div>
    </EditorAiContext.Provider>
  );
}

/**
 * A score ring. `null` is unmeasured and renders hollow with a dash: a full
 * grey ring at 0 would read as a measured zero, which is the mistake this repo
 * has made in four other places.
 */
function ScoreRing({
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
  // Unverified checks carry no weight, so they are not what the number is
  // made of and do not belong in its explanation.
  const failed = (checks ?? []).filter((c) => !c.passed && !c.unverified);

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
        {!known
          ? "Not scored yet. That is different from scoring zero."
          : failed.length === 0
            ? `${value}/100. Every check passed. ${basis}`
            : `${value}/100. ${basis} Losing points on: ${failed
                .map((c) => c.name)
                .join(", ")}.`}
      </TooltipContent>
    </Tooltip>
  );
}

function ToolbarBtn({ icon, onClick, active, disabled }: { icon: React.ReactNode; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-[30px] h-[30px] rounded-[6px] grid place-items-center cursor-pointer transition-colors disabled:opacity-40 disabled:pointer-events-none ${
        active ? "bg-panel-2 text-ink" : "text-ink-2 hover:bg-panel-2 hover:text-ink"
      }`}
    >
      {icon}
    </button>
  );
}

function SidebarSection({ title, children, last }: { title: string; children: React.ReactNode; last?: boolean }) {
  return (
    <div className={`pb-5 mb-5 ${last ? "" : "border-b border-line"}`}>
      <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-3 mb-3">{title}</div>
      {children}
    </div>
  );
}
