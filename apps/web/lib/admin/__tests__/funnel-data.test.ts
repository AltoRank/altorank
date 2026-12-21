import { expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readJourneys, signupFacts } from "../funnel-data";

vi.mock("@/lib/auth/admin", () => ({ isAdminEmail: (email: string) => email === "operator@company.com" }));

it("counts the owner's sites together, excluding teammates, internal signups and foreign events", async () => {
  const signup = "2026-11-16T07:00:00Z";
  const first = "2026-11-16T07:05:00Z";
  const second = "2026-11-16T07:10:00Z";
  const users = ["owner", "teammate", "operator", "internal"].map((id) => ({
    id, email: id === "internal" ? "internal@altorank.co" : `${id}@company.com`, created_at: signup,
  }));
  const rows: Record<string, Array<Record<string, unknown>>> = {
    accounts: [{ id: "one", plan_status: "inactive" }],
    account_members: [
      { user_id: "owner", account_id: "one", role: "owner", created_at: signup },
      { user_id: "owner", account_id: "other", role: "member", created_at: first },
      { user_id: "teammate", account_id: "one", role: "member", created_at: first },
    ],
    workspaces: [
      { id: "a", account_id: "one", domain: "a.test", created_at: signup, detected_platform: "wordpress", language: "it" },
      { id: "b", account_id: "one", domain: "b.test", created_at: first },
      { id: "c", account_id: "other", domain: "c.test", created_at: first },
    ],
    articles: [
      { id: "empty", workspace_id: "a", status: "error", word_count: 0, created_at: first },
      { id: "draft", workspace_id: "b", status: "review", word_count: 400, created_at: second },
      { id: "outside", workspace_id: "c", status: "review", word_count: 900, created_at: first },
    ],
    onboarding_runs: [
      { account_id: "one", workspace_id: "a", status: "partial", article_id: "empty", started_at: signup, finished_at: first },
      { account_id: "one", workspace_id: "b", status: "done", article_id: "draft", started_at: first, finished_at: second },
    ],
    gate_visits: [
      { account_id: "one", seen_at: second },
      { account_id: "one", seen_at: "2026-11-18T09:00:00Z" },
      { account_id: "other", seen_at: "2026-11-17T09:00:00Z" },
    ],
    system_events: [
      {
        source: "signup", account_id: "one", created_at: signup,
        context: { stage: "created", userId: "owner", tool: "backlink-checker,keyword-research", utm: { source: "chatgpt.com", campaign: "tools" }, device: "phone", inApp: "linkedin", lang: "it-IT" },
      },
      { source: "onboarding.step", account_id: "other", created_at: first, context: { userId: "owner", step: "trial_clicked" } },
      { source: "onboarding.step", account_id: "one", created_at: second, context: { userId: "owner", step: "offer_seen" } },
    ],
  };
  const db = {
    auth: { admin: { listUsers: async () => ({ data: { users } }) } },
    from(table: string) {
      let list = rows[table];
      let fields: string[];
      return {
        select(columns: string) { fields = columns.split(", "); return this; },
        eq(key: string, value: string) { list = list.filter((r) => r[key] === value); return this; },
        order() { return this; },
        async range() {
          const data = list.map((r) => Object.fromEntries(fields.map((key) => [key, r[key]])));
          return { data, count: data.length, error: null };
        },
      };
    },
  } as unknown as SupabaseClient;

  const journeys = await readJourneys(db);
  expect(journeys).toHaveLength(1);
  expect(journeys[0]).toMatchObject({
    userId: "owner", site: "a.test", firstRun: "recovered", at: { draft_written: second, offer_seen: second },
  });
  expect(journeys[0].at.trial_clicked).toBeUndefined();
  expect(journeys[0].facts).toEqual({
    tools: ["backlink-checker", "keyword-research"], campaign: "tools", device: "phone", inApp: "linkedin",
    browserLanguage: "it", platform: "wordpress", siteLanguage: "it",
  });
  // The gate on a later day is a return; another account's visit is not this one's.
  expect(journeys[0]).toMatchObject({ returnedAt: "2026-11-18T09:00:00Z", activeDays: 2, drafts: 1 });
  expect(await readJourneys(db, { includeInternal: true })).toHaveLength(3);
});

it("drops signup facts that are not the shape they should be", () => {
  expect(signupFacts({ tool: "Backlink-Checker, <script>,backlink-checker", device: "fridge", lang: "xx yy", utm: "nope" }, undefined)).toEqual({
    tools: ["backlink-checker"], campaign: null, device: null, inApp: null, browserLanguage: null, platform: null, siteLanguage: null,
  });
  expect(signupFacts(undefined, { detected_platform: " shopify ", language: "EN" })).toMatchObject({ platform: "shopify", siteLanguage: "en" });
});
