"use server";

// ---------------------------------------------------------------------------
// The first site, for an account that reached the app without one
// ---------------------------------------------------------------------------
//
// Signup asks for the domain before anything else and makes the site with the
// account, so the wizard always had a site to set up. An account made any
// other way - the membership fallback in lib/queries/account.ts - had none,
// and /onboarding sent it to /workspaces: the agency table, empty, with "Add
// workspace above". A real signup landed there twice in one day and never
// added a site (2026-10-19). This is the domain question signup would have
// asked, and the row it would have written, then the wizard.

import { notice } from "@/lib/auth/notice";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { fallbackAccountName, workingAccountId } from "@/lib/queries/account";
import { getScopedWorkspaceId, SCOPE_COOKIE } from "@/lib/workspace-scope";
import { DOMAIN_PATTERN } from "@/lib/domain/shape";
import { landedAway, resolveOwnSite } from "@/lib/domain/own-site";
import { checkDomainReachable } from "@/lib/domain/reachable";
import { getWorkspaceAllowance, workspaceLimitMessage } from "@/lib/billing/workspaces";
import { ADD_SITE_ROLE_MESSAGE, insertWorkspaceAsServer } from "@/lib/workspaces/insert";
import { canAddWorkspace } from "@/lib/team/access";
import { accountNameFromDomain } from "@/lib/domain/account-name";
import { FIRST_SITE_PATH, firstSiteRow, nameAccountAfterSite } from "@/lib/workspaces/first-site";
import { recordOnboardingStep } from "@/lib/onboarding/step-events";

/** Back to the domain question with a sentence to show, the domain kept. */
function back(error: string, domain: string): never {
  const query = new URLSearchParams({ ...notice(error), ...(domain ? { domain } : {}) });
  redirect(`${FIRST_SITE_PATH}?${query}`);
}

