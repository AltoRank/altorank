// ---------------------------------------------------------------------------
// The rows the Funnel page and a user's own page are built from
// ---------------------------------------------------------------------------
//
// Server-only: reads across every tenant through the service client, so every
// caller has passed `getOperator()` first. The reshaping is ./funnel.ts.

import type { SupabaseClient, User } from "@supabase/supabase-js";
import { readAllPages, type PageResult } from "@/lib/supabase/read-all";
import { STEP_EVENT_SOURCE } from "@/lib/onboarding/step-names";
import { isAdminEmail } from "@/lib/auth/admin";
import { readSignupClient } from "@/lib/auth/signup-client";
import { signupEventsByUser, userOrigin, type SignupEventRow } from "./user-origin";
import {
  accountActivity,
  buildJourney,
  draftEvidence,
  type FunnelArticle,
  firstStepsByUser,
  isInternalEmail,
  type FunnelAccount,
  type FunnelRun,
  type FunnelStepEvent,
  type Journey,
  type SignupFacts,
} from "./funnel";

export async function listAllUsers(admin: SupabaseClient): Promise<User[]> {
  const users: User[] = [];
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Could not list users: ${error.message}`);
    users.push(...data.users);
    if (data.users.length < perPage) break;
  }
  return users;
}

type MemberRow = { user_id: string; account_id: string; role: string; created_at: string };
type WorkspaceRow = { id: string; account_id: string; domain: string | null; created_at: string; detected_platform: string | null; language: string | null };
type GateVisitRow = { account_id: string; seen_at: string };

const TOOL_SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/;

/**
 * What a signup arrived with, off its signup event and its first site
 * (./funnel.ts `SignupFacts`). The event is whatever the signup link carried,
 * so each value is checked for shape again here and dropped when it is not one.
 */
export function signupFacts(event: unknown, site: Pick<WorkspaceRow, "detected_platform" | "language"> | undefined): SignupFacts {
  const ctx = event && typeof event === "object" ? (event as Record<string, unknown>) : {};
  const utm = ctx.utm && typeof ctx.utm === "object" ? (ctx.utm as Record<string, unknown>) : {};
  const client = readSignupClient(ctx);
  const tools = (str(ctx.tool) ?? "").split(",").map((t) => t.trim().toLowerCase()).filter((t) => TOOL_SLUG.test(t));
  return {
    tools: [...new Set(tools)],
    campaign: str(utm.campaign),
    device: client.device ?? null,
    inApp: client.inApp ?? null,
    browserLanguage: client.lang ? client.lang.split("-")[0].toLowerCase() : null,
    platform: str(site?.detected_platform),
    siteLanguage: str(site?.language)?.toLowerCase() ?? null,
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * One journey per account owner, newest first. Invited teammates are left
 * out (they did not sign up), and so are our own addresses unless asked for.
 */
export async function readJourneys(admin: SupabaseClient, { includeInternal = false }: { includeInternal?: boolean } = {}): Promise<Journey[]> {
  const all = <T,>(table: string, columns: string) =>
    readAllPages<T>(table, (from, to, count) =>
      admin.from(table).select(`id, ${columns}`, { count }).order("id").range(from, to) as unknown as PromiseLike<PageResult<T>>,
    );
  const events = <T,>(source: string) =>
    readAllPages<T>("system_events", (from, to, count) =>
      admin.from("system_events").select("id, account_id, context, created_at", { count }).eq("source", source).order("id").range(from, to) as unknown as PromiseLike<PageResult<T>>,
    );

  const [users, members, accounts, workspaces, articles, runs, signupEvents, stepEvents, gateVisits] = await Promise.all([
    listAllUsers(admin),
    all<MemberRow>("account_members", "user_id, account_id, role, created_at"),
    all<FunnelAccount>("accounts", "plan_status, attribution_source"),
    all<WorkspaceRow>("workspaces", "account_id, domain, created_at, detected_platform, language"),
    all<FunnelArticle>("articles", "workspace_id, created_at, status, word_count"),
    all<FunnelRun>("onboarding_runs", "account_id, workspace_id, status, started_at, finished_at, article_id, keywords_found, phases, error"),
    events<SignupEventRow>("signup"),
    events<FunnelStepEvent>(STEP_EVENT_SOURCE),
    // No id column: one row per site per day, so that pair is the order.
    readAllPages<GateVisitRow>("gate_visits", (from, to, count) =>
      admin.from("gate_visits").select("account_id, seen_at", { count }).order("workspace_id").order("day").range(from, to) as unknown as PromiseLike<PageResult<GateVisitRow>>,
    ),
  ]);

  const signupOf = signupEventsByUser(signupEvents);
  const activity = accountActivity(stepEvents);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const memberOf = new Map<string, MemberRow>();
  for (const m of [...members].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (!memberOf.has(m.user_id)) memberOf.set(m.user_id, m);
  }
  const stepsOf = firstStepsByUser(stepEvents, (id) => memberOf.get(id)?.account_id);
  const sitesOf = new Map<string, WorkspaceRow[]>();
  for (const w of [...workspaces].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    sitesOf.set(w.account_id, [...(sitesOf.get(w.account_id) ?? []), w]);
  }
  const accountOfWorkspace = new Map(workspaces.map((w) => [w.id, w.account_id]));
  const articlesOf = new Map<string, FunnelArticle[]>();
  for (const article of articles) {
    const accountId = accountOfWorkspace.get(article.workspace_id);
    if (!accountId) continue;
    const list = articlesOf.get(accountId) ?? [];
    list.push(article);
    articlesOf.set(accountId, list);
  }
  const visitsOf = new Map<string, string[]>();
  for (const v of gateVisits) visitsOf.set(v.account_id, [...(visitsOf.get(v.account_id) ?? []), v.seen_at]);
  const runsOf = new Map<string, FunnelRun[]>();
  for (const r of runs) runsOf.set(r.account_id, [...(runsOf.get(r.account_id) ?? []), r]);

  return users
    .filter((u) => includeInternal || !(isAdminEmail(u.email) || isInternalEmail(u.email)))
    .filter((u) => {
      const role = memberOf.get(u.id)?.role;
      return !role || role === "owner";
    })
    .map((u) => {
      const member = memberOf.get(u.id);
      const accountId = member?.account_id;
      const event = signupOf.get(u.id);
      const ctx = (event ?? {}) as { lp?: unknown; src?: unknown };
      const firstSite = accountId ? sitesOf.get(accountId)?.[0] : undefined;
      return buildJourney({
        user: { id: u.id, email: u.email ?? null, createdAt: u.created_at },
        origin: userOrigin(event),
        page: str(ctx.lp) ?? str(ctx.src),
        account: accountId ? accountById.get(accountId) : undefined,
        site: firstSite?.domain ?? null,
        facts: signupFacts(event, firstSite),
        visits: accountId ? visitsOf.get(accountId) : undefined,
        steps: stepsOf.get(u.id),
        activity: accountId ? activity.get(accountId) : undefined,
        ...draftEvidence(accountId ? articlesOf.get(accountId) ?? [] : [], accountId ? runsOf.get(accountId) ?? [] : []),
      });
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
