// ---------------------------------------------------------------------------
// WordPress over the core REST API, with an application password
// ---------------------------------------------------------------------------
//
// The no-plugin path: a username and an application password the person makes
// in their own admin. What it takes beyond a bare "POST to wp/v2/posts":
//
//   drafts first  A new post is created as a draft, finished, and only then
//                 published. A step that fails removes the draft again, so the
//                 site never shows half an article and a retry starts clean.
//
//   own posts     An update reads the post first and refuses one that is not
//                 this article. Ids are per site: after a move from staging to
//                 the live site, post 42 may be somebody's own page.
//
//   images        Remote <img> sources and the featured image are copied to the
//                 site's media library, under a name that carries a fingerprint
//                 of the source address. The next update looks that name up and
//                 reuses the copy instead of uploading another.
//
//   markup        Structured data is a <script> in the body and charts are
//                 inline SVG. WordPress keeps those only for an account with
//                 `unfiltered_html` and strips them otherwise, in older versions
//                 leaving their text on the page. The post's own _links say
//                 which it is, and without the right they are left out.
//
//   SEO meta      Sent as `meta` on the post. WordPress writes only the keys the
//                 installed plugins registered for REST and drops the rest.
//                 Rank Math registers none and has its own endpoint, so it is
//                 asked there too.
//
// Every request goes to an address someone typed, so it goes through siteFetch
// (./site-fetch): public addresses only, checked after DNS, no redirects
// followed. A followed redirect turned a publish into a read, and the read's
// 200 was recorded as a published article.

import type { CMSAdapter, PublishPayload, PublishResult } from "./types";
import type { WordPressConfig } from "@/lib/types";
import { siteFetch } from "./site-fetch";
import { SEO_META_KEYS, seoPluginMeta } from "./wordpress-seo-meta";
import { fetchRemoteImage, fingerprintedFilename, remoteImageUrls } from "./remote-image";
import { normalizeSiteUrl } from "./wordpress-site-url";
import {
  APP_PASSWORDS_OFF,
  LOGIN_NOT_SEEN,
  NEEDS_HTTPS,
  WordPressError,
  explainAnswer,
  explainNetworkError,
  readAnswer,
} from "./wordpress-errors";

/** The `status` a payload asks for: the connection's publish mode, live when unset. */
function statusFor(article: PublishPayload): "publish" | "draft" {
  return article.publishMode === "draft" ? "draft" : "publish";
}

/** A post as wp/v2 returns it with context=edit; only the fields read here. */
type WpPost = {
  id: number;
  link?: string;
  slug?: string;
  status?: string;
  title?: { raw?: string; rendered?: string };
  _links?: Record<string, unknown>;
};

type WpInit = { method?: string; query?: Record<string, string>; json?: unknown; body?: Uint8Array<ArrayBuffer>; headers?: Record<string, string> };

/** The link relations WordPress adds to a post for what this account may do with it. */
const MAY_PUBLISH = "wp:action-publish";
const MAY_POST_ANY_HTML = "wp:action-unfiltered-html";

const TEST_POST_TITLE = "AltoRank connection test (safe to delete)";

const allows = (post: WpPost, action: string) => Boolean(post._links && action in post._links);

/** The body without the parts WordPress strips for an account that may not post any HTML. */
export function withoutUnfilteredMarkup(html: string): string {
  return html
    .replace(/<figure class="(?:infographic|video-embed)">[\s\S]*?<\/figure>\s*/gi, "")
    .replace(/<(script|svg|iframe)\b[\s\S]*?<\/\1\s*>\s*/gi, "");
}

export class WordPressAdapter implements CMSAdapter {
  protected baseUrl: string;
  protected auth: string;
  /**
   * What to call this connection in an error. WooCommerce stores are
   * WordPress sites and share every endpoint here, so WooCommerceAdapter
   * extends this class and only changes the name it fails under.
   */
  protected readonly platform: string = "WordPress";
  /**
   * A site on "Plain" permalinks has no /wp-json address; its API answers at
   * ?rest_route= instead. Learned from the first 404 and kept for the rest.
   */
  private plainPermalinks = false;

  constructor(config: WordPressConfig) {
    this.baseUrl = normalizeSiteUrl(config.siteUrl);
    this.auth = Buffer.from(`${config.username.trim()}:${config.applicationPassword.trim()}`).toString("base64");
  }

  private get host(): string {
    try {
      return new URL(this.baseUrl).host;
    } catch {
      return "";
    }
  }

