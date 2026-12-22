import { test, expect } from "@playwright/test";

/**
 * A signed-out click on a link in one of our emails. Code signup gives an
 * account a random password nobody is shown, so the page the middleware
 * sends it to asks for a code first, keeps where the link was going (query
 * and all), and has the password one tap away for whoever has one.
 */
test("a signed-out email link lands on the code form, keeping where it was going", async ({ page }) => {
  await page.goto("/articles?status=review");
  await expect(page).toHaveURL(/\/signin\?next=%2Farticles%3Fstatus%3Dreview$/);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me a sign-in code" })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.locator('input[type="hidden"][name="next"]')).toHaveValue("/articles?status=review");

  // The password, in place, with the address already typed kept.
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByRole("link", { name: "Use a password instead" }).click();
  await expect(page.getByLabel("Password")).toBeFocused();
  await expect(page.getByLabel("Email")).toHaveValue("owner@example.com");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(page).toHaveURL(/\/signin\?next=/);
});

test("?method=password opens on the password form", async ({ page }) => {
  await page.goto("/signin?method=password");
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.getByRole("link", { name: "Email me a code instead" })).toBeVisible();
});

/**
 * `owner@yahho.com` made a second, empty account and sent its code to a host
 * that takes no mail (2026-12-22). Both forms ask before anything is sent.
 */
test("a mistyped provider is asked about before the code goes out", async ({ page }) => {
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/signin") sent++;
  });
  await page.goto("/signin?next=%2Farticles", { waitUntil: "networkidle" });
  const email = page.getByLabel("Email");
  await email.fill("owner@yahho.com");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.locator("#signin-email-typo")).toHaveText("Did you mean owner@yahoo.com?");
  await expect(page.getByRole("button", { name: "Yes, use that" })).toBeFocused();
  expect(sent).toBe(0);

  // Typing again takes the question away.
  await email.fill("owner@yahhoo.co");
  await expect(page.locator("#signin-email-typo")).toHaveCount(0);

  // "No" is taken: the address goes as typed, with the host marked as right.
  // Held here: this is about what is sent, and the address is not ours.
  await page.route("**/signin**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await email.fill("owner@yahho.com");
  await email.press("Enter");
  const post = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/signin");
  await page.getByRole("button", { name: "No, yahho.com is right" }).click();
  const body = (await post).postData() ?? "";
  expect(body).toContain("owner@yahho.com");
  expect(body).toMatch(/kept_host"\s+yahho\.com/);
});

test("signup asks too, and a yes sends the corrected address", async ({ page }) => {
  await page.goto("/signup?domain=example.com", { waitUntil: "networkidle" });
  await page.getByLabel("Email for your draft").fill("owner@gmial.com");
  await page.getByRole("button", { name: "Send my code" }).click();
  await expect(page.locator("#signup-email-typo")).toHaveText("Did you mean owner@gmail.com?");
  // Held here: this is about what is sent, and the address is not ours.
  await page.route("**/signup**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  const post = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/signup");
  await page.getByRole("button", { name: "Yes, use that" }).click();
  expect((await post).postData() ?? "").toContain("owner@gmail.com");
});
