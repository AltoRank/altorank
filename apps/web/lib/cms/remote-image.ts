// ---------------------------------------------------------------------------
// Remote images, fetched for upload into a CMS media library
// ---------------------------------------------------------------------------
//
// A generated article references its images by URL on our storage. Publishing
// that URL as-is hot-links the customer's post to a bucket they do not control:
// the picture disappears the day the workspace is deleted, and every page view
// on their site is a request to ours. The REST adapter downloads each one and
// uploads it to the site's own media library instead; the WordPress plugin does
// the same in PHP (media_sideload_image).

//
// An image address comes from the article, and anyone can write one, so the
// download goes through siteFetch: public addresses only, checked after DNS,
// with a size cap and a deadline. Redirects are followed here, by hand, so
// each hop gets the same check.

import { createHash } from "node:crypto";
import { siteFetch } from "./site-fetch";

const MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

export type RemoteImage = {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  contentType: string;
};

/**
 * Every absolute http(s) <img src> in the document that is not already on the
 * destination host. Relative sources are the site's own and are left alone.
 */
export function remoteImageUrls(html: string, destinationHost: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    const src = m[1];
    if (!/^https?:\/\//i.test(src)) continue;
    try {
      if (new URL(src).host === destinationHost) continue;
    } catch {
      continue;
    }
    out.add(src);
  }
  return [...out];
}

/** Download one image. Throws on non-image responses and on anything over 10MB. */
export async function fetchRemoteImage(url: string): Promise<RemoteImage> {
  let target = url;
  let res = await requestImage(target);
  for (let hop = 0; hop < MAX_REDIRECTS && res.status >= 300 && res.status < 400; hop++) {
    const location = res.headers.get("location");
    if (!location) break;
    target = new URL(location, target).toString();
    res = await requestImage(target);
  }
  if (!res.ok) throw new Error(`Image fetch failed (${res.status}): ${url}`);

  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("image/")) {
    throw new Error(`Not an image (${contentType || "no content-type"}): ${url}`);
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) throw new Error(`Image over 10MB: ${url}`);

  return { bytes, filename: filenameFor(url, contentType), contentType };
}

function requestImage(url: string): Promise<Response> {
  return siteFetch(url, { headers: { "User-Agent": "AltoRank" }, timeoutMs: IMAGE_TIMEOUT_MS, maxBytes: MAX_BYTES });
}

/**
 * The same name with a short fingerprint of the source address before the
 * extension: "chart-3f2a9c01d4.png". A CMS that names an upload after its file
 * can then be asked whether it already has this image.
 */
export function fingerprintedFilename(url: string, contentType: string): string {
  const name = filenameFor(url, contentType);
  const dot = name.lastIndexOf(".");
  const stem = name.slice(0, dot).replace(/\./g, "-").slice(0, 60);
  return `${stem}-${imageFingerprint(url)}${name.slice(dot)}`.toLowerCase();
}

export function imageFingerprint(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 10);
}

/** A safe filename: the URL's last path segment when it has one, else derived from the type. */
export function filenameFor(url: string, contentType: string): string {
  const ext = EXTENSION_BY_TYPE[contentType] ?? "img";
  let base = "";
  try {
    base = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    base = "";
  }
  base = base.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!base) return `image.${ext}`;
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${ext}`;
}
