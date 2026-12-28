import { describe, expect, it } from "vitest";
import { isHtmlPage } from "@/lib/audit/html-utils";
import { findElements, findTags, jsonLdBlocks, metaMap, parseAttributes, stripComments, stripScripts } from "../html";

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
    for (const piece of ["<!--", "<script ", "<script>", '<meta a="', "<meta a='", "<h1 ", "<", " ", "<!-- --", '<script type="application/ld+json">']) {
      const page = piece.repeat(Math.ceil(400_000 / piece.length));
      stripScripts(page);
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
      for (const before of ["", "\ufeff", `<?xml version="1.0"?>\n`, "<!-- Acme -->\n"]) expect(isHtmlPage(before + start), before + start).toBe(true);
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
