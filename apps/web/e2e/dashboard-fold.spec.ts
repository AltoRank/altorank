import { test, expect } from "./fixtures/test";
import { admin, signIn } from "./fixtures/account";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The Dashboard leads with the daily loop - what needs a yes, what to do next,
 * what was written - and keeps the analysis in one fold, shut by default.
 * Without Search Console there is one card about it, not four empty ones.
 * Layout rule: lib/dashboard/layout.ts.
 */
test.use({ accountShape: { workspaces: [{ domain: "fold.e2e.altorank.test", onboarded: true }] } });

async function seedDrafts(db: SupabaseClient, workspaceId: string): Promise<void> {
  const { error } = await db.from("articles").insert([
    { workspace_id: workspaceId, title: "Fold draft waiting for a yes", slug: "fold-draft", keyword: "fold draft", status: "review" },
    { workspace_id: workspaceId, title: "Fold article already live", slug: "fold-live", keyword: "fold live", status: "live" },
  ]);
  if (error) throw new Error(`seed articles: ${error.message}`);
}

test("without Search Console: the daily loop is open, one connect card, analysis folded", async ({ page, account }) => {
  const ws = account.workspaces[0];
  await seedDrafts(admin(), ws.id);
  await signIn(page, account.email);
  await expect(page).toHaveURL(/\/dashboard$/);

  // Above the fold: Next up, Recommended actions, Recent articles.
  await expect(page.getByText("Fold draft waiting for a yes").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Recommended actions" })).toBeVisible();
  await expect(page.getByText("Recent articles", { exact: true })).toBeVisible();

  // Exactly one Search Console card, and none of the four blocks it gates.
  await expect(page.getByText("Search Console not connected", { exact: true })).toHaveCount(1);
  for (const title of [/^Search performance · last/, /^Best articles · last/, /^Index coverage$/, /^Cannibalization$/]) {
    await expect(page.getByText(title)).toHaveCount(0);
  }

  // The fold is shut, named by what is in it, and opens to Keyword sources.
  const fold = page.getByTestId("dashboard-fold");
  await expect(fold).not.toHaveAttribute("open", "");
  await expect(fold.locator("summary")).toHaveText(/Keyword sources/);
  await expect(fold.getByText("Competitor effectiveness")).toBeHidden();
  await fold.locator("summary").click();
  await expect(fold.getByText("Competitor effectiveness")).toBeVisible();
});

test("with Search Console: the chart stays open, the four analysis cards are folded", async ({ page, account }) => {
  const ws = account.workspaces[0];
  const db = admin();
  await seedDrafts(db, ws.id);
  // Connected with no rows synced yet: the honest "Google has not returned
  // rows" state, which is all a fixture can claim without inventing numbers.
  const { error } = await db.from("workspace_integrations").insert({ workspace_id: ws.id, integration_id: "gsc" });
  if (error) throw new Error(`seed gsc: ${error.message}`);
  await signIn(page, account.email);
  await expect(page).toHaveURL(/\/dashboard$/);

  await expect(page.getByText("Search Console not connected", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Search performance · last/)).toBeVisible();
  await expect(page.getByText("Recent articles", { exact: true })).toBeVisible();

  const fold = page.getByTestId("dashboard-fold");
  await expect(fold).not.toHaveAttribute("open", "");
  await expect(fold.locator("summary")).toHaveText(/Best articles, index coverage, cannibalization and keyword sources/);
  await expect(fold.getByText("Index coverage", { exact: true })).toBeHidden();
  await fold.locator("summary").click();
  for (const title of [/^Best articles · last/, /^Index coverage$/, /^Cannibalization$/, /^Keyword sources$/]) {
    await expect(fold.getByText(title)).toBeVisible();
  }
});
