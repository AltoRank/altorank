// ---------------------------------------------------------------------------
// A link to the page of everything a shop sells does not call it one product's
// ---------------------------------------------------------------------------
//
// A shop's first article linked "X catalogue with personalised advice" twice,
// and both links opened the page that lists everything the shop sells: no X
// on it, and no advice. The writer is told what that page is and to link it by
// its own name (lib/ai/prompts.ts); this holds the draft to it, the way the
// unknown-link check holds it to pages that exist (lib/seo/link-resolver.ts).
//
// The link changes, never the sentence. It stays on the one word that is true
// of the page - "our X [range]", "the [catalogue] of X with personalised
// advice" - and the others stay as text, because the sentence may turn on
// them: "with a nut allergy, start with our nut-free range" must not end up
// sending that reader to "our range". No link is ever taken away: one that is
// only the subject's name holds no such word, and is left for the reviewer to
// check, because a shop does not say on every product what it is.
//
// It acts only on what is known: a page of the shop that was opened for this
// draft, that lists products, and that the shop itself shows is not the
// subject's (`pageIsFor`), under words that call it a page of that subject.
// Any other link is left as written: "buy X in our shop" is true of a shop,
// and what an unread page holds is not known.

import { decodeEntities } from "@/lib/audit/html-utils";
import { classifyHref, extractLinks, normaliseSiteUrl, WHOLE_LINK } from "@/lib/seo/links";
import { FUNCTION_WORDS, LISTING_EXTRAS, LISTING_NOUNS, LISTING_OF, LISTING_THEN_SUBJECT, NAME_BREAKS } from "@/lib/i18n/shop-words";
import { fold, identityWords, missingWords, namingWords, productTerms, sameStem, shopPageKind } from "@/lib/content/own-page-names";
import { spokenNames } from "@/lib/content/business-claims";
import type { ListedTopic, ReadPage } from "@/lib/content/shop-listing";

/** A link that calls the page of everything a page of the subject. */
export interface MiscalledLink {
  url: string;
  /** What the link said. */
  said: string;
  /** The word that is still a link, the others being text now; null when the link was left as it is. */
  kept: string | null;
}

export interface GeneralLinkOptions {
  domain: string | null | undefined;
  /** The business's name, which promises nothing on any page of its shop. */
  business?: string | null;
  /** What the article is about: its search, and what the plan says the reader is offered. */
  topic: ListedTopic;
  /** The shop's pages of everything, opened and known not to be the topic's (`loadSiteFacts`). */
  pages: readonly ReadPage[];
  /** The link pool: words the owner set for a page are the owner's to choose. */
  ownerAnchors?: ReadonlyArray<{ url: string; anchors?: string[] | null }>;
}

const plain = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** A word of a link, folded, and where it is in the link's HTML. */
interface Word {
  word: string;
  start: number;
  end: number;
}

/** A tag, a `>` between quotes in it included. */
const TAG = /<(?:"[^"]*"|'[^']*'|[^'">])*>/g;

/** The words of a piece of HTML: a tag or an entity is not one. */
const wordsOf = (html: string): Word[] =>
  [...html.matchAll(new RegExp(`${TAG.source}|&#?\\w+;|[\\p{L}\\p{N}]+`, "gu"))]
    .filter((m) => !/^[<&]/.test(m[0]))
    .map((m) => ({ word: fold(m[0]), start: m.index, end: m.index + m[0].length }));

/** A link's words without the business's own name. Empty for a link that is all name, or part of it. */
function besidesName(words: Word[], names: readonly string[][]): Word[] {
  const said = (list: readonly string[]) => ` ${list.join(" ")} `;
  if (names.some((name) => said(name).includes(said(words.map((w) => w.word))))) return [];
  for (const name of names) {
    const at = words.findIndex((_, i) => name.every((n, k) => words[i + k]?.word === n));
    if (at >= 0) return words.filter((_, i) => i < at || i >= at + name.length);
  }
  return words;
}

