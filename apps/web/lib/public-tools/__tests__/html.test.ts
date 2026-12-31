import { describe, expect, it } from "vitest";
import { isHtmlPage } from "@/lib/audit/html-utils";
import { findElements, findTags, jsonLdBlocks, metaMap, parseAttributes, stripComments, stripScripts, stripTags, titleOf } from "../html";

// The site check reads homepages with these too, so a page they misread is a
// wrong fail on the first thing a visitor sees.

describe("reading tags", () => {
  it("reads attributes in any order, in either quote style or none", () => {
    expect(parseAttributes(` NAME=description content='Pumps "and" valves' data-x = "a > b" async/`)).toEqual({
      name: "description",
      content: 'Pumps "and" valves',
      "data-x": "a > b",
      async: "",
    });
    expect(parseAttributes(` href=/a/b?x=1&amp;y=2 href="/second"`)).toEqual({ href: "/a/b?x=1&y=2" });
    expect(parseAttributes(` constructor="a" __proto__="b"`).constructor).toBe("a");
    // Without quotes the last slash belongs to the address, not to the tag.
    expect(findTags(`<a href=/docs/><img src=/a.png /><img src="/b.png"/>`, "a")[0].attrs.href).toBe("/docs/");
    expect(findTags(`<img src=/a.png /><img src="/b.png"/>`, "img").map((t) => t.attrs.src)).toEqual(["/a.png", "/b.png"]);
  });

  it("ends a tag with a stray quote where a browser does, not at the next quote on the page", () => {
    const page = `<meta name="keywords" content="15" pumps"><meta name="description" content="Pumps">`;
    expect(metaMap(page).get("description")).toEqual(["Pumps"]);
    expect(metaMap(`<meta name=viewport" content="x"><meta name="description" content="Pumps">`).get("description")).toEqual(["Pumps"]);
  });

  it("tells a tag from one whose name starts the same", () => {
    expect(findTags("<h1>a</h1><h10>b</h10><h1/><H1 class=x>c</H1><h1-x></h1-x>", "h1")).toHaveLength(3);
    expect(findElements("<title >a</title ><titles>b</titles>", "title").map((t) => t.inner)).toEqual(["a"]);
  });
});

