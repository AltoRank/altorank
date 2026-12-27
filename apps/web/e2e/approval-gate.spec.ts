import { test, expect } from "./fixtures/test";
import { admin, signIn } from "./fixtures/account";
import { htmlToTiptapJson } from "@/lib/ai/tiptap";
import { stubArticleHtml } from "@/lib/e2e/stubs";

/**
 * The one promise the product makes to every draft: a machine may write, a
 * person decides whether it ships. A draft in review has no publish control;
 * approving moves it to `approved`; and nothing along the way writes a
 * publish_log row. The site here has no CMS connected, so Approve takes no
 * publishing slot (writeApproval in lib/articles/approve.ts) and reads
 * "Approve for publishing" rather than "Approve · ships <day> <time>".
 */
test.use({ accountShape: { workspaces: [{ domain: "gate.e2e.altorank.test", onboarded: true }] } });

test("a draft in review cannot be published before it is approved", async ({ page, account }) => {
  const ws = account.workspaces[0];
  const db = admin();
  const keyword = "content calendar template";
  const title = "Content Calendar Template: A Practical Guide";
  const html = stubArticleHtml(keyword, title);

  const { data: article, error } = await db
    .from("articles")
    .insert({
      workspace_id: ws.id,
      title,
      slug: "content-calendar-template",
      keyword,
      status: "review",
      content: htmlToTiptapJson(html, { siteDomain: ws.domain }),
      word_count: html.replace(/<[^>]+>/g, " ").trim().split(/\s+/).length,
      generated_autonomously: true,
      ai_provider: "claude",
    })
    .select("id")
    .single();
  if (error || !article) throw new Error(`seed article: ${error?.message}`);

  await signIn(page, account.email, `/content/${article.id}`);
  await expect(page).toHaveURL(new RegExp(`/content/${article.id}$`));
  // Two headings carry the title: the page head and the article's own h1.
  await expect(page.getByRole("heading", { name: title }).first()).toBeVisible();

  // The actual editor width depends on the sidebar, not the device label.
  const panels = page.getByRole("group", { name: "Article panels" });
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 812 });
    const body = page.locator(".ProseMirror").first();
    await expect(body).toBeVisible();
    if (width === 1440) await expect(panels).toBeHidden();
    else await expect(panels).toBeVisible();
    const box = await body.boundingBox();
    expect(box!.width).toBeGreaterThan(240);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    if (process.env.E2E_SHOTS_DIR) await page.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS_DIR + "/editor-" + width + ".png" });
  }
  await page.getByRole("tab", { name: "Editor" }).click();
  const document = page.locator(".ProseMirror").first();
  await document.press("End");
  await page.keyboard.type(" Temporary edit");
  await panels.getByText("Checks & publish").click();
  await panels.getByText("Article").click();
  await expect(document).toContainText("Temporary edit");
  await page.getByRole("button", { name: "Discard edits" }).click();
  await expect(document).not.toContainText("Temporary edit");
  await page.getByRole("tab", { name: "Review" }).click();
  const exportButton = page.getByRole("button", { name: "Copy or export", exact: true });
  await exportButton.click();
  await expect(page.getByRole("menuitem", { name: "Copy HTML" })).toBeInViewport();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  // The formatted article: markup for a page editor, and words beside it.
  await page.getByRole("menuitem", { name: "Copy article", exact: true }).click();
  await expect(page.getByText("Article copied. Paste it into your website’s editor.")).toBeVisible();
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return { html: await (await item.getType("text/html")).text(), plain: await (await item.getType("text/plain")).text() };
  });
  expect(copied.html).toMatch(/<p>/);
  expect(copied.plain).not.toContain("<");
  await exportButton.click();
  await page.getByRole("menuitem", { name: "Copy Markdown" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(title);
  await page.reload();
  await exportButton.click();
  await expect(page.getByRole("menuitem").first()).toHaveText("Copy article");
  await expect(page.getByRole("menuitem").nth(1)).toHaveText("Copy Markdown again");
  await page.keyboard.press("Escape");
  await panels.getByText("Rewrite").click();
  await expect(page.locator(".ProseMirror").first()).toBeHidden();
  await panels.getByText("Article").click();
  await expect(page.locator(".ProseMirror").first()).toBeVisible();
  await panels.getByText("Checks & publish").click();

  // Before approval: approve is offered, publishing is not.
  const approve = page.getByRole("button", { name: "Approve for publishing" });
  await expect(approve).toBeVisible();
  await expect(page.getByRole("button", { name: /^Publish/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Publish/ })).toHaveCount(0);

  await approve.click();

  // After approval: the transition happened, and still nothing publishes by itself.
  await expect(page.getByText("Approved. Publish it yourself and paste the URL", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve for publishing" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Publish to/ })).toHaveCount(0);

  const { data: after } = await db
    .from("articles")
    .select("status, approved_by, approved_at, published_at")
    .eq("id", article.id)
    .single();
  expect(after?.status).toBe("approved");
  expect(after?.approved_by).toBe(account.userId);
  expect(after?.approved_at).not.toBeNull();
  expect(after?.published_at).toBeNull();

  const { count } = await db
    .from("publish_log")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", ws.id);
  expect(count).toBe(0);
});
