import { describe, expect, it } from "vitest";
import { crawlPage } from "@/lib/seo/site-crawl";
import { headingText } from "../html-utils";
import { extractSitePage } from "../site-extract";

// What a page's heading calls it becomes the text of a link to that page, in
// the article and in its closing section. "Collection: Products" and
// "Products 1498" are how a theme writes it, not what the page is called.

const HIDDEN = '<span class="visually-hidden">Collection: </span>';

describe("headingText", () => {
  it.each<[string, string, string]>([
    ["what only a screen reader is told", `${HIDDEN}Products`, "Products"],
    ["in any language", '<span class="visually-hidden">Coleção: </span> Produtos', "Produtos"],
    ["by each name themes have for it", '<span class="text-sm sr-only">Page: </span><i class=screen-reader-text>Shop </i><b class=\'visuallyhidden\'>All </b>Teas', "Teas"],
    ["with elements of its own", '<span class="sr-only">In <span>our</span> shop: </span>Teas', "Teas"],
    ["with a sign in its tag", '<span data-on="n > 1" class="sr-only">Shop: </span>Teas', "Teas"],
    ["beside an image kept from one", `<img aria-hidden="true" src="leaf.svg">${HIDDEN}Products`, "Products"],
    ["the number of products", 'Products<span class="count" aria-hidden="true">1498</span>', "Products"],
    ["the name again, for a wide screen", '<span class="md:hidden">Shop All</span> <span class="hidden md:block">Shop All</span>', "Shop All"],
  ])("leaves out %s", (_, inner, name) => {
    expect(headingText(inner)).toBe(name);
  });

  it.each<[string, string, string]>([
    ["is all hidden", '<span class="sr-only">Products</span>', "Products"],
    ["is marked as not hidden", 'Shop <span class="not-sr-only">all teas</span>', "Shop all teas"],
    ["is in several parts", "Chás &amp; <em>infusões</em>", "Chás & infusões"],
    ["says a word twice", "Bora Bora", "Bora Bora"],
    ["has a hidden part that never ends", 'Our <span class="sr-only">shop: <b>Products</b>', "Our shop: Products"],
    ["has a quote that never ends", '<span title="a"">Products</span>', "Products"],
    ["is empty", "<span></span>", ""],
  ])("keeps a name that %s", (_, inner, name) => {
    expect(headingText(inner)).toBe(name);
  });

  it("reads a heading once, however long it is", () => {
    const started = Date.now();
    for (const piece of ["<span class='sr-only'>", '<a "', "<a ' <b \" ", ' class="', "<i aria-hidden=true>x</i>"]) headingText(piece.repeat(60_000));
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("the heading both crawls keep", () => {
  const page = (h1: string, text: string) => `<html><head><title>Teas</title></head><body><main><h1>${h1}</h1><p>${text}</p></main></body></html>`;

  it("is the page's name, and not what only a screen reader is told", async () => {
    const html = page(`${HIDDEN}Teas`, "word ".repeat(80));
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    try {
      expect((await crawlPage("https://corner-shop.example/collections/teas", { domain: "corner-shop.example" })).h1).toBe("Teas");
    } finally {
      globalThis.fetch = original;
    }
    // The homepage-first crawl of a first look has the extract read it.
    expect(extractSitePage(html, "https://corner-shop.example/services/teas")?.name).toBe("Teas");
  });

  it("is no part of the text it stands over", () => {
    const about = extractSitePage(page('<span class="sr-only">Page: </span>About us', "We opened the shop in 1990."), "https://corner-shop.example/about");
    expect(about).toMatchObject({ role: "about", name: "About us", text: "We opened the shop in 1990." });
  });
});
