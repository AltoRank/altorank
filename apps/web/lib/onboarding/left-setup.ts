// ---------------------------------------------------------------------------
// A signup who left while the site was being read: the run, started for them
// ---------------------------------------------------------------------------
//
// The first look is started by the browser. The wizard reads the site, and
// when the read lands the screen saves the profile and asks for the run
// (components/onboarding/wizard.tsx, the auto start). A person who closed the
// tab during "Reading your site" - a minute or two with a spinner - got a
// finished read on the server and nothing else: no run, no article, no email
// until the unfinished-setup reminder a day later (2026-12-11).
//
// Once a night, from /api/cron/analyze, for a handful of sites: the wizard's
// read landed with a profile at least LEFT_SETUP_AFTER_MS ago and within
// LEFT_SETUP_WITHIN_MS; the site is still in setup and has never had a run;
// the profile names something to write about (the same rule the screen's
// auto start applies); the account is before its trial and the spend gate
// would start setup for it - the question /api/onboard/start asks. Then what
// the screen would have done: the profile saved with no confirmation stamp
// (nobody read it), the site marked set up, the run started.
//
// The person is told by the email every first article sends when it is
// written (lib/email/draft-batch.ts), or by the setup-failed email if the
// run falls short.

import type { SupabaseClient } from "@supabase/supabase-js";
import { recordEvent } from "@/lib/observability/record";
import type { BusinessProfile } from "./profile-shape";
import { finishBlocker } from "./wizard-rules";
import { resolveLocale, researchMarket } from "./locale";
import { startRun } from "./run-store";
import { dispatchWorker } from "./run-dispatch";
import { providerRetryAllowed } from "./provider-retry-gate";
import { recordRunStarted } from "./step-events";

/** How long after the read landed before the person is taken to have left: a screen still open has started the run long before. */
export const LEFT_SETUP_AFTER_MS = 30 * 60_000;
/** How far back a landed read is still acted on. Older than this, the reminder email is the way back. */
export const LEFT_SETUP_WITHIN_MS = 3 * 24 * 60 * 60_000;
/** Runs started per night: each buys keyword research and one article. */
export const LEFT_SETUP_BATCH = 3;
/** Landed reads looked at per night, newest first. */
const SCAN = 100;

export interface LeftSetupDeps {
  allowed?: typeof providerRetryAllowed;
  start?: typeof startRun;
  dispatch?: (runId: string) => Promise<void>;
}

export type LeftSetupOutcome = { workspaceId: string; runId?: string; skipped?: string };

/** The profile a read kept, or null when it kept none. */
function profileOf(result: unknown): BusinessProfile | null {
  const profile = (result as { profile?: unknown } | null | undefined)?.profile;
  if (!profile || typeof profile !== "object") return null;
  const p = profile as Partial<BusinessProfile>;
  return typeof p.description === "string" && typeof p.name === "string" ? (profile as BusinessProfile) : null;
}

/** A profile the run can start from: it names something sold, or describes the business. */
function startable(profile: BusinessProfile | null): profile is BusinessProfile {
  if (!profile || typeof profile.description !== "string") return false;
  try {
    return finishBlocker(profile) === null;
  } catch {
    return false;
  }
}

