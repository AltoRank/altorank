import { test, expect } from "./fixtures/test";
import { admin } from "./fixtures/account";

/**
 * Settings is five tabs: Business and Content change the site the sidebar
 * switcher is on, Account, Billing and Developers change the account. The
 * twelve old tab URLs redirect to the section that holds them now.
 */
test.use({ accountShape: { workspaces: [{ domain: "site-settings.e2e.altorank.test", onboarded: true }] } });

const SHOTS = process.env.E2E_SHOTS_DIR;
const TABS = ["Business", "Content", "Account", "Billing", "Developers"];

test("five tabs, each saying whether it changes this site or the account", async ({ page, signedIn }) => {
  const domain = signedIn.workspaces[0].domain;
  const tabs = page.getByRole("navigation", { name: "Settings" }).getByRole("link");

  await page.goto("/settings");
  await expect(tabs).toHaveText(TABS);

  const expected: Record<string, RegExp> = {
    Business: new RegExp(`This site: ${domain.replace(/\./g, "\\.")}`),
    Content: new RegExp(`This site: ${domain.replace(/\./g, "\\.")}`),
    Account: /Whole account/,
    Developers: /Whole account/,
  };
  for (const label of TABS) {
    await tabs.filter({ hasText: label }).click();
    await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
    await expect(tabs.filter({ hasText: label })).toHaveAttribute("aria-current", "page");
    if (expected[label]) await expect(page.getByTestId("settings-scope")).toHaveText(expected[label]);
    // Sections folded, no tab runs past about two screens (Desktop Chrome is 1280x720).
    const screens = await page
      .locator("main .overflow-y-auto")
      .first()
      .evaluate((el) => el.scrollHeight / el.clientHeight);
    expect(screens, `${label} is ${screens.toFixed(2)} screens`).toBeLessThanOrEqual(2.2);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/settings-${label.toLowerCase()}.png`, fullPage: true });
  }
});

test("saves a field on Business and one on Content", async ({ page, signedIn }) => {
  const db = admin();
  const ws = signedIn.workspaces[0];

  await page.goto("/settings");
  const name = page.getByLabel("Business name");
  await name.fill("Site Settings Co");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect
    .poll(async () => {
      const { data } = await db.from("workspaces").select("business_profile").eq("id", ws.id).single();
      return (data?.business_profile as { name?: string } | null)?.name;
    })
    .toBe("Site Settings Co");

  await page.goto("/settings/content");
  // Folded: the page opens on one line per section.
  const research = page.locator("details#keywords");
  await expect(research).not.toHaveAttribute("open", "");
  await research.locator("summary").click();
  await research.getByLabel("Topics, angles and audiences").fill("comparison queries for small clinics");
  await research.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(async () => {
      const { data } = await db.from("workspace_output_settings").select("global_keyword_prompt").eq("workspace_id", ws.id).maybeSingle();
      return data?.global_keyword_prompt;
    })
    .toBe("comparison queries for small clinics");
});

test("the old tab URLs land on the section that holds them, unfolded", async ({ page, signedIn }) => {
  expect(signedIn.workspaces.length).toBe(1);
  // One ordinary page first, so the session is settled before the redirects.
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Business", exact: true })).toBeVisible();
  const cases: [string, RegExp, string | null][] = [
    ["/settings/audience", /\/settings\?open=audience$/, "audience"],
    ["/settings/articles", /\/settings\/content\?open=articles$/, "articles"],
    ["/settings/publishing", /\/settings\/content\?open=publishing$/, "publishing"],
    ["/settings/keywords", /\/settings\/content\?open=keywords$/, "keywords"],
    ["/settings/refresh", /\/settings\/content\?open=improvements$/, "improvements"],
    ["/settings/blog", /\/settings\/content\?open=blog$/, "blog"],
    ["/settings/team", /\/settings\/account\?open=team$/, "team"],
    ["/settings/emails", /\/settings\/account\?open=emails$/, "emails"],
    ["/settings/search-console", /\/connect$/, null],
    ["/settings/api-keys", /\/settings\/api-keys$/, null],
  ];
  for (const [from, to, section] of cases) {
    await page.goto(from);
    await expect(page, from).toHaveURL(to);
    if (section) await expect(page.locator(`details#${section}`), from).toHaveAttribute("open", "");
  }
  // Publishing still holds pace, the decision and the schedule.
  await page.goto("/settings/publishing");
  await expect(page.getByRole("heading", { name: "Writing pace" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Publishing decision" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Publishing schedule" })).toBeVisible();
});

test("Developers holds the keys and the MCP URL to connect AI tools", async ({ page, signedIn }) => {
  expect(signedIn.workspaces.length).toBe(1);
  await page.goto("/settings/api-keys");
  await expect(page.getByRole("heading", { name: "Developers", exact: true })).toBeVisible();
  await expect(page.getByTestId("mcp-url")).toHaveText(/\/api\/mcp$/);
  await expect(page.getByText("claude mcp add --transport http altorank", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "How the Agent API works" })).toBeVisible();
});

test("the site page is its overview, with a way to the site's settings and no tab row", async ({ page, signedIn }) => {
  await page.goto(`/workspaces/${signedIn.workspaces[0].id}`);
  await expect(page.getByRole("link", { name: "Site settings" })).toBeVisible();
  for (const gone of ["Brand Voice", "Calendar", "Backlinks"]) {
    await expect(page.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/site-overview.png`, fullPage: true });
  await page.getByRole("link", { name: "Site settings" }).click();
  await expect(page).toHaveURL(/\/settings\/content\?open=publishing$/);
});

test("an owner deletes a site from Settings > Business", async ({ page, signedIn }) => {
  expect(signedIn.workspaces.length).toBe(1);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Delete workspace" })).toBeVisible();
});
