import { FormCardSkeleton, PageBodySkeleton } from "@/components/ui/skeleton";
import { SettingsTabs } from "./settings-tabs";
import { SettingsLoadingHead } from "./loading-head";

/**
 * Every Settings tab renders through SettingsShell: head, tabs, a column of
 * form cards and folded sections. The tabs need only the pathname, so they are
 * the real ones and the active tab is right from the first frame.
 */
export default function SettingsLoading() {
  return (
    <>
      <SettingsLoadingHead />
      <SettingsTabs />
      <PageBodySkeleton label="Loading settings">
        <div className="max-w-[1140px] space-y-5">
          <FormCardSkeleton fields={4} />
          <FormCardSkeleton fields={2} />
        </div>
      </PageBodySkeleton>
    </>
  );
}
