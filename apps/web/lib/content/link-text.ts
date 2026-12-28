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
// sending that reader to "our range". The subject's bare name, which holds no
// such word, stops being a link when the page shows nothing of it.
//
// It acts only on what is known: a page of the shop that was opened for this
// draft, that lists products, and that is not mostly the article's subject
// (`pageIsFor`), under words that call it a listing of that subject. Any
// other link is left as written: "buy X in our shop" is true of a shop, and
// what an unread page holds is not known.

import { decodeEntities } from "@/lib/audit/html-utils";
import { classifyHref, extractLinks, normaliseSiteUrl, WHOLE_LINK } from "@/lib/seo/links";
import { FUNCTION_WORDS, LISTING_EXTRAS, LISTING_NOUNS, LISTING_OF, NAME_BREAKS } from "@/lib/i18n/shop-words";
import { fold, identityWords, missingWords, namingWords, productTerms, sameStem, shopPageKind } from "@/lib/content/own-page-names";
import { spokenNames } from "@/lib/content/business-claims";
import { mayShow, type ListedTopic, type ReadPage } from "@/lib/content/shop-listing";

export interface ChangedLinkText {
  url: string;
  /** What the link said. */
  from: string;
  /** The word that is still a link; null when none is. The others stay as text. */
  to: string | null;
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

/** The words of a piece of HTML: a tag or an entity is not one. */
const wordsOf = (html: string): Word[] =>
  [...html.matchAll(/<[^>]*>|&#?\w+;|[\p{L}\p{N}]+/gu)]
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
  const together = (from: number, to: number) => /^[\s\p{L}\p{N}\u2010-\u2015'’-]+$/u.test(inner.slice(words[from].end, words[to].start).replace(/<[^>]*>|&nbsp;/g, " "));
  for (const [i, w] of words.entries()) {
    if (!LISTING_NOUNS.has(w.word)) continue;
    // The subject right before it: "our X range", "our X online shop".
    let before = i - 1;
    while (is(before, LISTING_EXTRAS)) before--;
    if (before in words && planned(words[before].word) && together(before, i)) return w;
    // The subject after it: "catalogue of X with Y", "complete range of X".
    let next = i + 1;
    while (is(next, LISTING_EXTRAS)) next++;
    if (!is(next, LISTING_OF) && !is(next, NAME_BREAKS) && !is(next + 1, LISTING_OF)) continue;
    if (words.slice(next).some((x) => planned(x.word))) return w;
  }
  return null;
}

/** Every link to a shop's page of everything, held to what that page is. */
export function describeGeneralLinks(html: string, opts: GeneralLinkOptions): { html: string; changed: ChangedLinkText[] } {
  const changed: ChangedLinkText[] = [];
  const same = (a: string, b: string) => normaliseSiteUrl(a, opts.domain) === normaliseSiteUrl(b, opts.domain);
  const plan = productTerms(`${opts.topic.query} ${opts.topic.offering ?? ""}`);
  const names = spokenNames(opts.business ?? "").map((n) => wordsOf(n).map((w) => w.word)).filter((n) => n.length);
  const out = html.replace(WHOLE_LINK, (whole, attrs: string, inner: string) => {
    const [ref] = extractLinks(whole, opts.domain);
    const anchor = decodeEntities(inner.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (!ref || !anchor || classifyHref(ref.href, opts.domain) !== "internal" || /<(?:img|picture|svg)\b/i.test(inner)) return whole;
    // A category named in the address's query is a page of its own.
    const page = shopPageKind(ref.href) === "catalogue" && opts.pages.find((p) => same(p.url, ref.href));
    if (!page) return whole;
    if (opts.ownerAnchors?.some((t) => same(t.url, ref.href) && t.anchors?.some((a) => plain(a) === plain(anchor)))) return whole;

    const words = besidesName(wordsOf(inner), names);
    const promised = missingWords(plan, identityWords(page));
    const planned = (w: string) => !FUNCTION_WORDS.has(w) && promised.some((p) => sameStem(p, w));
    const kept = listingWord(inner, words, planned);
    if (!kept) {
      const said = namingWords(words.map((w) => w.word).join(" "));
      if (!said.length || !said.every(planned) || mayShow(page, opts.topic)) return whole;
      changed.push({ url: page.url, from: anchor, to: null });
      return inner;
    }
    const to = inner.slice(kept.start, kept.end);
    changed.push({ url: page.url, from: anchor, to });
    return `${inner.slice(0, kept.start)}<a${attrs}>${to}</a>${inner.slice(kept.end)}`;
  });
  return { html: out, changed };
}

/** What the reviewer is told, or null when no link had to change. */
export function generalLinkNote(changed: readonly ChangedLinkText[]): string | null {
  if (!changed.length) return null;
  const said = changed.slice(0, 4).map((c) => `"${c.from}" is ${c.to ? `now a link on "${c.to}" only` : "no longer a link"}`);
  const pages = [...new Set(changed.map((c) => c.url))].join(", ");
  return (
    `${changed.length === 1 ? "A link" : `${changed.length} links`} to the page of everything the shop sells (${pages}) called it a page of one thing: ` +
    `${said.join("; ")}${changed.length > 4 ? "; …" : ""}. The words are unchanged: check that they are true of the shop.`
  );
}
