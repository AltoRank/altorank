import { CardGridSkeleton, PageBodySkeleton, PageHeadSkeleton, StatStripSkeleton, TableSkeleton } from "@/components/ui/skeleton";

/**
 * Head, four stats, then the overview: a four-up card grid, the first-draft
 * card and a headerless recent-articles table. No tab row since the page
 * stopped having tabs; the head carries Site settings and Pause/Resume.
 */
export default function WorkspaceDetailLoading() {
  return (
    <>
      <PageHeadSkeleton back titleWidth="w-48" subtitleWidth="w-64" actions={2} />
      <StatStripSkeleton count={4} />
      <PageBodySkeleton label="Loading the workspace" className="space-y-6">
        <CardGridSkeleton count={4} cols="grid-cols-2 md:grid-cols-4" />
        <TableSkeleton columns={["", "", "", ""]} rows={5} numeric={[3]} />
      </PageBodySkeleton>
    </>
  );
}
