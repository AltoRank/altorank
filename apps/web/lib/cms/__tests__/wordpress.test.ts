import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWordPress, wpError } from "./fake-wordpress";

// Every request goes through siteFetch (its address policy has its own tests
// in site-fetch.test.ts); here it is a stand-in WordPress.
const { site } = vi.hoisted(() => ({ site: { current: null as unknown as { fetch: (...a: never[]) => Promise<Response> } } }));
vi.mock("../site-fetch", () => ({ siteFetch: (...args: never[]) => site.current.fetch(...args) }));

import { WordPressAdapter } from "../wordpress";
import { WooCommerceAdapter } from "../woocommerce";
import { seoPluginMeta } from "../wordpress-seo-meta";
import type { PublishPayload } from "../types";

const adapter = () => new WordPressAdapter({ type: "wordpress", siteUrl: "example.com/wp-admin/", username: " editor ", applicationPassword: "aaaa bbbb " });
const article = (over: Partial<PublishPayload> = {}): PublishPayload => ({
  title: "How to choose a chair",
  html: "<p>Text</p>",
  slug: "choose-a-chair",
  metaDescription: "A description",
  focusKeyword: "chair",
  publishMode: "publish",
  ...over,
});

let wp: FakeWordPress;
beforeEach(() => {
  wp = new FakeWordPress();
  site.current = wp as never;
});
const only = () => [...wp.posts.values()][0];

describe("publish", () => {
  it("creates a draft, finishes it, and only then publishes", async () => {
    const result = await adapter().publish(article());
    expect(result).toEqual({ externalId: String(only().id), url: "https://example.com/choose-a-chair/", status: "publish" });
    const writes = wp.calls.filter((c) => c.method === "POST" && c.route.startsWith("/wp/v2/posts")).map((c) => (c.body as { status?: string }).status);
    expect(writes).toEqual(["draft", "publish"]);
    expect(only()).toMatchObject({ title: "How to choose a chair", excerpt: "A description", status: "publish" });
  });

  it("logs in with the username and password as pasted, spaces trimmed", async () => {
    await adapter().publish(article());
    expect(wp.calls[0].headers.Authorization).toBe(`Basic ${Buffer.from("editor:aaaa bbbb").toString("base64")}`);
    expect(wp.calls[0].url.origin + wp.calls[0].url.pathname).toBe("https://example.com/wp-json/wp/v2/posts");
  });

  it("saves a draft and says so on a connection that saves drafts", async () => {
    const result = await adapter().publish(article({ publishMode: "draft" }));
    expect(result.status).toBe("draft");
    expect(only().status).toBe("draft");
  });

  it("removes the draft again when the account may not publish", async () => {
    wp.account.publish = false;
    await expect(adapter().publish(article())).rejects.toThrow(/^WordPress publish failed \(403\): .*Author, Editor or Administrator/);
    expect(wp.posts.size).toBe(0);
  });

  it("says a draft is left behind when it cannot be removed", async () => {
    wp.account.publish = false;
    wp.intercept = (c) => (c.method === "DELETE" || c.url.searchParams.has("_method") ? new Response("", { status: 403 }) : null);
    await expect(adapter().publish(article())).rejects.toThrow(/unfinished draft.*delete it before you try again/);
  });

  it("does not take an answer without a post for a publish", async () => {
    wp.intercept = () => Response.json([]);
    await expect(adapter().publish(article())).rejects.toThrow(/did not say which post/);
  });

  it("does not follow a redirect, and names the right address", async () => {
    wp.intercept = (c) => new Response("", { status: 301, headers: { location: `https://www.example.com${c.url.pathname}` } });
    await expect(adapter().publish(article())).rejects.toThrow(/address is https:\/\/www\.example\.com\. Use that/);
    expect(wp.calls).toHaveLength(1);
  });

  it("works on a site with plain permalinks", async () => {
    wp.plainPermalinks = true;
    expect((await adapter().publish(article())).status).toBe("publish");
    expect(wp.calls.at(-1)!.url.searchParams.get("rest_route")).toMatch(/^\/wp\/v2\/posts\/\d+$/);
  });

  it("sends tags as ids, making the ones the site lacks", async () => {
    wp.tags = [{ id: 3, name: "Chairs" }];
    await adapter().publish(article({ tags: ["chairs", "Desks"] }));
    expect(only().tags).toEqual([3, wp.tags[1].id]);
    expect(wp.tags[1].name).toBe("Desks");
  });
});