export async function startLeftSetups(
  supabase: SupabaseClient,
  now: number = Date.now(),
  deps: LeftSetupDeps = {},
): Promise<LeftSetupOutcome[]> {
  // An install that turned the auto start off wants a person to press the button.
  if (process.env.ONBOARDING_AUTOSTART === "0") return [];
  const allowed = deps.allowed ?? providerRetryAllowed;
  const start = deps.start ?? startRun;
  const dispatch = deps.dispatch ?? ((runId: string) => dispatchWorker(runId));

  const { data, error } = await supabase
    .from("spend_door_uses")
    .select("workspace_id, result, used_at")
    .eq("door", "wizard-site-read")
    .not("result", "is", null)
    .not("workspace_id", "is", null)
    .lt("used_at", new Date(now - LEFT_SETUP_AFTER_MS).toISOString())
    .gte("used_at", new Date(now - LEFT_SETUP_WITHIN_MS).toISOString())
    .order("used_at", { ascending: false })
    .limit(SCAN);
  if (error) throw new Error(`left setup: could not read landed site reads (${error.message})`);

  // A site's latest read with a profile; a failed read keeps a result too.
  const reads = new Map<string, BusinessProfile>();
  for (const row of (data ?? []) as Array<{ workspace_id: string; result: unknown }>) {
    const profile = profileOf(row.result);
    if (profile && !reads.has(row.workspace_id)) reads.set(row.workspace_id, profile);
  }

  const out: LeftSetupOutcome[] = [];
  let started = 0;
  for (const [workspaceId, read] of reads) {
    if (started >= LEFT_SETUP_BATCH) break;
    const { data: ws } = await supabase
      .from("workspaces")
      .select("id, account_id, domain, name, status, onboarded_at, onboarding_skipped_at, business_profile")
      .eq("id", workspaceId)
      .maybeSingle();
    const site = ws as {
      id: string; account_id: string; domain: string | null; name: string | null; status: string | null;
      onboarded_at: string | null; onboarding_skipped_at: string | null; business_profile: BusinessProfile | null;
    } | null;
    // Finished, skipped or gone: the common case, and nothing to say about it.
    if (!site || site.onboarded_at || site.onboarding_skipped_at) continue;
    if (!site.domain || site.status === "paused") {
      out.push({ workspaceId, skipped: site.domain ? "paused" : "no domain" });
      continue;
    }
    const { count } = await supabase.from("onboarding_runs").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId);
    if ((count ?? 0) > 0) continue;

    // What the person had on screen when they left, if they got as far as
    // the form and it can start a run; otherwise what the read proposed.
    const draft = site.business_profile;
    const profile = startable(draft) ? draft : read;
    if (!startable(profile)) {
      out.push({ workspaceId, skipped: "nothing to write about" });
      continue;
    }
    // A language or a country we have nothing for: the screen stops on the
    // form and says which stand-in research would use. Nobody is there to
    // read that, so nothing is bought on a market the person never chose.
    if (!researchMarket(profile.language, profile.country).exact) {
      out.push({ workspaceId, skipped: "market not supported" });
      continue;
    }
    if (!(await allowed(supabase, site.account_id, workspaceId).catch(() => false))) {
      out.push({ workspaceId, skipped: "not allowed" });
      continue;
    }

    // What the screen's auto start saves (saveProfile with `auto`, then
    // completeWizard): no confirmation stamp, and the opt-in. Filtered on
    // the site still being in setup, so a person who came back and finished
    // a moment ago is left alone.
    const locale = resolveLocale(profile.language, profile.country);
    const { data: saved, error: saveError } = await supabase
      .from("workspaces")
      .update({
        business_profile: { ...profile, confirmedAt: null },
        name: profile.name?.trim() || site.name,
        language: locale.language,
        location_code: locale.locationCode,
        onboarded_at: new Date(now).toISOString(),
        auto_generate: true,
        status: "on",
      })
      .eq("id", workspaceId)
      .is("onboarded_at", null)
      .is("onboarding_skipped_at", null)
      .neq("status", "paused")
      .select("id");
    if (saveError || !(saved ?? []).length) {
      out.push({ workspaceId, skipped: saveError ? `could not save (${saveError.message})` : "finished meanwhile" });
      continue;
    }

    const res = await start(supabase, { id: workspaceId, account_id: site.account_id }, now, {
      mayCreate: async () => ((await allowed(supabase, site.account_id, workspaceId).catch(() => false)) ? null : "not allowed"),
    });
    if (res.refused !== undefined) {
      out.push({ workspaceId, skipped: res.refused });
      continue;
    }
    if (!res.created) {
      out.push({ workspaceId, skipped: "a run is already going" });
      continue;
    }
    started += 1;
    await dispatch(res.runId);
    await recordEvent(
      {
        level: "info",
        source: "onboarding.left_setup",
        message: `A first look was started for a signup who left while the site was being read (run ${res.runId}).`,
        workspaceId,
        accountId: site.account_id,
        context: { runId: res.runId },
      },
      supabase,
    );
    await recordRunStarted(supabase, { workspaceId, accountId: site.account_id, userId: null, runId: res.runId, trigger: "first" });
    out.push({ workspaceId, runId: res.runId });
  }
  return out;
}
