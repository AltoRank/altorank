// ---------------------------------------------------------------------------
// The article on the clipboard, formatted: headings, links and pictures
// ---------------------------------------------------------------------------
//
// "Copy HTML" puts markup on the clipboard as text, and a page editor
// (WordPress, Wix, Squarespace, Google Docs) pastes it as text: the reader
// sees tags. This writes the same article as `text/html`, which those editors
// paste as headings, links and lists, with a plain version beside it for
// anywhere that takes only words.
//
// Browser only, and called inside the click: Safari refuses a clipboard write
// that starts after an await.

const KEPT_ATTRIBUTES = new Set(["href", "src", "alt", "title", "colspan", "rowspan", "start", "allow", "allowfullscreen", "width", "height"]);
const BLOCKS = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr, figcaption";

/** The two versions. A link or picture address relative to the site becomes a full one, since the paste lands on another page. */
export function richArticle(html: string, siteUrl: string): { html: string; plain: string } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    for (const name of el.getAttributeNames()) {
      // The editor's own classes and markers mean nothing on the other side.
      if (!KEPT_ATTRIBUTES.has(name)) el.removeAttribute(name);
    }
    for (const name of ["href", "src"]) {
      const value = el.getAttribute(name);
      if (!value || value.startsWith("#")) continue;
      try {
        el.setAttribute(name, new URL(value, siteUrl).href);
      } catch {
        // Not an address: left as the writer typed it.
      }
    }
  }
  const lines = Array.from(doc.body.querySelectorAll(BLOCKS))
    // A paragraph inside a list item is that item's line, not another one.
    .filter((el) => !el.querySelector(BLOCKS))
    .map((el) => {
      const cells = el.tagName === "TR" ? Array.from(el.children).map((c) => c.textContent ?? "").join("\t") : (el.textContent ?? "");
      return cells.replace(/[ \n]+/g, " ").trim();
    })
    .filter(Boolean);
  return { html: doc.body.innerHTML, plain: lines.join("\n\n") || (doc.body.textContent ?? "").trim() };
}

/** Write both versions. Throws when the browser refused, so nothing says "copied" that was not. */
export async function copyRich(article: { html: string; plain: string }): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([article.html], { type: "text/html" }),
          "text/plain": new Blob([article.plain], { type: "text/plain" }),
        }),
      ]);
      return;
    } catch {
      // Refused, or a type it does not take: the older way below.
    }
  }
  let set = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData.setData("text/html", article.html);
    e.clipboardData.setData("text/plain", article.plain);
    set = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    if (!document.execCommand("copy") || !set) throw new Error("The browser refused the copy");
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}
