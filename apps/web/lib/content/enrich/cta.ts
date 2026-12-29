// ---------------------------------------------------------------------------
// Step 6: closing call to action
// ---------------------------------------------------------------------------
//
// One heading, one sentence, one link to the site the article is written for.
// It says only what is known to be true: who publishes the piece and where to
// find them. No offer, no price, no "book a free demo" - none of that is
// known here, and inventing it is exactly the fabricated-fact failure this
// product exists to prevent.
//
// Every word of it is a label from the locale contract, so in a language the
// contract does not describe it has no sentence at all: an English "Learn
// more about… / This article is published by…" closed the Turkish draft of
// 2026-09-22. Leaving the whole section out was the first answer to that, and
// it left a shop's first article, in another such language, without the shop's
// name anywhere in it. A name and a link need no translation, so there the
// section is those: the business's name as the heading, and links whose text
// is each page's own name.
//
// Where it points is what the site facts verified (lib/content/site-facts.ts):
// the business's own page for the article's topic, and its conversion page -
// a page that answered, or a phone number or email the owner saved. A
// physiotherapy clinic's first article (2026-09-27) closed on its homepage
// while its profile held the clinic's phone number and the crawl had read its
// pages for both services the article compared. The homepage is the link
// only when nothing better was verified.

import { foldCase, resolveLocale } from "@/lib/i18n/locale";
import { classifyHref, normaliseDomain, normaliseSiteUrl } from "@/lib/seo/links";
import { conversionLinkText } from "@/lib/content/topic-pages";
import { escapeHtml, escapeAttr, slugify, splitSections, uniqueId } from "./html";

export interface CtaOptions {
  /** `workspace_output_settings.call_to_action`; defaults on. */
  enabled?: boolean;
  /** The workspace domain. Without one there is nowhere to point. */
  domain?: string | null;
  /** `business_profile.name` when onboarding captured it. */
  businessName?: string | null;
  language?: string | null;
  /** The verified conversion URL: a page that answered, or a `tel:` / `mailto:` the owner saved. */
  conversion?: string | null;
  /** What that page calls itself. Its link's text in a language with no labels; the address without one. */
  conversionName?: string | null;
  /** The business's own page for this article's topic, fetched by the crawl. */
  service?: { name: string; url: string } | null;
}

export function hasCallToAction(html: string): boolean {
  return /<section\b[^>]*class=["'][^"']*\bcta\b/i.test(html);
}

/**
 * The closing section's heading, or null when there will be no section: the
 * one rule `addCallToAction` writes by and the outline predicts by
 * (lib/content/outline.ts), so the two cannot disagree. In a language with
 * no labels it is the business's name alone.
 */
export function closingHeading(opts: Pick<CtaOptions, "enabled" | "domain" | "businessName" | "language">): string | null {
  if (opts.enabled === false) return null;
  const host = normaliseDomain(opts.domain);
  if (!host) return null;
  const name = opts.businessName?.replace(/\s+/g, " ").trim() || host;
  const locale = resolveLocale(opts.language);
  return locale.supported ? locale.labels.learnMore(name) : name;
}

/**
 * Whether an article ends in this closing already, as one that is refreshed
 * does: the editor keeps the heading and the links, not the section they were
 * in. "Learn more about X" heads nothing else, wherever its link goes. X alone
 * may head a section of the article's own: it is the closing with a link to
 * the site, or a way to write or call.
 */
function endsInClosing(html: string, opts: CtaOptions, heading: string, host: string): boolean {
  const last = splitSections(html).sections.at(-1);
  if (!last || foldCase(last.headingText) !== foldCase(heading)) return false;
  if (resolveLocale(opts.language).supported) return true;
  return [...last.body.matchAll(/\shref\s*=\s*"([^"]*)"/gi)].some(([, href]) => /^(?:tel|mailto):/i.test(href) || classifyHref(href, host) === "internal");
}

export function addCallToAction(html: string, opts: CtaOptions = {}): { html: string; added: boolean } {
  const heading = closingHeading(opts);
  const host = normaliseDomain(opts.domain);
  if (!heading || !host || hasCallToAction(html) || endsInClosing(html, opts, heading, host)) return { html, added: false };

  const locale = resolveLocale(opts.language);
  const link = (href: string, text: string) => `<a href="${escapeAttr(href)}">${escapeHtml(text)}</a>`;
  const conversion = opts.conversion?.trim() || null;
  const home = `https://${host}`;

  let body: string;
  if (locale.supported) {
    const labels = locale.labels;
    const name = opts.businessName?.trim() || host;
    // Each label is a sentence with a hole for the link, because where the
    // link goes is grammar: "Visit example.com." but "example.com adresini
    // ziyaret edin." The text around the hole is escaped; the link is built here.
    const sentence = (label: string, href: string, text: string) => {
      const [before, after = ""] = label.split("{link}");
      return `${escapeHtml(before)}${link(href, text)}${escapeHtml(after)}`;
    };
    body = [
      escapeHtml(labels.publishedBy(name)),
      opts.service ? sentence(labels.citeLead, opts.service.url, opts.service.name) : null,
      conversion ? sentence(labels.contact, conversion, conversionLinkText(conversion)) : sentence(labels.visit, home, host),
    ].filter(Boolean).join(" ");
  } else {
    // Names and links only, each page once: the topic's own page, where a
    // ready reader goes, and the site.
    const links = [
      opts.service ? { href: opts.service.url, text: opts.service.name } : null,
      conversion ? { href: conversion, text: opts.conversionName?.trim() || conversionLinkText(conversion) } : null,
      { href: home, text: host },
    ].filter((l): l is { href: string; text: string } => l !== null);
    const seen = new Set<string>();
    body = links
      .filter((l) => {
        const page = normaliseSiteUrl(l.href, host);
        return seen.has(page) ? false : Boolean(seen.add(page));
      })
      .map((l) => link(l.href, l.text))
      .join(" · ");
  }

  // A heading in a script with no Latin letters has the same id as any other.
  const taken = new Set([...html.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2]));
  const section =
    `<section class="cta">` +
    `<h2 id="${uniqueId(slugify(heading), taken)}">${escapeHtml(heading)}</h2>` +
    `<p>${body}</p>` +
    `</section>`;

  return { html: `${html.replace(/\s+$/, "")}\n${section}\n`, added: true };
}
