import { expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readJourneys } from "../funnel-data";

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
      { id: "a", account_id: "one", domain: "a.test", created_at: signup },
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
    system_events: [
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
  expect(await readJourneys(db, { includeInternal: true })).toHaveLength(3);
});