  private url(route: string, query: Record<string, string> = {}): string {
    if (this.plainPermalinks) return `${this.baseUrl}/?${new URLSearchParams({ rest_route: `/${route}`, ...query })}`;
    const q = new URLSearchParams(query).toString();
    return `${this.baseUrl}/wp-json/${route}${q ? `?${q}` : ""}`;
  }

  /** One request to the REST API. Resolves with the parsed answer, throws a WordPressError. */
  private async call<T>(route: string, init: WpInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await siteFetch(this.url(route, init.query), {
        method: init.method ?? "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "AltoRank",
          Authorization: `Basic ${this.auth}`,
          ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      });
    } catch (err) {
      throw new WordPressError(explainNetworkError(err, this.baseUrl));
    }

    if (res.ok) {
      const data = (await res.json().catch(() => null)) as T | null;
      if (data !== null && typeof data === "object") return data;
      throw new WordPressError(
        "The site answered with a web page instead of data. Check that the address is a WordPress site. If it is, a maintenance page, a cache or a PHP warning can cause this: open the site, fix what it shows, then try again.",
      );
    }

    const answer = await readAnswer(res);
    if (answer.status === 404 && !answer.code && !this.plainPermalinks) {
      this.plainPermalinks = true;
      return this.call<T>(route, init);
    }
    if (answer.status === 401 && /^rest_(not_logged_in|cannot_|forbidden)/.test(answer.code)) {
      throw new WordPressError(await this.whyNotLoggedIn(), answer);
    }
    throw new WordPressError(explainAnswer(answer, this.baseUrl), answer);
  }

  /**
   * WordPress treated a request that carried a login as anonymous, which it can
   * do without a word. Its index, which needs no login, says whether application
   * passwords are off; otherwise it is the login itself.
   */
  private async whyNotLoggedIn(): Promise<string> {
    try {
      const res = await siteFetch(this.url(""), { headers: { Accept: "application/json", "User-Agent": "AltoRank" } });
      const index = (await res.json()) as { authentication?: Record<string, unknown> };
      if (index.authentication && !("application-passwords" in index.authentication)) {
        return this.baseUrl.startsWith("http:") ? NEEDS_HTTPS : APP_PASSWORDS_OFF;
      }
    } catch {
      // No index to read.
    }
    return LOGIN_NOT_SEEN;
  }

  /** Run one operation, naming it and the HTTP status in whatever it throws. */
  private async run<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const status = err instanceof WordPressError && err.answer ? ` (${err.answer.status})` : "";
      throw new Error(`${this.platform} ${what} failed${status}: ${(err as Error).message}`, { cause: err });
    }
  }

  private save(id: number | string, fields: object): Promise<WpPost> {
    // POST, not PUT: WordPress takes either for an edit, and some hosts block PUT.
    return this.call<WpPost>(`wp/v2/posts/${id}`, { method: "POST", query: { context: "edit" }, json: fields });
  }

  /** Delete for good. Falls back to WordPress's own override where a host blocks DELETE. */
  private async remove(id: number): Promise<boolean> {
    const forms: WpInit[] = [
      { method: "DELETE", query: { force: "true" } },
      { method: "POST", query: { force: "true", _method: "DELETE" } },
    ];
    for (const init of forms) {
      try {
        await this.call(`wp/v2/posts/${id}`, init);
        return true;
      } catch {
        // Try the other form, then report that it is still there.
      }
    }
    return false;
  }

  /**
   * The media-library copy of one remote image: the one an earlier publish
   * made, or a new upload attached to `postId`. Null when the image could not
   * be fetched or stored - a broken image is not worth failing the whole
   * publish over, and the original URL is left in place so the post still
   * renders.
   */
  private async sideload(src: string, postId: number): Promise<{ id: number; sourceUrl: string } | null> {
    // An address read out of HTML has its ampersands escaped.
    const url = src.replace(/&(?:amp|#38|#x26);/gi, "&");
    try {
      const image = await fetchRemoteImage(url);
      const filename = fingerprintedFilename(url, image.contentType);
      const slug = filename.slice(0, filename.lastIndexOf("."));
      const existing = await this.call<Array<{ id: number; source_url: string }>>("wp/v2/media", { query: { slug, per_page: "1" } }).catch(() => []);
      if (Array.isArray(existing) && existing[0]?.source_url) return { id: existing[0].id, sourceUrl: existing[0].source_url };

      const made = await this.call<{ id: number; source_url: string }>("wp/v2/media", {
        method: "POST",
        query: { post: String(postId) },
        headers: { "Content-Type": image.contentType, "Content-Disposition": `attachment; filename="${filename}"` },
        body: image.bytes,
      });
      return made.source_url ? { id: made.id, sourceUrl: made.source_url } : null;
    } catch {
      return null;
    }
  }

  /** The body with its remote images copied to the site, and the featured image's id there. */
  private async importImages(article: PublishPayload, html: string, postId: number): Promise<{ content: string; featured?: number }> {
    let content = html;
    // Longest first: one address can be the beginning of another.
    for (const src of remoteImageUrls(html, this.host).sort((a, b) => b.length - a.length)) {
      const copy = await this.sideload(src, postId);
      if (copy) content = content.split(src).join(copy.sourceUrl);
    }
    const featured = article.featuredImageUrl ? await this.sideload(article.featuredImageUrl, postId) : null;
    // The structured data names the featured image too.
    if (featured && article.featuredImageUrl) content = content.split(article.featuredImageUrl).join(featured.sourceUrl);
    return { content, ...(featured ? { featured: featured.id } : {}) };
  }

  /** Tag ids for tag names, making the ones the site lacks. wp/v2 takes ids only. */
  private async tagIds(names: string[] | undefined): Promise<number[]> {
    const ids: number[] = [];
    for (const name of names ?? []) {
      try {
        ids.push((await this.call<{ id: number }>("wp/v2/tags", { method: "POST", json: { name } })).id);
      } catch (err) {
        // "term_exists" carries the id of the tag that is already there; the
        // message is all readAnswer keeps, so look it up by name.
        if (!(err instanceof WordPressError) || err.answer?.code !== "term_exists") continue;
        const found = await this.call<Array<{ id: number; name: string }>>("wp/v2/tags", { query: { search: name, per_page: "100" } }).catch(() => []);
        const same = found.find((t) => t.name.toLowerCase() === name.toLowerCase());
        if (same) ids.push(same.id);
      }
    }
    return ids;
  }

  private fields(article: PublishPayload) {
    return {
      title: article.title,
      excerpt: article.metaDescription ?? "",
      meta: seoPluginMeta({
        title: article.title,
        metaDescription: article.metaDescription,
        focusKeyword: article.focusKeyword,
      }),
    };
  }

  /**
   * Rank Math's own way to write its fields. Most sites do not have it and
   * answer 404; an article without them is still a published article, so
   * nothing here fails a publish.
   */
  private async writeRankMath(postId: number, article: PublishPayload): Promise<void> {
    const all = seoPluginMeta(article);
    const keys = Object.values(SEO_META_KEYS.rankMath).filter((key) => key in all);
    await this.call("rankmath/v1/updateMeta", {
      method: "POST",
      json: { objectType: "post", objectID: postId, meta: Object.fromEntries(keys.map((key) => [key, all[key]])) },
    }).catch(() => null);
  }

  private toResult(post: WpPost): PublishResult {
    return {
      externalId: String(post.id),
      url: /^https?:\/\//i.test(post.link ?? "") ? post.link! : "",
      // What the site did, which is not always what was asked: an editor may
      // have scheduled or hidden the post. Only a public one counts as live.
      status: post.status === "publish" ? "publish" : "draft",
    };
  }

  publish(article: PublishPayload): Promise<PublishResult> {
    return this.run("publish", () => this.create(article));
  }

  private async create(article: PublishPayload): Promise<PublishResult> {
    const tags = await this.tagIds(article.tags);
    const draft = await this.call<WpPost>("wp/v2/posts", {
      method: "POST",
      query: { context: "edit" },
      json: { ...this.fields(article), content: article.html, slug: article.slug, status: "draft", ...(tags.length ? { tags } : {}) },
    });
    if (!draft.id) throw new WordPressError("The site did not say which post it saved. Look under Posts, Drafts in WordPress before trying again.");

    try {
      const body = allows(draft, MAY_POST_ANY_HTML) ? article.html : withoutUnfilteredMarkup(article.html);
      const { content, featured } = await this.importImages(article, body, draft.id);
      await this.writeRankMath(draft.id, article);
      const status = statusFor(article);
      if (status === "draft" && content === article.html && !featured) return this.toResult(draft);
      return this.toResult(
        await this.save(draft.id, { content, ...(status === "publish" ? { status } : {}), ...(featured ? { featured_media: featured } : {}) }),
      );
    } catch (err) {
      if (!(await this.remove(draft.id))) {
        throw new WordPressError(
          `${(err as Error).message} An unfinished draft of this article is still in WordPress under Posts, Drafts: delete it before you try again.`,
          err instanceof WordPressError ? err.answer : null,
        );
      }
      throw err;
    }
  }

  /**
   * Edit the post in place. It keeps the state it has on the site, with one
   * exception: a connection that publishes live takes its own draft live,
   * because that is what pressing Publish says.
   *
   * A post deleted for good is made again: there is nothing left to edit and
   * nothing a second copy could double.
   */
  update(externalId: string, article: PublishPayload): Promise<PublishResult> {
    return this.run("update", async () => {
      let current: WpPost;
      try {
        current = await this.call<WpPost>(`wp/v2/posts/${encodeURIComponent(externalId)}`, { query: { context: "edit" } });
      } catch (err) {
        if (err instanceof WordPressError && err.answer?.code === "rest_post_invalid_id") return this.create(article);
        throw err;
      }
      this.assertSameArticle(current, article);
      if (current.status === "trash") {
        throw new WordPressError("This article is in the WordPress trash. Restore it there (Posts, Trash) to update it, or delete it permanently to publish it again as a new post.");
      }

      const body = allows(current, MAY_POST_ANY_HTML) ? article.html : withoutUnfilteredMarkup(article.html);
      const { content, featured } = await this.importImages(article, body, current.id);
      await this.writeRankMath(current.id, article);
      const goLive = article.publishMode === "publish" && (current.status === "draft" || current.status === "pending");
      return this.toResult(
        await this.save(current.id, {
          ...this.fields(article),
          content,
          // A live post keeps its address.
          ...(current.status === "publish" ? {} : { slug: article.slug }),
          ...(goLive ? { status: "publish" } : {}),
          ...(featured ? { featured_media: featured } : {}),
        }),
      );
    });
  }

  /** Same slug (WordPress may have added "-2") or same title. Neither means it is another post. */
  private assertSameArticle(post: WpPost, article: PublishPayload): void {
    const plain = (s: string | undefined) => (s ?? "").replace(/&[^;\s]+;|[^\p{L}\p{N}]+/gu, "").toLowerCase();
    // A trashed post's slug carries a suffix of WordPress's own.
    const slug = (post.slug ?? "").replace(/__trashed(-\d+)?$/, "");
    if (slug === article.slug || slug.replace(/-\d+$/, "") === article.slug) return;
    const title = plain(post.title?.raw ?? post.title?.rendered);
    if (title && title === plain(article.title)) return;
    throw new WordPressError(
      `Post ${post.id} on ${this.host} is a different article ("${(post.title?.raw ?? "untitled").slice(0, 80)}"), so nothing was changed. If you connected another site since this article was published, connect the first one again. If you renamed the post in WordPress, give it this article's title there.`,
    );
  }

  unpublish(externalId: string): Promise<void> {
    return this.run("unpublish", async () => {
      await this.save(externalId, { status: "draft" });
    });
  }

  /**
   * Saves an empty draft and deletes it again. Reading proves nothing here:
   * WordPress shows its posts to anyone, so a wrong password, an account that
   * may not publish and a firewall that blocks writing all passed a read.
   */
  async testConnection(): Promise<{ ok: boolean; error?: string; note?: string }> {
    try {
      const post = await this.call<WpPost>("wp/v2/posts", {
        method: "POST",
        query: { context: "edit" },
        json: { title: TEST_POST_TITLE, content: "", status: "draft" },
      });
      if (!post.id) return { ok: false, error: "The site did not save a test draft. Check that WordPress is up to date, then try again." };
      const removed = await this.remove(post.id);
      if (!allows(post, MAY_PUBLISH)) {
        return { ok: false, error: "This WordPress account can write drafts but not publish them. Connect with an account whose role is Author, Editor or Administrator (WordPress admin, Users)." };
      }
      const notes = [
        ...(allows(post, MAY_POST_ANY_HTML)
          ? []
          : ["WordPress removes FAQ markup, charts and videos from this account's posts. Connect an Editor or Administrator account to keep them."]),
        ...(removed ? [] : [`A draft called "${TEST_POST_TITLE}" could not be removed; you can delete it in WordPress.`]),
      ];
      return { ok: true, ...(notes.length ? { note: notes.join(" ") } : {}) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}
