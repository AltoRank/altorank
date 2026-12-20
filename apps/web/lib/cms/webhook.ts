// ---------------------------------------------------------------------------
// Generic webhook: POST the article to a URL the customer controls
// ---------------------------------------------------------------------------
//
// PAYLOAD CONTRACT
//
// Every request is a JSON POST to the configured URL with these headers:
//
//   Content-Type:        application/json
//   Authorization:       Bearer <secret>          when a secret is configured
//   X-Webhook-Signature: sha256=<hex HMAC-SHA256 of the raw body, keyed by
//                        the secret>              when a secret is configured
//   plus any custom headers from the connection
//
// and one of these bodies, discriminated by `event`:
//
//   { "event": "publish_articles", "publish_mode": "draft" | "publish",
//     "articles": [ Article, ... ] }
//       New articles to publish. Always an array, even for one article, so a
//       consumer written for the batch case needs no second code path.
//       `publish_mode` is what the connection asked for; the receiver is the
//       CMS here, so it decides what a draft looks like on its side.
//   { "event": "update_article", "article": Article }
//       An article that already went out and has changed (a refresh). Match it
//       on `id`, or on `slug` if you did not keep ids.
//   { "event": "unpublish_article", "article": { "id": "<id>" } }
//       Take it down. `id` is whatever your endpoint returned as `id` when it
//       accepted the article, or our article id if it returned nothing.
//   { "event": "test" }
//       Sent when the connection is saved. Reply 2xx and do nothing.
//
// Article:
//   {
//     "id":               "<our article id>",
//     "title":            "...",
//     "content_markdown": "...",      Markdown with front matter
//     "content_html":     "<p>...",
//     "meta_description": "..." | null,
//     "created_at":       "2026-09-04T10:00:00.000Z",
//     "published_at":     "2026-09-04T10:00:00.000Z" | null,   first publish, kept across republishes
//     "updated_at":       "2026-09-28T10:00:00.000Z" | null,   this push
//     "image_url":        "https://..." | null,   featured image
//     "slug":             "kebab-case",
//     "tags":             ["..."],
//     "schema":           [{ "@type": "BlogPosting", ... }, { "@type": "FAQPage", ... }]
//                         JSON-LD objects for the page; `content_html` does
//                         not carry them, so place them in <head> or the body
//   }
//
// Response: any 2xx. If the body is JSON with `id` and/or `url`, they are
// stored as the article's external id and public URL.
//
// DELIVERY
//
// lib/cms/delivery.ts: three attempts with backoff (0.5s, 2s) on network
// errors, 429 and 5xx; a 4xx other than 429 is the endpoint saying no and is
// not retried. Each attempt is reported through `AdapterContext.onDelivery`,
// which the publish core turns into a publish_log row.

import type { AdapterContext, CMSAdapter, PublishPayload, PublishResult } from "./types";
import type { WebhookConfig } from "@/lib/types";
import crypto from "node:crypto";
import { deliverWithRetry, MAX_ATTEMPTS, RETRY_DELAYS_MS } from "./delivery";

export { MAX_ATTEMPTS, RETRY_DELAYS_MS };

/** The article as the contract above describes it. */
export function webhookArticle(article: PublishPayload) {
  return {
    id: article.id ?? null,
    title: article.title,
    content_markdown: article.markdown ?? "",
    content_html: article.html,
    meta_description: article.metaDescription ?? null,
    created_at: article.createdAt ?? article.publishedAt ?? new Date().toISOString(),
    // Additive: when it first went out and this push, for a consumer that
    // renders "published" and "updated" dates.
    published_at: article.publishedAt ?? null,
    updated_at: article.modifiedAt ?? null,
    image_url: article.featuredImageUrl ?? null,
    slug: article.slug,
    tags: article.tags ?? [],
    schema: article.structuredData ?? [],
  };
}

export class WebhookAdapter implements CMSAdapter {
  private url: string;
  private secret: string | undefined;
  private customHeaders: Record<string, string>;
  private singleAttempt: boolean;
  private onDelivery?: AdapterContext["onDelivery"];

  constructor(config: WebhookConfig, context: AdapterContext = {}) {
    this.url = config.url;
    this.secret = config.secret;
    this.customHeaders = config.headers ?? {};
    this.singleAttempt = context.singleAttempt === true;
    this.onDelivery = context.onDelivery;
  }

  private headersFor(body: string): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.customHeaders,
    };
    if (this.secret) {
      headers["Authorization"] = `Bearer ${this.secret}`;
      headers["X-Webhook-Signature"] =
        `sha256=${crypto.createHmac("sha256", this.secret).update(body).digest("hex")}`;
    }
    return headers;
  }

  /** POST with retries (lib/cms/delivery.ts). */
  private deliver(body: string, what: string): Promise<Response> {
    return deliverWithRetry({
      send: () => fetch(this.url, { method: "POST", headers: this.headersFor(body), body }),
      what: `Webhook ${what}`,
      endpoint: this.url,
      singleAttempt: this.singleAttempt,
      onDelivery: this.onDelivery,
    });
  }

  private async send(payload: unknown, what: string): Promise<PublishResult> {
    const body = JSON.stringify(payload);
    const res = await this.deliver(body, what);

    // Try to extract id/url from response, but don't require it
    let externalId = "";
    let url = "";
    try {
      const data = await res.json();
      externalId = String(data.id ?? data.externalId ?? "");
      url = data.url ?? data.link ?? "";
    } catch {
      // Response may not be JSON — that's fine
    }
    return { externalId, url };
  }

  async publish(article: PublishPayload): Promise<PublishResult> {
    const result = await this.send(
      { event: "publish_articles", publish_mode: article.publishMode ?? "publish", articles: [webhookArticle(article)] },
      "publish",
    );
    // An endpoint that returns no id gets ours, so an update can name it.
    return { ...result, externalId: result.externalId || article.id || "" };
  }

  async update(externalId: string, article: PublishPayload): Promise<PublishResult> {
    const result = await this.send(
      { event: "update_article", article: { ...webhookArticle(article), id: article.id ?? externalId } },
      "update",
    );
    return { ...result, externalId: result.externalId || externalId };
  }

  async unpublish(externalId: string): Promise<void> {
    await this.deliver(
      JSON.stringify({ event: "unpublish_article", article: { id: externalId } }),
      "unpublish",
    );
  }

  /** One attempt, no retries: a connection test should answer quickly. */
  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const body = JSON.stringify({ event: "test" });
      const res = await fetch(this.url, { method: "POST", headers: this.headersFor(body), body });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
}
