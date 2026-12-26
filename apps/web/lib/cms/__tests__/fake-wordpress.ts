/**
 * A small WordPress, answering wp/v2 the way a real one did when the adapter
 * was run against it: the same status codes, error codes and `_links`. In
 * memory, so a test reads as "a site in this state" rather than as a list of
 * responses in call order.
 */

type Post = {
  id: number;
  slug: string;
  status: string;
  title: string;
  content: string;
  excerpt?: string;
  meta?: Record<string, string>;
  featured_media?: number;
  tags?: number[];
};

export type Call = { method: string; url: URL; route: string; headers: Record<string, string>; body: unknown };

const error = (status: number, code: string, message = code) => Response.json({ code, message, data: { status } }, { status });

export class FakeWordPress {
  readonly host = "https://example.com";
  posts = new Map<number, Post>();
  media: Array<{ id: number; slug: string; source_url: string }> = [];
  tags: Array<{ id: number; name: string }> = [];
  calls: Call[] = [];
  images: string[] = [];
  private nextId = 10;

  /** What the connected account may do. */
  account = { create: true, publish: true, anyHtml: true };
  /** Whether /wp-json exists, or only ?rest_route= ("Plain" permalinks). */
  plainPermalinks = false;
  /** Replaces the whole site: a firewall, a redirect, a host's error page. */
  intercept: ((call: Call) => Response | null) | null = null;
  /** Addresses of images that cannot be downloaded. */
  missingImages = new Set<string>();

  fetch = async (address: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array } = {}): Promise<Response> => {
    const url = new URL(address);
    if (url.origin !== this.host) {
      this.images.push(address);
      if (this.missingImages.has(address)) return new Response("", { status: 404 });
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    }

    const viaQuery = url.searchParams.get("rest_route");
    const route = (viaQuery ?? url.pathname.replace(/^\/wp-json/, "")).replace(/\/+$/, "") || "/";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call: Call = { method: init.method ?? "GET", url, route, headers: init.headers ?? {}, body };
    this.calls.push(call);

    const taken = this.intercept?.(call);
    if (taken) return taken;
    if (this.plainPermalinks && !viaQuery) return new Response("<html>Not found</html>", { status: 404, headers: { "content-type": "text/html" } });
    return this.answer(call);
  };

  private answer({ method: verb, route, url, body, headers }: Call): Response {
    const method = url.searchParams.get("_method") ?? verb;
    if (route === "/wp/v2/posts" && method === "POST") {
      if (!this.account.create) return error(403, "rest_cannot_create", "Sorry, you are not allowed to create posts as this user.");
      return this.write({ id: this.nextId++, slug: "", status: "draft", title: "", content: "" }, body as Partial<Post>, 201);
    }
    const one = route.match(/^\/wp\/v2\/posts\/(\d+)$/);
    if (one) {
      const post = this.posts.get(Number(one[1]));
      if (!post) return error(404, "rest_post_invalid_id", "Invalid post ID.");
      if (method === "DELETE") {
        this.posts.delete(post.id);
        return Response.json({ deleted: true });
      }
      if (method === "GET") return Response.json(this.view(post));
      return this.write(post, body as Partial<Post>, 200);
    }
    if (route === "/wp/v2/media" && method === "GET") {
      return Response.json(this.media.filter((m) => m.slug === url.searchParams.get("slug")));
    }
    if (route === "/wp/v2/media" && method === "POST") {
      const name = headers["Content-Disposition"].match(/filename="([^"]+)"/)![1];
      const made = { id: this.nextId++, slug: name.replace(/\.[^.]+$/, ""), source_url: `${this.host}/wp-content/uploads/${name}` };
      this.media.push(made);
      return Response.json(made, { status: 201 });
    }
    if (route === "/wp/v2/tags" && method === "POST") {
      const { name } = body as { name: string };
      if (this.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) return error(400, "term_exists");
      const made = { id: this.nextId++, name };
      this.tags.push(made);
      return Response.json(made, { status: 201 });
    }
    if (route === "/wp/v2/tags") return Response.json(this.tags);
    return error(404, "rest_no_route", "No route was found matching the URL and request method.");
  }

  private write(post: Post, fields: Partial<Post>, status: number): Response {
    if (fields.status === "publish" && !this.account.publish) {
      return error(403, "rest_cannot_publish", "Sorry, you are not allowed to publish posts in this post type.");
    }
    if (fields.tags?.some((t) => typeof t !== "number")) return error(400, "rest_invalid_param");
    const saved = { ...post, ...fields };
    const others = [...this.posts.values()].filter((p) => p.id !== saved.id);
    if (saved.slug && others.some((p) => p.slug === saved.slug)) saved.slug += "-2";
    this.posts.set(saved.id, saved);
    return Response.json(this.view(saved), { status });
  }

  private view(p: Post) {
    return {
      id: p.id,
      link: p.status === "publish" ? `${this.host}/${p.slug}/` : `${this.host}/?p=${p.id}`,
      slug: p.slug,
      status: p.status,
      title: { raw: p.title, rendered: p.title },
      _links: {
        self: [{}],
        ...(this.account.publish ? { "wp:action-publish": [{}] } : {}),
        ...(this.account.anyHtml ? { "wp:action-unfiltered-html": [{}] } : {}),
      },
    };
  }

  /** A post somebody else wrote, or one from an earlier publish. */
  seed(post: Partial<Post>): Post {
    const made: Post = { id: this.nextId++, slug: "seeded", status: "publish", title: "Seeded", content: "", ...post };
    this.posts.set(made.id, made);
    return made;
  }
}

export { error as wpError };
