import { expect, test } from "./fixtures/test";

test.use({ accountShape: { workspaces: [{ domain: "nav.e2e.altorank.test", onboarded: true }] } });

test("Today, Plan and Results work from the drawer and collapsed sidebar", async ({ page, signedIn }) => {
  void signedIn;
  const sidebar = page.locator("#dashboard-sidebar");
  const plan = sidebar.getByRole("button", { name: "Plan", exact: true });
  const results = sidebar.getByRole("button", { name: "Results", exact: true });
  const current = sidebar.locator('a[aria-current="page"]');
  await expect(current).toHaveText("Today");
  await expect(sidebar.getByRole("link", { name: "Operations" })).toHaveCount(0);
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  await plan.click();
  await expect(plan).toHaveAttribute("aria-expanded", "true");
  await sidebar.getByRole("link", { name: "Keywords" }).click();
  await expect(current).toHaveText("Keywords");
  await plan.click();
  await expect(plan).toHaveAttribute("aria-expanded", "false");

  await page.setViewportSize({ width: 375, height: 812 });
  const menu = page.getByRole("button", { name: "Open menu" });
  await menu.click();
  await expect(sidebar.getByRole("button", { name: "Close menu" })).toBeFocused();
  await results.click();
  await expect(sidebar.getByRole("link", { name: "Backlinks" })).toHaveCount(0);
  await sidebar.getByRole("link", { name: "Reports" }).click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await menu.click();
  await expect(results).toHaveAttribute("aria-expanded", "true");
  await expect(current).toHaveText("Reports");
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(sidebar).toBeHidden();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
});
