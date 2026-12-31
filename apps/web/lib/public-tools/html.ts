// ---------------------------------------------------------------------------
// Reading raw HTML the way a non-rendering crawler does
// ---------------------------------------------------------------------------
//
// No DOM and no JavaScript, on purpose: what these tools report is what a
// crawler that does not render sees. Tag matching tolerates attributes in
// any order, either quote style, unquoted values and a `>` inside a quoted
// value, which the regexes of the old free-tools generators (removed
// 2026-10-27) did not. Comments are removed first, so a
// commented-out tag is not reported as present.

// The site check reads homepages through this file, also from the CLI and the
// MCP server, so the import is relative: tsx does not resolve the @/ alias.
import { decode, decodeEntities, stripTags } from "../audit/html-utils";

export { decode, stripTags };

/** `html` without its comments, or without its scripts and styles as well. */
function strip(html: string, scriptsToo: boolean): string {
  // "<style/>" is a whole element inside an SVG, the only place sites write it.
  const opening = /<!--|<(script|(?:style|title)(?!(?:[^<>]*[\s"'])?\/>))(?=[\s/>])|<[a-z][^\s/>]*/gi;
  let out = "";
  let kept = 0;
  let drawing = false;
  for (let m; (m = opening.exec(html)); ) {
    const from = opening.lastIndex;
    const word = m[1]?.toLowerCase();
    const name = drawing && word === "title" ? undefined : word; // the title of a drawing holds markup
    if (!name && m[0] !== "<!--") {
      const { end } = readTag(html, from);
      if (!end) break;
      // "What the <script> tag does" opens no script in an attribute, and a
      // ">" there ends no tag for whoever drops the tags next.
      out += html.slice(kept, from) + html.slice(from, end - 1).replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      kept = end - 1;
      drawing ||= m[0].toLowerCase() === "<svg";
      opening.lastIndex = end;
      continue;
    }
    const closing = name ? new RegExp(name === "title" ? "</title(?=[\\s/>])" : `</${name}\\s*>`, "gi") : /-->/g;
    closing.lastIndex = name ? from : m.index + 2; // "<!-->" is a whole comment
    const end = closing.exec(html);
    if (!end) break;
    if (name === "title") {
      out += html.slice(kept, from) + html.slice(from, end.index).replaceAll("<", "&lt;"); // and none in a title
      kept = end.index;
    } else if (!name || scriptsToo) {
      out += html.slice(kept, m.index);
      kept = closing.lastIndex;
    }
    opening.lastIndex = closing.lastIndex;
  }
  return out + html.slice(kept);
}

/** Comments out. A `<!--` inside a script or style is text there, and stays. */
export function stripComments(html: string): string {
  return strip(html, false);
}

/** Comments, scripts and styles out, so a tag in a JavaScript string is not reported as the page's own. */
export function stripScripts(html: string): string {
  return strip(html, true);
}

/**
 * One attribute, as a browser reads it: a quote opens a value only right after
 * the "=". The stray one in `content="15" pumps"` then ends with its own tag,
 * where pairing quotes would swallow the tags after it.
 */
const ATTRIBUTE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;

/** The attributes from `at`, just past a tag's name, and where the tag ends: 0 when it never does. */
function readTag(html: string, at: number): { attrs: Record<string, string>; end: number } {
  const attrs: Record<string, string> = {};
  ATTRIBUTE.lastIndex = at;
  for (let m; (m = ATTRIBUTE.exec(html)); at = ATTRIBUTE.lastIndex) {
    const name = m[1].toLowerCase();
    if (Object.hasOwn(attrs, name)) continue; // the first occurrence wins, as in a browser
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return { attrs, end: html.indexOf(">", at) + 1 };
}

/** Lower-cased attribute names to entity-decoded values. A bare attribute maps to "". */
export function parseAttributes(inside: string): Record<string, string> {
  return readTag(inside, 0).attrs;
}

export interface Tag {
  attrs: Record<string, string>;
  /** Offset in the (comment-stripped) HTML. */
  index: number;
}

/** Every start tag `<name ...>`. For void elements (meta, link, base, html). */
export function findTags(html: string, name: string): Tag[] {
  const out: Tag[] = [];
  const opening = new RegExp(`<${name}(?=[\\s/>])`, "gi");
  for (let m; (m = opening.exec(html)); ) {
    const { attrs, end } = readTag(html, opening.lastIndex);
    if (!end) break;
    out.push({ attrs, index: m.index });
    opening.lastIndex = end;
  }
  return out;
}

export interface Element extends Tag {
  inner: string;
}

/** Every `<name ...>inner</name>`. Not nested-aware: fine for a, title, h1, script. */
export function findElements(html: string, name: string): Element[] {
  const out: Element[] = [];
  const opening = new RegExp(`<${name}(?=[\\s>])`, "gi");
  const closing = new RegExp(`</${name}\\s*>`, "gi");
  for (let m; (m = opening.exec(html)); ) {
    const { attrs, end } = readTag(html, opening.lastIndex);
    closing.lastIndex = end;
    const close = end ? closing.exec(html) : null;
    if (!close) break;
    out.push({ attrs, inner: html.slice(end, close.index), index: m.index });
    opening.lastIndex = closing.lastIndex;
  }
  return out;
}

/** The text of every JSON-LD block, ready for JSON.parse. Whether it is valid is the caller's question. */
export function jsonLdBlocks(html: string): string[] {
  return findElements(stripComments(html), "script")
    .filter((s) => (s.attrs.type ?? "").trim().toLowerCase() === "application/ld+json")
    .map((s) => s.inner.trim().replace(/^<!\[CDATA\[|\]\]>$/g, ""));
}

/** The <head> part: up to </head>, or up to <body> when the close tag is missing. */
export function headOf(html: string): string {
  const end = html.search(/<\/head\s*>|<body[\s>]/i);
  return end >= 0 ? html.slice(0, end) : html;
}

/** Meta tags as `name|property|http-equiv` (lower-cased) -> every content value in order. */
export function metaMap(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { attrs } of findTags(html, "meta")) {
    const key = (attrs.name ?? attrs.property ?? attrs["http-equiv"] ?? "").trim().toLowerCase();
    if (!key || attrs.content === undefined) continue;
    const list = out.get(key) ?? [];
    list.push(attrs.content.trim());
    out.set(key, list);
  }
  return out;
}

/** rel tokens, lower-cased: rel="Canonical nofollow" -> ["canonical", "nofollow"]. */
export function relTokens(rel: string | undefined): string[] {
  return (rel ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * The text a reader of the raw HTML gets from <body>: scripts, styles,
 * templates, noscript and inline SVG removed, tags stripped, entities decoded.
 */
export function visibleText(html: string): string {
  const clean = stripComments(html);
  const bodyStart = clean.search(/<body[\s>]/i);
  const body = bodyStart >= 0 ? clean.slice(bodyStart) : clean.slice(Math.max(0, clean.search(/<\/head\s*>/i)));
  return stripTags(
    body
      .replace(/<(script|style|template|noscript|svg|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<(br|p|div|li|h[1-6]|tr|td|th|section|article)\b[^>]*>/gi, " $&"),
  );
}

export function wordCount(textValue: string): number {
  return textValue.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** The <title>, decoded. The first one; a page with several is reported by the caller. */
export function titleOf(html: string): string | null {
  const clean = stripComments(html);
  const t = findElements(headOf(clean), "title")[0] ?? findElements(clean, "title")[0];
  return t ? decode(t.inner) : null;
}

/** Truncate for a table cell. */
export function clip(s: string, max = 120): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Map with a concurrency limit, keeping input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
