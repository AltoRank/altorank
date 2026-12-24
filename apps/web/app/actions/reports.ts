"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth/require-auth";
import { generateReport } from "@/lib/reports/generate";
import { takeFreeUse } from "@/lib/billing/free-limits";
import type { BillingOutcome } from "@/lib/billing/failure";
import { assertReportPeriod } from "@/lib/reports/period";
import { DASHBOARD_LINK_TTL_SECONDS, REPORTS_BUCKET, storagePathFromReportUrl } from "@/lib/reports/storage";

/**
 * Generate a report for a workspace. An account without a plan gets a few a
 * month; that refusal comes back as data, because a thrown server-action
 * message is a digest in production.
 */
export async function generateReportAction(
  workspaceId: string,
  startDate: string,
  endDate: string,
): Promise<BillingOutcome> {
  const { accountId, user } = await requireAuth(undefined, { workspaceId });
  // The two dates are whatever the form's date inputs sent, which is anything
  // a browser can send. aggregateReportData checks them too; checking here
  // says so before a client or a render is made.
  assertReportPeriod(startDate, endDate);
  const supabase = await createClient();

  const use = await takeFreeUse(supabase, "free-report", { accountId, userEmail: user.email ?? null, workspaceId });
  if (!use.ok) return use;

  try {
    await generateReport(supabase, workspaceId, startDate, endDate);
  } catch (err) {
    await use.giveBack();
    throw err;
  }

  revalidatePath("/reports");
  return { ok: true };
}

/**
 * A link to open a report now. The bucket is private (066), so this signs the
 * stored object path per click; the cookie-bound client only gets a signature
 * for a workspace the caller may see, which is the storage policy doing the
 * same job RLS does on the row.
 */
export async function getReportUrl(reportId: string): Promise<string | null> {
  await requireAuth();
  const supabase = await createClient();

  const { data } = await supabase
    .from("reports")
    .select("url")
    .eq("id", reportId)
    .single();

  const path = storagePathFromReportUrl(data?.url);
  if (!path) return null;

  const { data: signed, error } = await supabase.storage
    .from(REPORTS_BUCKET)
    .createSignedUrl(path, DASHBOARD_LINK_TTL_SECONDS);
  if (error) {
    console.error(`[reports] could not sign ${path}: ${error.message}`);
    return null;
  }
  return signed?.signedUrl ?? null;
}

/**
 * Delete a report (file + DB record).
 */
export async function deleteReport(reportId: string) {
  await requireAuth();
  const supabase = await createClient();

  const { data: report } = await supabase
    .from("reports")
    .select("url, workspace_id, period")
    .eq("id", reportId)
    .single();

  const path = storagePathFromReportUrl(report?.url);
  if (path) {
    await supabase.storage.from(REPORTS_BUCKET).remove([path]);
  }

  await supabase.from("reports").delete().eq("id", reportId);
  revalidatePath("/reports");
}