/** The word that calls a link's page a listing of the plan's subject, or null when none does. */
function listingWord(inner: string, words: readonly Word[], planned: (word: string) => boolean): Word | null {
  const is = (i: number, set: ReadonlySet<string>) => i in words && set.has(words[i].word);
  /** From one word to another with nothing between them but spaces and hyphens, tags aside. */
  const together = (from: number, to: number) => /^[\s\p{L}\p{N}\u2010-\u2015'’-]+$/u.test(inner.slice(words[from].end, words[to].start).replace(TAG, " ").replace(/&nbsp;/g, " "));
  for (const [i, w] of words.entries()) {
    if (!LISTING_NOUNS.has(w.word)) continue;
    // The subject right before it: "our X range", "our X online shop".
    let before = i - 1;
    while (is(before, LISTING_EXTRAS)) before--;
    if (before in words && planned(words[before].word) && together(before, i)) return w;
    // The subject after it: "catalogue of X with Y", "complete range of X",
    // and in Dutch "assortiment X".
    let next = i + 1;
    while (is(next, LISTING_EXTRAS)) next++;
    if (!is(next, LISTING_OF) && !is(next, NAME_BREAKS) && !is(next + 1, LISTING_OF) && !LISTING_THEN_SUBJECT.has(w.word)) continue;
    if (words.slice(next).some((x) => planned(x.word))) return w;
  }
  return null;
}

/** Every link to a shop's page of everything, held to what that page is. */
export function describeGeneralLinks(html: string, opts: GeneralLinkOptions): { html: string; miscalled: MiscalledLink[] } {
  const miscalled: MiscalledLink[] = [];
  const same = (a: string, b: string) => normaliseSiteUrl(a, opts.domain) === normaliseSiteUrl(b, opts.domain);
  const plan = productTerms(`${opts.topic.query} ${opts.topic.offering ?? ""}`);
  const names = spokenNames(opts.business ?? "").map((n) => wordsOf(n).map((w) => w.word)).filter((n) => n.length);
  const out = html.replace(WHOLE_LINK, (whole, attrs: string, inner: string) => {
    const [ref] = extractLinks(whole, opts.domain);
    const anchor = decodeEntities(inner.replace(TAG, " ")).replace(/\s+/g, " ").trim();
    if (!ref || !anchor || classifyHref(ref.href, opts.domain) !== "internal" || /<(?:img|picture|svg)\b/i.test(inner)) return whole;
    // A category named in the address's query is a page of its own.
    const page = shopPageKind(ref.href) === "catalogue" && opts.pages.find((p) => same(p.url, ref.href));
    if (!page) return whole;
    if (opts.ownerAnchors?.some((t) => same(t.url, ref.href) && t.anchors?.some((a) => plain(a) === plain(anchor)))) return whole;

    const words = besidesName(wordsOf(inner), names);
    const promised = missingWords(plan, identityWords(page));
    const planned = (w: string) => !FUNCTION_WORDS.has(w) && promised.some((p) => sameStem(p, w));
    const at = listingWord(inner, words, planned);
    if (!at) {
      // "Our X" is the subject's name too.
      const named = namingWords(words.map((w) => w.word).join(" ")).filter((w) => !LISTING_EXTRAS.has(w));
      if (named.length && named.every(planned)) miscalled.push({ url: page.url, said: anchor, kept: null });
      return whole;
    }
    const kept = inner.slice(at.start, at.end);
    miscalled.push({ url: page.url, said: anchor, kept });
    return `${inner.slice(0, at.start)}<a${attrs}>${kept}</a>${inner.slice(at.end)}`;
  });
  return { html: out, miscalled };
}

/** What the reviewer is told, or null when there is no such link. */
export function generalLinkNote(miscalled: readonly MiscalledLink[]): string | null {
  if (!miscalled.length) return null;
  const said = miscalled.slice(0, 4).map((l) => `"${l.said}" ${l.kept ? `is now a link on "${l.kept}" only` : "was left as it is"}`);
  const pages = [...new Set(miscalled.map((l) => l.url))].join(", ");
  return (
    `${miscalled.length === 1 ? "A link" : `${miscalled.length} links`} to the page of everything the shop sells (${pages}) called it a page of one thing: ` +
    `${said.join("; ")}${miscalled.length > 4 ? "; …" : ""}. The words are unchanged: check that they are true of the shop.`
  );
}
