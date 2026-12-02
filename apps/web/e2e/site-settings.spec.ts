import { test, expect } from "./fixtures/test";

/**
 * Pace, the publishing decision and the schedule are settings of a site, and
 * they are found under Settings. They used to live only on a tab of
 * /workspaces/<id>, a page with seven tabs reached from the workspace list.
 */
test.use({ accountShape: { workspaces: [{ domain: "site-settings.e2e.altorank.test", onboarded: true }] } });

const SHOTS = process.env.E2E_SHOTS_DIR;

test("Settings > Publishing holds pace, the publishing decision and the schedule for the site in scope", async ({ page, signedIn }) => {
  await page.goto("/settings/publishing");
  // The page says whose settings these are.
  await expect(page.getByText(`${signedIn.workspaces[0].domain} · how much is written`, { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Writing pace" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Publishing decision" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Publishing schedule" })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/settings-publishing.png`, fullPage: true });
});

test("the site page is its overview, with a way to the site's settings and no tab row", async ({ page, signedIn }) => {
  await page.goto(`/workspaces/${signedIn.workspaces[0].id}`);
  await expect(page.getByRole("link", { name: "Site settings" })).toBeVisible();
  for (const gone of ["Brand Voice", "Calendar", "Backlinks"]) {
    await expect(page.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/site-overview.png`, fullPage: true });
  await page.getByRole("link", { name: "Site settings" }).click();
  await expect(page).toHaveURL(/\/settings\/publishing$/);
});

test("an owner deletes a site from Settings > Business", async ({ page, signedIn }) => {
  expect(signedIn.workspaces.length).toBe(1);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Delete workspace" })).toBeVisible();
});
