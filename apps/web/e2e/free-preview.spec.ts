import { test, expect } from "./fixtures/test";
import { admin } from "./fixtures/account";

test.skip(process.env.FREE_PREVIEW_ENABLED !== "1", "Run with FREE_PREVIEW_ENABLED=1 against the local stub pipeline.");

test("the owner can explore and edit only their first setup draft without checkout", async ({ page, signedIn }) => {
  await page.context().addCookies([
    { name: "dev_simulation", value: encodeURIComponent(JSON.stringify({ gate: true })), domain: "localhost", path: "/" },
  ]);
  await page.goto("/onboarding");
  await page.getByRole("button", { name: /^(Write my first article|Plan my first articles)$/ }).click();
  const edit = page.getByRole("link", { name: "Edit my first draft" });
  await expect(edit).toBeVisible({ timeout: 60_000 });
  await edit.click();
  await expect(page).toHaveURL(/\/content\/[a-f0-9-]+$/);
  await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Editor", exact: true }).click();
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Preview change");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Preview change/).first()).toBeVisible();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByText("Download .md", { exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
  for (const path of ["/dashboard", "/keywords", "/content", "/connect"]) {
    await page.goto(path);
    await expect(page.getByText("Free preview", { exact: true })).toBeVisible();
  }

  const { data: other, error } = await admin().from("articles")
    .insert({ workspace_id: signedIn.workspaces[0].id, title: "Another draft", slug: "another-draft", status: "draft" })
    .select("id").single();
  if (error || !other) throw new Error(error?.message);
  await page.goto(`/content/${other.id}`);
  await expect(page.getByRole("tab", { name: "Editor", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export", exact: true })).toHaveCount(0);
});