describe("images", () => {
  const html = '<img src="https://cdn.test/a.png?w=1&amp;h=2"><img src="https://cdn.test/a.png"><img src="/local.png">';

  it("copies images to the media library and points the post at the copies", async () => {
    await adapter().publish(article({ html, featuredImageUrl: "https://cdn.test/hero.png" }));
    expect(wp.images).toContain("https://cdn.test/a.png?w=1&h=2");
    expect(only().content).not.toContain("cdn.test");
    expect(only().content).toContain('<img src="/local.png">');
    expect(only().featured_media).toBe(wp.media.find((m) => m.slug.startsWith("hero-"))!.id);
  });

  it("reuses the copies on an update instead of uploading them again", async () => {
    const post = article({ html, featuredImageUrl: "https://cdn.test/hero.png" });
    const { externalId } = await adapter().publish(post);
    const before = wp.media.length;
    await adapter().update(externalId, post);
    expect(wp.media).toHaveLength(before);
    expect(only().content).not.toContain("cdn.test");
  });

  it("names the site's copy of the featured image in the structured data", async () => {
    const withSchema = '<p>x</p><script type="application/ld+json">{"image":"https://cdn.test/hero.png"}</script>';
    await adapter().publish(article({ html: withSchema, featuredImageUrl: "https://cdn.test/hero.png" }));
    expect(only().content).toContain('{"image":"https://example.com/wp-content/uploads/hero-');
  });

  it("leaves an image it cannot fetch where it was, and still publishes", async () => {
    wp.missingImages.add("https://cdn.test/a.png");
    await adapter().publish(article({ html: '<img src="https://cdn.test/a.png">' }));
    expect(only()).toMatchObject({ status: "publish", content: '<img src="https://cdn.test/a.png">' });
  });
});

describe("markup an account may not post", () => {
  const html =
    '<p>Kept</p><figure class="infographic"><svg><text>42</text></svg><figcaption>Chart</figcaption></figure><script type="application/ld+json">{"@type":"FAQPage"}</script>';

  it("is sent as it is when the account may post any HTML", async () => {
    await adapter().publish(article({ html }));
    expect(only().content).toBe(html);
  });

  it("is left out whole otherwise, so none of its text shows on the page", async () => {
    wp.account.anyHtml = false;
    await adapter().publish(article({ html }));
    expect(only().content).toBe("<p>Kept</p>");
  });
});

describe("update", () => {
  it("edits the same post, keeping the address and state of a live one", async () => {
    const post = wp.seed({ slug: "choose-a-chair", title: "Old title" });
    const result = await adapter().update(String(post.id), article({ html: "<p>New</p>", publishMode: "draft" }));
    expect(result).toEqual({ externalId: String(post.id), url: "https://example.com/choose-a-chair/", status: "publish" });
    const sent = wp.calls.at(-1)!;
    expect(sent.method).toBe("POST");
    expect(sent.body).not.toHaveProperty("status");
    expect(sent.body).not.toHaveProperty("slug");
    expect(only().content).toBe("<p>New</p>");
  });

  it("takes its own draft live once the connection publishes live", async () => {
    const post = wp.seed({ slug: "choose-a-chair", status: "draft" });
    expect((await adapter().update(String(post.id), article())).status).toBe("publish");
  });

  it("recognises the article by its title when the address was changed in WordPress", async () => {
    const post = wp.seed({ slug: "chairs", title: "How to choose a chair" });
    await adapter().update(String(post.id), article());
    expect(only().slug).toBe("chairs");
  });

  it("refuses a post that is another article, and changes nothing", async () => {
    const post = wp.seed({ slug: "about-us", title: "About us", content: "theirs" });
    await expect(adapter().update(String(post.id), article())).rejects.toThrow(/different article \("About us"\), so nothing was changed/);
    expect(only().content).toBe("theirs");
  });

  it("asks for a trashed post to be restored rather than editing it unseen", async () => {
    const post = wp.seed({ slug: "choose-a-chair__trashed", status: "trash" });
    await expect(adapter().update(String(post.id), article())).rejects.toThrow(/trash\. Restore it/);
  });

  it("publishes again when the post was deleted for good", async () => {
    const result = await adapter().update("999", article());
    expect(result).toMatchObject({ externalId: String(only().id), status: "publish" });
  });
});

describe("unpublish", () => {
  it("turns the post back into a draft", async () => {
    const post = wp.seed({});
    await adapter().unpublish(String(post.id));
    expect(only().status).toBe("draft");
  });
});

