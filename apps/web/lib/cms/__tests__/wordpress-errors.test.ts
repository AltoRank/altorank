import { describe, expect, it } from "vitest";
import { explainAnswer, explainNetworkError, readAnswer, redirectedSiteUrl, type WordPressAnswer } from "../wordpress-errors";

const SITE = "https://example.com";
const answer = (a: Partial<WordPressAnswer>): WordPressAnswer => ({ status: 403, code: "", message: "", ...a });

describe("explainAnswer", () => {
  it.each<[string, Partial<WordPressAnswer>, RegExp]>([
    ["a wrong password", { status: 401, code: "incorrect_password" }, /Create a new application password/],
    ["an unknown user", { status: 401, code: "invalid_username" }, /Create a new application password/],
    ["a role that is too low", { status: 403, code: "rest_cannot_create" }, /role is Author, Editor or Administrator/],
    ["another account's post", { status: 403, code: "rest_forbidden_context" }, /another account wrote it\. Connect with an account whose role is Editor or Administrator/],
    ["a static host, which takes no writes", { status: 405 }, /No WordPress was found/],
    ["a security plugin", { status: 401, code: "rest_login_required", message: "REST API restricted" }, /WordPress said: "REST API restricted".*allow the REST API/],
    ["a missing posts API", { status: 404, code: "rest_no_route" }, /Turn it back on/],
    ["Cloudflare", { status: 403, server: "cloudflare", challenged: true }, /by Cloudflare\. Allow requests to \/wp-json\//],
    ["another firewall", { status: 406, server: "Apache" }, /by a firewall or the hosting company/],
    ["a staging password", { status: 401, passwordPrompt: true }, /Remove that password, or connect the public site/],
    ["no WordPress", { status: 404 }, /No WordPress was found/],
    ["an oversized article", { status: 413 }, /raise the upload limit/],
    ["a broken site", { status: 500 }, /ask your host for the PHP error log/],
    ["anything else", { status: 418 }, /refused the request \(418\)/],
  ])("%s ends in a next step", (_, a, expected) => {
    expect(explainAnswer(answer(a), SITE)).toMatch(expected);
  });

  it("names the site's real address when it redirects", () => {
    expect(explainAnswer(answer({ status: 301, location: "https://www.example.com/wp-json/wp/v2/posts" }), SITE)).toBe(
      "This site's address is https://www.example.com. Use that as the site URL and connect again.",
    );
  });
});

describe("redirectedSiteUrl", () => {
  it.each([
    ["https://www.example.com/wp-json/wp/v2/posts", "https://www.example.com"],
    ["https://example.com/blog/wp-json/wp/v2/posts", "https://example.com/blog"],
    // A rule that turns the API away, not the site's address.
    ["https://example.com/login", null],
    // Never suggest typing the password into another site.
    ["https://elsewhere.test/wp-json/wp/v2/posts", null],
    ["https://example.com/wp-json/wp/v2/posts/", null],
  ])("%s", (location, expected) => {
    expect(redirectedSiteUrl(SITE, location)).toBe(expected);
  });
});

describe("readAnswer", () => {
  it("keeps WordPress's message to one short line, without markup", async () => {
    const res = Response.json({ code: "x", message: `<strong>Error</strong>:\n ${"y".repeat(400)}` }, { status: 403 });
    const a = await readAnswer(res);
    expect(a.message.startsWith("Error: yyy")).toBe(true);
    expect(a.message.length).toBeLessThanOrEqual(160);
  });

  it("does not repeat a web page", async () => {
    const a = await readAnswer(new Response("<html>Just a moment</html>", { status: 403, headers: { server: "cloudflare" } }));
    expect(a).toMatchObject({ status: 403, code: "", message: "", server: "cloudflare" });
  });
});

describe("explainNetworkError", () => {
  it.each([
    [{ code: "ENOTFOUND" }, /could not be found/],
    [{ cause: { code: "CERT_HAS_EXPIRED" } }, /certificate of example\.com is not valid/],
    [{ name: "TimeoutError" }, /took too long/],
    [{ code: "ECONNREFUSED" }, /could not be reached/],
  ])("%o", (err, expected) => {
    expect(explainNetworkError(err, SITE)).toMatch(expected);
  });
});
