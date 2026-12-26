import { test, expect } from "./fixtures/test";
import { admin, signIn } from "./fixtures/account";

/**
 * /connect, short and honest: what works today first (WordPress included),
 * the other publishing platforms as requests, one "Other platform" box - and
 * no door into a credential form for a platform nobody has verified, unless
 * the site is already connected to it.
 *
 * The request route emails FEEDBACK_EMAIL, which the e2e server does not
 * have; it is answered here so the spec sees what the browser sends.
 */
test.use({ accountShape: { workspaces: [{ domain: "integrations.e2e.altorank.test", onboarded: true }] } });

test("the page lists what works, asks for the rest, and remembers a request", async ({ page, account }) => {
  const sent: Array<Record<string, string>> = [];
  await page.route("**/api/integration-request", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, json: { ok: true } });
  });

  await signIn(page, account.email, "/connect");
  await expect(page).toHaveURL(/\/connect$/);
  await expect(page.getByText("Connect WordPress yourself")).toBeVisible();

  const ready = page.getByTestId("integrations-ready");
  for (const id of ["gsc", "ga4", "bing", "wordpress"]) {
    await expect(ready.getByTestId(`integration-tile-${id}`)).toBeVisible();
  }
  await expect(ready.getByText("Auto-publish", { exact: true })).toBeVisible();
  // Seeded rows with nothing behind them are not shown.
  for (const name of ["Slack", "Zapier", "Ahrefs"]) {
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  }
  // WordPress has its own Connect button, so it is not also a request.
  await expect(ready.getByTestId("integration-tile-wordpress").getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect(page.getByTestId("integration-request-wordpress")).toHaveCount(0);

  const webflow = page.getByTestId("integration-request-webflow");
  await webflow.getByRole("button", { name: "Request", exact: true }).click();
  await expect(webflow.getByRole("button", { name: "Requested" })).toBeDisabled();
  expect(sent.at(-1)).toMatchObject({ integrationId: "webflow", integrationName: "Webflow" });

  await page.reload();
  await expect(page.getByTestId("integration-request-webflow").getByRole("button", { name: "Requested" })).toBeVisible();
  await expect(page.getByTestId("integration-request-ghost").getByRole("button", { name: "Request", exact: true })).toBeVisible();

  const other = page.getByTestId("integrations-other");
  await other.getByRole("textbox").fill("Squarespace");
  await other.getByRole("button", { name: "Tell us" }).click();
  await expect(other.getByRole("button", { name: "Sent" })).toBeVisible();
  expect(sent.at(-1)).toMatchObject({ integrationId: "other", note: "Squarespace" });
});

test("WordPress connects from its own form, which explains a refusal in place", async ({ page, account }) => {
  await signIn(page, account.email, "/connect");
  await page.getByTestId("integration-tile-wordpress").getByRole("button", { name: "Connect", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#cms-connect-form")).toBeVisible();

  await dialog.getByLabel("Site URL").fill("localhost/wp-admin/");
  await dialog.getByLabel("Username").fill("editor");
  await dialog.getByLabel("Application password").fill("not a real one");
  await expect(dialog.getByLabel("Site URL")).toHaveValue("https://localhost");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  // Nothing on this machine may be connected; the reason stays beside the form.
  await expect(dialog.getByRole("alert")).toContainText("public sites only");
  await expect(dialog.locator("#cms-connect-form")).toBeVisible();
});

test("a deep link to an unverified platform shows the request, not the form", async ({ page, account }) => {
  await signIn(page, account.email, "/connect?connect=ghost");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("connect-request-only")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Request integration" })).toBeVisible();
  await expect(dialog.locator("#cms-connect-form")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  // Switching tabs does not find a way round it.
  await dialog.getByRole("button", { name: "Webhook", exact: true }).click();
  await expect(dialog.locator("#cms-connect-form")).toHaveCount(0);
});

test("an existing connection keeps Reconnect, Test, Disconnect and its form", async ({ page, account }) => {
  const db = admin();
  const { error } = await db.from("workspace_integrations").insert({
    workspace_id: account.workspaces[0].id,
    integration_id: "ghost",
    config: { type: "ghost", apiUrl: "https://blog.example.com" },
    publish_mode: "draft",
  });
  if (error) throw new Error(`seed connection: ${error.message}`);

  await signIn(page, account.email, "/connect");
  const tile = page.getByTestId("integration-tile-ghost");
  await expect(tile.getByText("Connected · drafts")).toBeVisible();
  for (const name of ["Reconnect", "Test", "Disconnect"]) {
    await expect(tile.getByRole("button", { name })).toBeVisible();
  }
  // Ghost is in Works today now, so it is not also listed as a request.
  await expect(page.getByTestId("integration-request-ghost")).toHaveCount(0);

  await tile.getByRole("button", { name: "Reconnect" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#cms-connect-form")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});