describe("comments and scripts", () => {
  it("takes comments out, and leaves a <!-- inside a script alone", () => {
    expect(stripComments("a<!-- <h1> -->b<!-->c<!--->d")).toBe("abcd");
    const page = `<script>var open = "<!--";</script><h1>Acme</h1><!-- end -->`;
    expect(stripComments(page)).toBe(`<script>var open = "<!--";</script><h1>Acme</h1>`);
    expect(stripScripts(page)).toBe("<h1>Acme</h1>");
    expect(stripScripts("<style>/* <h1> */</style><scripts>x</scripts>")).toBe("<scripts>x</scripts>");
  });

  it("closes an empty style where a drawing closes it", () => {
    expect(stripScripts(`<svg><style/></svg><h1>Acme</h1><style media="print">p{}</style>`)).toBe("<svg><style/></svg><h1>Acme</h1>");
    expect(stripScripts(`<svg><style type="text/css" /></svg><h1>Acme</h1><!-- end -->`)).toBe(`<svg><style type="text/css" /></svg><h1>Acme</h1>`);
    expect(stripScripts("<style data-href=/css/>/* the <h1> */</style><h1>Acme</h1>")).toBe("<h1>Acme</h1>"); // a value, not a "/>"
    // A script is not closed that way: a browser reads on to the next </script>.
    expect(stripScripts(`<script src="/a.js"/><h1>Lost</h1><script></script><h1>Acme</h1>`)).toBe("<h1>Acme</h1>");
  });

  it("reads a title as text, whatever tags it names", () => {
    const rest = `<script type="application/ld+json">{}</script></head><body><!-- <h1>Old</h1> --><h1>Acme</h1><script>1</script>`;
    for (const title of ["What the <script> tag does", "How to write <!-- in HTML", "Style with <style>, <h1> or CSS"]) {
      const page = `<head><title>${title}</title>${rest}`;
      expect(titleOf(page), title).toBe(title);
      expect(titleOf(stripScripts(page)), title).toBe(title);
      expect(jsonLdBlocks(page), title).toEqual(["{}"]);
      expect(findTags(stripScripts(page), "h1"), title).toHaveLength(1);
    }
    expect(stripComments("<svg><title/></svg>a<!-- b --><title>c</title>")).toBe("<svg><title/></svg>a<title>c</title>");
  });

  it("reads an attribute as text, whatever tags it names", () => {
    const rest = `<script type="application/ld+json">{}</script></head><body><!-- <h1>Old</h1> --><h1>Acme</h1><svg><title>Home</title></svg><script>1</script>`;
    for (const text of ["Check your <title> tag", "What <script> does", "Where <style> goes", "One <h1> a page", "How to write <!-- in HTML"]) {
      const page = `<head><title>Acme</title><meta name="description" content="${text}">${rest}`;
      expect(metaMap(stripScripts(page)).get("description"), text).toEqual([text]);
      expect(jsonLdBlocks(page), text).toEqual(["{}"]);
      expect(findTags(stripScripts(page), "h1"), text).toHaveLength(1);
    }
  });

  it("leaves nothing of an attribute behind when the tags go", () => {
    const image = `<img alt="" src="data:image/svg+xml;utf8,<svg><text>Loading</text></svg>">`;
    expect(stripTags(stripScripts(`<b class="[&>svg]:h-4" data-x="<!-- a --> > b">Shop</b>${image}`)).trim()).toBe("Shop");
  });

  it("reads the title of a drawing as markup, and ends it with the drawing", () => {
    const icon = "<svg><title>Home</title></svg>";
    expect(stripScripts(`<svg><title>Logo</svg><h1>Acme</h1><!-- old -->${icon}`)).toBe(`<svg><title>Logo</svg><h1>Acme</h1>${icon}`);
    expect(stripScripts("<SVG><title>Acme<!-- --> logo</title></SVG>")).toBe("<SVG><title>Acme logo</title></SVG>"); // as React writes it
  });

  it("ends a title where a browser does", () => {
    for (const end of ["</title/>", "</title foo>", "</TITLE\n>", "</title <"]) {
      expect(findTags(stripScripts(`<title>Acme${end}<h1>Acme</h1><svg><title>Home</title></svg>`), "h1"), end).toHaveLength(1);
    }
  });

  it("reads JSON-LD whatever the quotes, and not from a comment", () => {
    const json = `{"@type":"Organization"}`;
    for (const type of [`"application/ld+json"`, "application/ld+json", `' Application/LD+JSON '`, `"application/ld&#43;json"`]) {
      expect(jsonLdBlocks(`<script data-n="1" type=${type} id=a>\n${json}\n</script>`), type).toEqual([json]);
    }
    expect(jsonLdBlocks(`<script type="application/ld+json"><![CDATA[${json}]]></script>`)).toEqual([json]);
    expect(jsonLdBlocks(`<!-- <script type="application/ld+json">${json}</script> --><script type="text/javascript">${json}</script>`)).toEqual([]);
  });

  // The regexes these replaced took over 8 seconds on 100 to 200 KB of this.
  it("reads a hostile page in one pass", () => {
    const start = performance.now();
    for (const piece of ["<!--", "<script ", "<script>", "<style ", "<style>", "<style/>", "<title ", "<title>", "<title><</title>", "<a", "<a>", '<a b="<">', '<meta a="', "<meta a='", "<h1 ", "<", " ", "<!-- --", '<script type="application/ld+json">']) {
      const page = piece.repeat(Math.ceil(400_000 / piece.length));
      stripScripts(page);
      stripScripts(`${page}/>`);
      jsonLdBlocks(page);
      metaMap(page);
      findTags(page, "h1");
      isHtmlPage(page);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("isHtmlPage", () => {
  it("knows a web page, also behind an XML declaration, a comment or a byte order mark", () => {
    for (const start of ["<!doctype html>", "\n <!DOCTYPE HTML PUBLIC \"x\">", "<html lang=en>", "<head>", "<body class=a>"]) {
      for (const before of ["", "\ufeff", "\n".repeat(3000), `<?xml version="1.0"?>\n`, "<!-- Acme -->\n"]) expect(isHtmlPage(before + start), before + start).toBe(true);
    }
  });

  it("does not take a robots.txt or a sitemap for one", () => {
    for (const file of [
      "",
      "User-agent: *\nDisallow: /\n",
      "# our <html> pages\nUser-agent: *\n",
      `<?xml version="1.0"?>\n<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://acme.example/html</loc><xhtml:link rel="alternate" /></url></urlset>`,
      `<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="/main.xsl"?><sitemapindex></sitemapindex>`,
    ]) {
      expect(isHtmlPage(file), file).toBe(false);
    }
  });
});