export async function addFirstSite(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(FIRST_SITE_PATH)}`);

  // A second tab, or a back button after the first submit: the site exists,
  // so the wizard is where this person is going.
  if (await getScopedWorkspaceId()) redirect("/onboarding");

  // A share link is followed to the site it points at; a profile or a
  // listing on someone else's site is refused (lib/domain/own-site.ts).
  const own = await resolveOwnSite(String(formData.get("domain") ?? ""));
  if (!own.ok) back(own.reason, "");
  const typed = own.domain;
  if (!DOMAIN_PATTERN.test(typed)) back("Enter your website as a domain, like acme.com.", typed);

  // Only a name with no DNS at all is refused, as at signup: a real site
  // behind a WAF that turns us away must still get in (lib/domain/reachable.ts).
  const reach = await checkDomainReachable(typed);
  if (!reach.ok) back(reach.reason, typed);
  // Served on www alone: stored with it (lib/domain/reachable.ts `host`).
  const domain = reach.host ?? typed;
  const away = reach.verdict === "live" ? landedAway(reach.landed) : null;
  if (away) back(away.reason, "");

  const accountId = await workingAccountId(user);

  // The allowance stands here as everywhere else a site is added: a site is a
  // first look, and the first look is spend.
  const allowance = await getWorkspaceAllowance(supabase, accountId, user.email);
  if (allowance.remaining !== null && allowance.remaining <= 0) back(workspaceLimitMessage(allowance), domain);

  // Owner or admin with every site, checked inside, as for any added site.
  const inserted = await insertWorkspaceAsServer(supabase, user.id, accountId, firstSiteRow(domain));
  if (!inserted.ok) back(inserted.error, domain);

  // An account made for a person, not a site (the sign-in code's signups, the
  // membership fallback) is still called after their email. Signup names it
  // after the domain; so does this, unless someone has renamed it since.
  await nameAccountAfterSite(accountId, fallbackAccountName(user.user_metadata ?? {}, user.email), domain);

  // The step the funnel was missing: without it this person's first event
  // was the wizard opening on a site with no record of where it came from.
  await recordOnboardingStep(createServiceClient(), {
    workspaceId: inserted.id,
    accountId,
    userId: user.id,
    step: "site_added",
  });

  // The switcher's cookie, so the wizard opens on the site just made rather
  // than relying on it being the only one.
  (await cookies()).set(SCOPE_COOKIE, inserted.id, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  redirect("/onboarding");
}

export type ReplaceSetupSiteResult = { ok: true; domain: string } | { ok: false; error: string };

/**
 * A different website for a site that setup could not reach.
 *
 * "We can't reach acme.com" used to have one button, "Try again", and a typo
 * or the wrong one of two domains left the person there for good: the first
 * site cannot be removed, and a second is over the allowance (2026-12-11).
 * Only while nothing has been made for the site: not set up, no first look
 * started, so there is nothing of the old address to carry over or to lose.
 * The same checks as the first time the question was asked, and the same row.
 */
export async function replaceSetupSite(workspaceId: string, rawDomain: string): Promise<ReplaceSetupSiteResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Your session has expired. Sign in again." };

  // Through the person's own client: RLS shows them only their account's sites.
  const { data: site } = await supabase
    .from("workspaces")
    .select("id, account_id, domain, name, onboarded_at, onboarding_skipped_at")
    .eq("id", workspaceId)
    .maybeSingle();
  if (!site) return { ok: false, error: "That site is not on this account." };
  const { data: member } = await supabase
    .from("account_members")
    .select("role, workspace_ids")
    .eq("account_id", site.account_id as string)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!member || !canAddWorkspace(member.role as string) || member.workspace_ids !== null) return { ok: false, error: ADD_SITE_ROLE_MESSAGE };

  const service = createServiceClient();
  const { count: runs } = await service.from("onboarding_runs").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId);
  if (site.onboarded_at || site.onboarding_skipped_at || (runs ?? 0) > 0) {
    return { ok: false, error: "This site is already set up, so its address stays. Add the other website as a new site instead." };
  }

  const own = await resolveOwnSite(rawDomain);
  if (!own.ok) return { ok: false, error: own.reason };
  if (!DOMAIN_PATTERN.test(own.domain)) return { ok: false, error: "Enter your website as a domain, like acme.com." };
  const reach = await checkDomainReachable(own.domain);
  if (!reach.ok) return { ok: false, error: reach.reason };
  const away = reach.verdict === "live" ? landedAway(reach.landed) : null;
  if (away) return { ok: false, error: away.reason };
  const domain = reach.host ?? own.domain;
  const before = String(site.domain ?? "");
  if (domain === before) return { ok: false, error: `${domain} is the address we could not reach. Enter a different one, or try again once it opens for visitors.` };

  const { data: dup } = await service.from("workspaces").select("id").eq("account_id", site.account_id as string).eq("domain", domain).limit(1).maybeSingle();
  if (dup) return { ok: false, error: `${domain} is already a site on this account.` };

  // What was read or typed for the old address belongs to it. A name the
  // person gave the site is kept; the one made from the old domain is not.
  const fresh = firstSiteRow(domain);
  const named = site.name && site.name !== before ? {} : { name: fresh.name, initials: fresh.initials };
  const { data: changed, error } = await service
    .from("workspaces")
    .update({ domain, ...named, business_profile: null, sitemap_url: null, blog_root_url: null, example_article_urls: [] })
    .eq("id", workspaceId)
    .is("onboarded_at", null)
    .select("id");
  if (error) return { ok: false, error: `Could not change the website: ${error.message}` };
  if (!changed?.length) return { ok: false, error: "This site is already set up, so its address stays." };

  // The account was named after the old domain at signup; after the new one
  // now, unless somebody has renamed it since.
  await nameAccountAfterSite(site.account_id as string, accountNameFromDomain(before) || before, domain);
  return { ok: true, domain };
}