describe("testConnection", () => {
  it("proves a write and leaves nothing behind", async () => {
    expect(await adapter().testConnection()).toEqual({ ok: true });
    expect(wp.calls.map((c) => c.method)).toEqual(["POST", "DELETE"]);
    expect(wp.posts.size).toBe(0);
  });

  it("refuses an account that may write but not publish", async () => {
    wp.account.publish = false;
    const r = await adapter().testConnection();
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Author, Editor or Administrator/) });
    expect(wp.posts.size).toBe(0);
  });

  it("accepts an Author, and says what their posts will lack", async () => {
    wp.account.anyHtml = false;
    expect(await adapter().testConnection()).toMatchObject({ ok: true, note: expect.stringMatching(/FAQ markup, charts and videos/) });
  });

  it("falls back to WordPress's own DELETE override where a host blocks DELETE", async () => {
    wp.intercept = (c) => (c.method === "DELETE" ? new Response("", { status: 405 }) : null);
    expect(await adapter().testConnection()).toEqual({ ok: true });
    expect(wp.posts.size).toBe(0);
  });

  const anonymous = (authentication: object) => (c: { route: string }) =>
    c.route === "/" ? Response.json({ authentication }) : wpError(401, "rest_cannot_create", "Sorry, you are not allowed to create posts as this user.");

  it("tells an ignored login from application passwords being off", async () => {
    wp.intercept = anonymous({ "application-passwords": {} });
    expect((await adapter().testConnection()).error).toMatch(/did not recognise the login\. Create a new application password.*"Authorization" header/);
    wp.intercept = anonymous([]);
    expect((await adapter().testConnection()).error).toMatch(/Application passwords are turned off/);
  });

  it("says the site cannot be reached without repeating a stack trace", async () => {
    site.current = { fetch: async () => { throw Object.assign(new Error("getaddrinfo ENOTFOUND example.com"), { code: "ENOTFOUND" }); } };
    expect(await adapter().testConnection()).toEqual({ ok: false, error: "example.com could not be found. Check the spelling of the site URL." });
  });
});

describe("SEO plugin fields", () => {
  it("are sent for every plugin on publish and on update", async () => {
    const expected = seoPluginMeta({ title: "How to choose a chair", metaDescription: "A description", focusKeyword: "chair" });
    const { externalId } = await adapter().publish(article());
    expect(only().meta).toEqual(expected);
    wp.posts.get(Number(externalId))!.meta = {};
    await adapter().update(externalId, article());
    expect(only().meta).toEqual(expected);
  });
});

describe("WooCommerceAdapter", () => {
  const woo = () => new WooCommerceAdapter({ type: "woocommerce", siteUrl: "https://example.com", username: "u", applicationPassword: "p" });

  it("publishes and drafts the way WordPress does", async () => {
    expect((await woo().publish(article())).status).toBe("publish");
    expect((await woo().publish(article({ slug: "b", publishMode: "draft" }))).status).toBe("draft");
  });

  it("fails under its own name, not WordPress's", async () => {
    wp.account.create = false;
    await expect(woo().publish(article())).rejects.toThrow(/^WooCommerce publish failed \(403\)/);
  });
});

describe("Rank Math", () => {
  const rankMath = () => wp.calls.filter((c) => c.route === "/rankmath/v1/updateMeta");

  it("gets its fields through its own endpoint, before the post is public", async () => {
    let statusThen = "";
    wp.intercept = (c) => {
      if (c.route !== "/rankmath/v1/updateMeta") return null;
      statusThen = only().status;
      return Response.json({ slug: true });
    };
    const { externalId } = await adapter().publish(article());
    expect(statusThen).toBe("draft");
    expect(rankMath()[0].body).toEqual({
      objectType: "post",
      objectID: Number(externalId),
      meta: { rank_math_title: "How to choose a chair", rank_math_description: "A description", rank_math_focus_keyword: "chair" },
    });
    await adapter().update(externalId, article());
    expect(rankMath()).toHaveLength(2);
  });

  it("does not fail a publish on a site without it, or that refuses it", async () => {
    expect((await adapter().publish(article())).status).toBe("publish");
    wp.intercept = (c) => (c.route.startsWith("/rankmath") ? new Response("", { status: 500 }) : null);
    expect((await adapter().publish(article({ slug: "b" }))).status).toBe("publish");
  });
});
