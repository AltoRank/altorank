import type { Metadata } from "next";
import { getArticle, previewClosedArticle } from "@/lib/queries/articles";
import { getWorkspace } from "@/lib/queries/workspaces";
import { getIntegrations } from "@/lib/queries/integrations";
import { getPublishingCadence } from "@/lib/queries/schedule";
import { PageHead, DotSep, StatusPill } from "@/components/ui";
import { ArticleEditor } from "@/components/dashboard/editor/article-editor";
import { ScopeFollow } from "@/components/dashboard/scope-follow";
import { needsPlanToShip } from "@/lib/billing/quota";
import { getDestinations } from "@/lib/publishing/destinations";
import { fetchLinkTargets } from "@/lib/seo/link-resolver";
import { fetchKnownPages } from "@/lib/linking/targets";
import { getLastPublish } from "@/lib/publishing/log";
import { readShipSchedule, shipLabelFor } from "@/lib/publishing/ship-date";
import { getArticleValue } from "@/lib/queries/value";
import { freePreviewEnabled } from "@/lib/billing/free-preview";
import { sessionTrialGate } from "@/lib/billing/body-lock";
import type { PreviewDelivery } from "@/components/dashboard/editor/preview-publish";
import { PreviewDraftClosed } from "@/components/dashboard/editor/preview-draft-closed";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { liveLabel } from "@/lib/found-on-site/state";
import { notFound } from "next/navigation";

type Props = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const article = await getArticle(id);
  return { title: article?.title ?? `Article ${id}` };
}

export default async function ArticleEditorPage({ params }: Props) {
  const { id } = await params;
  const article = await getArticle(id);
  if (!article) {
    // In the free preview a row the person can see may still be closed to
    // them. Say so: a 404 reads as "this article is gone".
    const closed = await previewClosedArticle(id);
    if (!closed) return notFound();
    return (
      <>
        <PageHead title={closed.title ?? "Article"} backHref="/articles" backLabel="Back to articles" />
        <PreviewDraftClosed owner={closed.owner} first={closed.first} workspaceId={closed.workspaceId} />
        {/* The trial box starts the trial of the account in scope. Without
            this the notice described this article's account while the box
            sold another one's (someone who owns two accounts). */}
        <ScopeFollow workspaceId={closed.workspaceId} />
      </>
    );
  }

  const workspace = await getWorkspace(article.workspace_id);
  if (!workspace) return notFound();

  const supabase = await createClient();
  // All three only need the workspace, and none needs another. Awaited one
  // after the other they cost three round trips on the route the editor lives
  // behind; the article and workspace lookups above genuinely are a chain,
  // since each supplies the next one's id.
  const [cadence, needsPlan, destinations, integrations, linkable, knownPages, outputRow, lastPublish, value, schedule] = await Promise.all([
    getPublishingCadence(workspace.id),
    needsPlanToShip(supabase, workspace.account_id),
    // The connected CMSs decide whether the editor offers a Publish button.
    // `articles.cms` used to, and nothing set it for a generated draft.
    getDestinations(supabase, workspace.id),
    // The catalogue rows, so the editor can open the connection dialog in
    // place instead of sending an unsaved draft to /connect.
    getIntegrations(),
    // What this draft could link to. The audit tab reads the count so "no
    // internal links" on a site with nothing live says so, rather than failing
    // the draft for a link that could not exist. The same function feeds the
    // generator's prompt and resolver, so all three agree on what a target is.
    fetchLinkTargets(supabase, workspace.id, article.id, { keyword: article.keyword }),
    // Every page we can show exists, for the audit's internal-link item.
    fetchKnownPages(supabase, workspace.id, article.id),
    // How many internal links this site asked for per article, so the editor
    // can say whether the draft has them.
    supabase
      .from("workspace_output_settings")
      .select("internal_links")
      .eq("workspace_id", workspace.id)
      .maybeSingle(),
    // The last attempt, so a failed one gets a Retry instead of silence.
    getLastPublish(supabase, workspace.id, article.id),
    // What the article's clicks would have cost as ads. Only a live article
    // has clicks to price; a draft is not asked, so the sidebar cannot show
    // a dash that reads as "worth nothing" over something unpublished.
    article.status === "live"
      ? getArticleValue(article.id, workspace.id, article.keyword)
      : Promise.resolve(null),
    // The slot this article has, or would get from Approve.
    readShipSchedule(supabase, workspace.id),
  ]);

  // Only where an approval takes a slot (writeApproval): a schedule and
  // somewhere to publish. Elsewhere Approve means "approved", not "ships".
  const shipsAt = schedule && destinations.length > 0 ? shipLabelFor(schedule, article) : null;

  // getArticle has already checked owner, site and first-draft eligibility.
  // Read only the account-wide allowance, never another site's article.
  let previewDelivery: PreviewDelivery | null = null;
  if (freePreviewEnabled()) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user && await sessionTrialGate(workspace.account_id, user.email ?? null) === "gated") {
      const { data, error } = await createServiceClient().from("preview_publications")
        .select("outcome").eq("account_id", workspace.account_id).maybeSingle();
      previewDelivery = error ? "unavailable" : data?.outcome ?? "available";
    }
  }

  const dateStr = article.updated_at
    ? new Date(article.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
    : "—";

  return (
    <>
      <PageHead
        title={article.title}
        backHref="/articles"
        backLabel="Back to articles"
        subtitle={
          <>
            <StatusPill status={article.status} label={liveLabel(article)} />
            <span>{article.word_count ? `${article.word_count.toLocaleString()} words` : "Draft"}</span>
            <DotSep />
            <span className="font-mono truncate">/blog/{article.slug}</span>
            <DotSep />
            <span className="truncate">Updated {dateStr}</span>
          </>
        }
      />

      <ScopeFollow workspaceId={workspace.id} />
      <ArticleEditor
        article={article}
        workspace={workspace}
        cadence={cadence}
        needsPlan={needsPlan || Boolean(previewDelivery)}
        previewDelivery={previewDelivery}
        destinations={destinations}
        integrations={integrations}
        linkableArticles={linkable.length}
        linkTargets={linkable}
        knownPages={knownPages}
        internalLinksWanted={(outputRow.data?.internal_links as number | undefined) ?? null}
        lastPublish={lastPublish}
        value={value}
        shipsAt={shipsAt}
      />
    </>
  );
}
