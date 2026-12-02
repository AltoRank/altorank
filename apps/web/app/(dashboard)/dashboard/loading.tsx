import { PageHead } from "@/components/ui";
import {
  ActionSkeleton,
  CardSkeleton,
  PageBodySkeleton,
  Skeleton,
  SkeletonSoft,
  StatStripSkeleton,
  SubtitleSkeleton,
  TableSkeleton,
} from "@/components/ui/skeleton";

/**
 * The part of the page that is always open (lib/dashboard/layout.ts): the
 * stat strip, the recommended-actions strip, Recent articles.
 *
 * Three stats, because that is what an account without Search Console gets;
 * Search performance and the folded analysis cards are left out because each
 * depends on data this has not read, and a skeleton may promise less than
 * arrives but must not promise more. The strip is up to four columns
 * (`recommended-actions-strip.tsx`); three is the common case.
 */
export default function DashboardLoading() {
  return (
    <>
      <PageHead
        title="Dashboard"
        subtitle={<SubtitleSkeleton width="w-56" />}
        actions={
          <>
            <ActionSkeleton width="w-28" />
            <ActionSkeleton width="w-36" />
          </>
        }
      />
      <StatStripSkeleton count={3} />
      <PageBodySkeleton label="Loading the dashboard">
        <div className="mb-2 font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-3">Recommended actions</div>
        <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-[repeat(3,minmax(0,1fr))]">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-lg border border-line bg-bg p-4">
              <Skeleton className="h-3.5 w-40" />
              <SkeletonSoft className="mt-3 h-2.5 w-full" />
              <SkeletonSoft className="mt-1.5 h-2.5 w-3/4" />
              <Skeleton className="mt-4 h-[30px] w-20 rounded-[7px]" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <CardSkeleton title="Recent articles" className="md:col-span-12" flush>
            <TableSkeleton columns={["Title", "Keyword", "Status", "Score", "Updated"]} rows={5} numeric={[3]} />
          </CardSkeleton>
        </div>
      </PageBodySkeleton>
    </>
  );
}
