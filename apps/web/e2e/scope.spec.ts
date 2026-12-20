import { test, expect } from "./fixtures/test";
import { admin, todayUtc } from "./fixtures/account";

/**
 * An account is the account; a workspace is one site. RLS only enforces the
 * first, so a page that forgets its workspace still renders - with the other
 * site's rows mixed in. Two sites on one account, and the calendar and keywords
 * pages must show only the site the switcher is on.
 */
test.use({ accountShape: { workspaces: [
    { domain: "alpha.e2e.altorank.test", onboarded: true },
    { domain: "beta.e2e.altorank.test", onboarded: true },
  ] } });

test("keywords and calendar show only the scoped workspace after switching", async ({ page, account }) => {
  const [alpha, beta] = account.workspaces;
  const db = admin();
  const tag = account.email.split("@")[0].replace("e2e+", "");
  const alphaTerm = `alpha keyword ${tag}`;
  const betaTerm = `beta keyword ${tag}`;
  const alphaPlan = `alpha plan ${tag}`;
  const betaPlan = `beta plan ${tag}`;

  // difficulty stays null: no provider has scored these.
  const { error: kwError } = await db.from("keywords").insert([
    { workspace_id: alpha.id, term: alphaTerm, volume: 0, difficulty: null, intent: "info", status: "new" },
    { workspace_id: beta.id, term: betaTerm, volume: 0, difficulty: null, intent: "info", status: "new" },
  ]);
  if (kwError) throw new Error(`seed keywords: ${kwError.message}`);
  const { error: calError } = await db.from("calendar_entries").insert([
    { workspace_id: alpha.id, keyword: alphaPlan, scheduled_date: todayUtc(), status: "queue" },
    { workspace_id: beta.id, keyword: betaPlan, scheduled_date: todayUtc(), status: "queue" },
  ]);
  if (calError) throw new Error(`seed calendar: ${calError.message}`);

  const { signIn } = await import("./fixtures/account");
  await signIn(page, account.email, "/keywords");
  await expect(page).toHaveURL(/\/keywords$/);

  // The switcher is a button naming the active workspace; it opens a listbox of them.
  const switcher = page.getByRole("button", { name: "Choose which workspace to view" });
  async function switchTo(domain: string) {
    await switcher.click();
    await page.getByRole("listbox", { name: "Workspaces" }).getByRole("option", { name: domain }).click();
  }

  // No cookie yet: the oldest workspace (alpha) is the scope.
  await expect(switcher).toContainText(alpha.domain);
  await expect(page.getByText(alphaTerm, { exact: true })).toBeVisible();
  await expect(page.getByText(betaTerm, { exact: true })).toHaveCount(0);

  await switchTo(beta.domain);
  await expect(page.getByText(betaTerm, { exact: true })).toBeVisible();
  await expect(page.getByText(alphaTerm, { exact: true })).toHaveCount(0);

  // The scope is a cookie, so it follows into the calendar.
  await page.goto("/content");
  await expect(switcher).toContainText(beta.domain);
  await expect(page.getByText(betaPlan, { exact: true })).toBeVisible();
  await expect(page.getByText(alphaPlan, { exact: true })).toHaveCount(0);

  await switchTo(alpha.domain);
  await expect(page.getByText(alphaPlan, { exact: true })).toBeVisible();
  await expect(page.getByText(betaPlan, { exact: true })).toHaveCount(0);
});

test("seven-day agenda has real reasons, includes day seven, and preserves the selected month", async ({ page, account }) => {
  const [alpha, beta] = account.workspaces;
  const db = admin();
  const day = (offset: number) => new Date(Date.parse(todayUtc()) + offset * 86400000).toISOString().slice(0, 10);
  const reason = "Readers compare maintenance costs before buying their first machine.";
  const { data: kw, error } = await db.from("keywords").insert({
    workspace_id: alpha.id, term: "espresso costs", volume: 240, difficulty: 13, intent: "info",
    status: "planned", opportunity: { reason },
  }).select("id").single();
  if (error || !kw) throw new Error("Could not seed the planner keyword");
  const { error: scheduleError } = await db.from("calendar_entries").insert([
    { workspace_id: alpha.id, keyword_id: kw.id, keyword: "espresso costs", scheduled_date: day(0), status: "queue" },
    { workspace_id: alpha.id, keyword: "Last visible day", scheduled_date: day(6), status: "queue" },
    { workspace_id: alpha.id, keyword: "Outside this week", scheduled_date: day(7), status: "queue" },
    { workspace_id: beta.id, keyword: "Different site", scheduled_date: day(0), status: "queue" },
  ]);
  if (scheduleError) throw new Error(scheduleError.message);
  const { signIn } = await import("./fixtures/account");
  await signIn(page, account.email, "/content?month=2026-02");
  await page.getByRole("button", { name: "Next 7 days" }).click();
  const week = page.getByRole("list", { name: "Seven-day plan" });
  await expect(week.locator("time")).toHaveCount(7);
  await expect(week).toContainText("Last visible day");
  await expect(week).not.toContainText("Outside this week");
  await expect(week).not.toContainText("Different site");
  await expect(week).toContainText("Monthly searches 240");
  await expect(week).toContainText("Difficulty 13");
  await week.getByText("Why this topic?").click();
  await expect(week.getByText(reason)).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await week.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await expect.poll(() => week.locator("time").first().evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + 5, box.top + 10));
    })).toBe(true);
    await expect(week.getByRole("button", { name: "Write now" })).toBeVisible();
  }
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(page).toHaveURL(/content\?month=2026-02$/);
  await expect(page.getByText("February 2026", { exact: true })).toBeVisible();
});
