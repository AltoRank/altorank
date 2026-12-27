import { test, expect } from "./fixtures/test";
import { createServer } from "node:http";
import { admin, signIn, uniqueTag } from "./fixtures/account";

test.skip(process.env.FREE_PREVIEW_ENABLED !== "1", "Run with FREE_PREVIEW_ENABLED=1 against the local stub pipeline.");

test("the owner can explore and edit only their first setup draft without checkout", async ({ page, signedIn }) => {
  test.setTimeout(120_000); // Includes a cold editor compile and a loopback CMS delivery.
  await page.context().addCookies([
    { name: "dev_simulation", value: encodeURIComponent(JSON.stringify({ gate: true })), domain: "localhost", path: "/" },
  ]);
  await page.goto("/onboarding");
  await page.getByRole("button", { name: /^(Write my first (article|draft)|Plan my first articles)$/ }).click();
  const edit = page.getByRole("link", { name: "Edit my first draft" });
  await expect(edit).toBeVisible({ timeout: 60_000 });
  // The article is on the result screen, not only a link to it.
  await expect(page.getByRole("region", { name: "Your first article" })).toBeVisible();
  await edit.click();
  await expect(page).toHaveURL(/\/content\/[a-f0-9-]+$/);
  await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
  // The trial box on a short window: it used to be taller than the window,
  // centred, with its title off the top and no way to scroll to it. It now
  // stays inside the window and scrolls within itself.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.getByRole("button", { name: "View 7-day trial" }).first().click();
  const box = page.getByRole("dialog");
  await expect(box.getByText("Up to 100 articles a month", { exact: false })).toBeAttached();
  await expect.poll(async () => {
    const b = await box.boundingBox();
    return b ? b.y >= 0 && b.y + b.height <= 420 : false;
  }).toBe(true);
  await expect(box.getByRole("heading", { name: "Continue with AltoRank" })).toBeInViewport();
  const keep = box.getByRole("button", { name: "Keep exploring for free" });
  await keep.scrollIntoViewIfNeeded();
  await expect(keep).toBeInViewport();
  await keep.click();
  await expect(box).toHaveCount(0);
  if (size) await page.setViewportSize(size);
  await expect(page.getByRole("button", { name: "Copy or export", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Editor", exact: true }).click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Preview change");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Preview change/).first()).toBeVisible();
  await page.getByRole("button", { name: "Copy or export", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByText("Download .md", { exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
  // The first export offers the trial once, after the file is theirs. The next does not.
  const after = page.getByRole("dialog");
  await expect(after.getByRole("heading", { name: "Article downloaded" })).toBeVisible();
  await after.getByRole("button", { name: "Not now" }).click();
  await expect(after).toHaveCount(0);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy or export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Copy article", exact: true }).click();
  await expect(page.getByText("Article copied. Paste it into your website’s editor.")).toBeVisible();
  await expect(after).toHaveCount(0);
  // An actual local HTTP receiver. The CMS is connected in draft mode and
  // never gets a live post. The first click must not send anything.
  const deliveries: Array<{ publish_mode: string }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      deliveries.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "local-post" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local receiver");
    const { error: connectionError } = await admin().from("workspace_integrations").insert({
      workspace_id: signedIn.workspaces[0].id, integration_id: "webhook",
      config: { type: "webhook", url: `http://127.0.0.1:${address.port}/article` }, publish_mode: "draft",
    });
    if (connectionError) throw new Error(connectionError.message);
    await page.reload();
    await page.getByRole("button", { name: "Publish options" }).click();
    await page.getByRole("button", { name: "Review CMS delivery" }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(deliveries).toHaveLength(0);
    await page.getByRole("button", { name: "Review CMS delivery" }).click();
    await page.getByRole("button", { name: "Approve and send draft" }).click();
    await expect(page.getByText("Sent to your CMS as a draft.")).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Delivery status" }).click();
    await page.getByRole("button", { name: "Publish more articles" }).click();
    await expect(page.getByRole("dialog")).toContainText("Card required. €0 today.");
    await page.getByRole("button", { name: "Keep exploring for free" }).click();
    expect(deliveries).toMatchObject([{ publish_mode: "draft" }]);
  } finally {
    server.close();
  }
  for (const path of ["/dashboard", "/keywords", "/content", "/connect", "/articles"]) {
    await page.goto(path);
    await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
    if (path === "/keywords" || path === "/articles") {
      const current = page.url();
      const button = path === "/keywords" ? "Research keywords" : "New article";
      await page.getByRole("button", { name: button, exact: true }).first().click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Card required. €0 today.");
      await expect(dialog).toContainText("Cancel in Settings");
      await dialog.getByRole("button", { name: "Keep exploring for free" }).click();
      await expect(page).toHaveURL(current);
    }
  }

  // Locked pages open the same offer, and AI visibility says what it would measure.
  await page.goto("/geo");
  await expect(page.getByTestId("geo-locked")).toContainText("Do they name you?");
  await expect(page.getByText("Mention rate", { exact: true })).toHaveCount(0);
  for (const [path, button, title] of [
    ["/geo", "See the 7-day trial", "Track your AI visibility"],
    ["/backlinks", "Check my backlinks", "Check your backlinks"],
    ["/voice", "Train new voice", "Train your brand voice"],
  ] as const) {
    await page.goto(path);
    await page.getByRole("button", { name: button, exact: true }).first().click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: title })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Keep exploring for free" }).click();
  }

  // Check real persisted usage signals, including the action that opened the offer.
  // Browser actions can arrive out of order or more than once.
  await expect.poll(async () => {
    const { data, error } = await admin().from("system_events").select("context")
      .eq("source", "onboarding.step").eq("account_id", signedIn.accountId);
    if (error) throw new Error(error.message);
    return data.map(({ context }) => context.step === "preview_action_blocked" ? context.action : context.step);
  }).toEqual(expect.arrayContaining(["preview_opened", "preview_draft_saved", "research", "draft", "visibility", "backlinks", "voice", "offer_seen"]));

  const { data: other, error } = await admin().from("articles")
    .insert({ workspace_id: signedIn.workspaces[0].id, title: "Another draft", slug: "another-draft", status: "draft" })
    .select("id").single();
  if (error || !other) throw new Error(error?.message);
  await page.goto(`/content/${other.id}`);
  await expect(page.getByRole("tab", { name: "Editor", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy or export", exact: true })).toHaveCount(0);
});

test("a teammate is told whose draft it is, and opening the workspace records the visit the follow-up emails count from", async ({ page, signedIn }) => {
  test.setTimeout(120_000);
  const gate = { name: "dev_simulation", value: encodeURIComponent(JSON.stringify({ gate: true })), domain: "localhost", path: "/" };
  await page.context().addCookies([gate]);
  await page.goto("/onboarding");
  await page.getByRole("button", { name: /^(Write my first (article|draft)|Plan my first articles)$/ }).click();
  const edit = page.getByRole("link", { name: "Edit my first draft" });
  await expect(edit).toBeVisible({ timeout: 60_000 });
  // The preview shows no gate, so nothing has been recorded yet.
  const visits = async () => (await admin().from("gate_visits").select("day").eq("workspace_id", signedIn.workspaces[0].id)).data?.length ?? 0;
  expect(await visits()).toBe(0);
  await edit.click();
  await expect(page).toHaveURL(/\/content\/[a-f0-9-]+$/);
  await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
  const draft = new URL(page.url()).pathname;
  await expect.poll(visits).toBe(1);

  const db = admin();
  const email = `e2e+mate${uniqueTag()}@altorank.test`;
  const { data: made, error } = await db.auth.admin.createUser({ email, email_confirm: true });
  if (error || !made.user) throw new Error(`teammate: ${error?.message}`);
  try {
    const { error: joined } = await db.from("account_members").insert({ account_id: signedIn.accountId, user_id: made.user.id, role: "editor" });
    if (joined) throw new Error(joined.message);
    await page.context().clearCookies();
    await page.context().addCookies([gate]);
    await signIn(page, email, draft);
    await expect(page.getByRole("heading", { name: "Only the account owner can open this draft" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("This page could not be found.")).toHaveCount(0);
    // Told, not let in: no text, and no trial button a teammate cannot use.
    await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: /View \d+-day trial/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to articles" }).last()).toBeVisible();
  } finally {
    await db.from("account_members").delete().eq("user_id", made.user.id);
    await db.auth.admin.deleteUser(made.user.id).catch(() => {});
  }
});
