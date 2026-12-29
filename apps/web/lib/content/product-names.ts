// ---------------------------------------------------------------------------
// Whether two names are of the same thing on sale
// ---------------------------------------------------------------------------
//
// A shop has the products a topic is about when one of its pages is called
// that (lib/onboarding/shop-stock.ts), and the article then sends its reader
// there. "Planters" and "Plants" look alike, and so do "Candles" and "Candy",
// "vitamin D" and "vitamin C": near is a reason to look, not an answer.
//
// `sameStem` (./own-page-names.ts) is the near one. This is the exact one:
// two forms of one word, with the letter or number that is part of a name.

import { fold, isNamingWord, sameStem } from "@/lib/content/own-page-names";
import { LETTERED, LISTING_OF, LISTING_WORDS, LOST_IN_FOLDING, NAME_ASIDES, NAME_BREAKS, NAME_JOINS, NOUN_FIRST, NOUN_LAST, POSTPOSITIONS, SHORT_WORDS } from "@/lib/i18n/shop-words";

/** What two forms of one word share, and how each ends: "tea||s", "vin|o|i". */
const FORMS = new RegExp(`^(?:${[
  ".{2,}\\|\\|s", // teas, TVs
  ".{3,}\\|\\|(?:en|i|l[ae]ri?)", // Betten, yağı, çaylar
  ".{2,}[sxzh]\\|\\|es", // boxes, dishes. Not "taps" and "tapes"
  ".{4,}\\|\\|es?", // flores, Steine. Not "car" and "care"
  ".{2,}e\\|\\|n", // Kerzen
  ".{2,}u\\|\\|x", // cadeaux
  ".{2,}i\\|\\|o", // oli, olio
  "ol\\|\\|e", // Öle
  "(?:.*[^aeiou])?[aeiou]([bdfgklmnprst])\\|\\|\\1en", // pannen, messen. Not "woollen"
  ".+a\\|o\\|es", // pães
  // vini, candele, funghi, naturais, chevaux, jardins, berries, lápices, sabões
  ".{3,}\\|(?:o\\|i|a\\|[ei]|e\\|i|[aio]\\|h[ei]|l\\|(?:is|ux)|m\\|ns|y\\|ies|z\\|ces|ao\\|[ao]es)",
  // biológica, biológicos. In a shorter word it makes another one: "gorro" is a hat, "gorra" a cap.
  ".{5,}\\|[ao]s?\\|[ao]s?",
].join("|")})$`);
/** "Knives" as "knife", "loaves" as "loaf". */
const oneF = (w: string) => w.replace(/ives$/, "ife").replace(/(ea|oa|oo|ie|[lr])ves$/, "$1f");
/** In Dutch, "vazen" as "vaas" and "duiven" as "duif". */
const twoVowels = (w: string) => w.replace(/([^aeiou])([aeou])([bdfgklmnprstvz])en$/, "$1$2$2$3").replace(/([aeiou]{2})([vz])(?:en)?$/, (_, vowels: string, end: string) => vowels + (end === "v" ? "f" : "s"));

/** Whether two folded words are forms of one word. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a[0] !== b[0]) return false;
  if (oneF(a) === oneF(b) || twoVowels(a) === twoVowels(b)) return true;
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  const [shared, x, y] = [a.slice(0, same), a.slice(same), b.slice(same)];
  return FORMS.test(`${shared}|${x}|${y}`) || FORMS.test(`${shared}|${y}|${x}`);
}

/** How far apart two forms of one word are: the same, one with an ending added, one with another ending. */
const apart = (a: string, b: string) => (a === b ? 0 : a.startsWith(b) || b.startsWith(a) ? 1 : 2);

/** How far those words of `want` that are in `have` are from how they are written there. */
export const distance = (have: readonly string[], want: readonly string[]): number =>
  want.map((w) => have.filter((h) => sameWord(w, h)).map((h) => apart(w, h))).reduce((sum, forms) => sum + (forms.length ? Math.min(...forms) : 0), 0);

/** Whether every word of `want` is in `have`, in some form. False for nothing wanted. */
export const says = (have: readonly string[], want: readonly string[]): boolean =>
  want.length > 0 && want.every((w) => have.some((h) => sameWord(w, h)));

/** Whether any word of `want` is in `have`, or one that looks like it. */
export const hints = (have: readonly string[], want: readonly string[]): boolean =>
  want.some((w) => /^\p{L}{2,}$/u.test(w) && have.some((h) => sameWord(w, h) || (isNamingWord(w) && sameStem(w, h))));

/** Whether two words may be one, spelled another way: "jewelry" and "jewellery", "moisturizer" and "moisturisers". */
function isRespelled(a: string, b: string): boolean {
  const [x, y] = [a, b].map((w) => w.replace(/s$/, ""));
  const short = Math.min(x.length, y.length);
  if (short < 5 || x[0] !== y[0]) return false;
  let start = 0;
  while (start < short && x[start] === y[start]) start++;
  let end = 0;
  while (end < short - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  return start + end >= short - 1;
}

/** Whether `have` may name any word of `want` in some way: enough not to say that it does not. */
export const mayName = (have: readonly string[], want: readonly string[]): boolean =>
  hints(have, want) || want.some((w) => have.some((h) => isRespelled(w, h)));

/** A text's words: "omega3" is two of them, and "t-shirt" one. */
const parts = (s: string) =>
  fold(s.normalize("NFC").replace(LOST_IN_FOLDING, "$&s")).replace(/(^|\s)(\p{L})-(?=\p{L}{3})/gu, "$1$2").split(/[^\p{L}\p{N}]+|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u).filter(Boolean);

/** Words of one or two letters that are no part of a name. */
const SMALL: ReadonlySet<string> = new Set([...SHORT_WORDS, ...LISTING_OF, ...NAME_BREAKS, "al", "au", "ao", "am", "zu"]);

/**
 * A letter or a number that is part of a name: "vitamin D", "omega 3", "TV
 * stands". Not a year, an article, or the "d" of "huile d'olive".
 */
function isMark(all: readonly string[], i: number): boolean {
  const [before, w, next] = [all[i - 1], all[i], all[i + 1]];
  if (/^\p{L}{2}$/u.test(w)) return !SMALL.has(w);
  // After a word of the name, or another mark: "vitamin B 12".
  if (!before || !(before.length === 1 ? isMark(all, i - 1) : isNamingWord(before) && !LISTING_WORDS.has(before))) return false;
  if (/^\d+$/.test(w)) return w.length < 5 && !/^(?:19|20)\d\d$/.test(w);
  if (w.length > 1) return false;
  return /[aeiouy]/.test(w) ? !next || LETTERED.has(before) : w !== "s" && !/^[aeiouh]/.test(next ?? "");
}

/** The words of a name, without the ones a shop uses for its listings. */
export function nameWords(text: string): string[] {
  const all = parts(text);
  return [...new Set(all.filter((w, i) => (isNamingWord(w) ? !LISTING_WORDS.has(w) : isMark(all, i))))];
}

/** A phrase cut where one name ends and another begins. A word that joins two joins nothing at the end: "vitamina E". */
function cutAt(phrase: string, breaks: ReadonlySet<string>): Array<{ name: string[]; before: string | null }> {
  const out: Array<{ words: string[]; before: string | null }> = [{ words: [], before: null }];
  parts(phrase).forEach((w, i, all) => {
    if (breaks.has(w) && i < all.length - 1) out.push({ words: [], before: w });
    else out[out.length - 1].words.push(w);
  });
  return out.map(({ words, before }) => ({ name: nameWords(words.join(" ")), before }));
}

/** What a page called this has on it: "Teas and candles" is that, "teas" and "candles". "Cups for tea" is one thing, and not tea. */
export function pageNames(name: string): string[][] {
  const joined = name.split(/[,;:()/|·•&+]|\s[-–—]\s/).flatMap((part) => cutAt(part, NAME_JOINS)).map((c) => c.name).filter((n) => n.length);
  return joined.length > 1 ? [nameWords(name), ...joined] : joined;
}

/** What an offering names. */
export interface Offered {
  /** The things offered: "magnesium tablets", "teas". */
  items: string[][];
  /** What they are for, made with or come with: "sleep", "personal advice". Seldom a product, and sometimes the name of a page. */
  asides: string[][];
  /** After one of those, and so one more of them or the next thing offered: "for energy and sleep", "for dry hair, conditioner". */
  either: string[][];
}

/** "Teas and candles for the evening" offers "teas" and "candles", for the "evening". */
export function offered(offering: string | null | undefined): Offered {
  const out: Offered = { items: [], asides: [], either: [] };
  for (const part of (offering ?? "").split(/[;:()/|·•]|\s[-–—]\s/)) {
    let into = out.items;
    let named = false;
    for (const { name, before } of part.split(/[,&+]/).flatMap((phrase) => cutAt(phrase, NAME_BREAKS))) {
      // After its noun, in Turkish: "uyku için magnezyum".
      if (before && POSTPOSITIONS.has(before)) {
        if (into === out.items && named) out.asides.push(out.items.pop()!);
        into = out.items;
      } else if (before && NAME_ASIDES.has(before) && named) into = out.asides;
      else if (into === out.asides) into = out.either;
      if (!name.some(isNamingWord)) continue;
      into.push(name);
      named = true;
    }
  }
  return out;
}

/** A product as a topic asks for it. */
export interface AskedProduct {
  /** The words of its name the search itself uses. */
  words: string[];
  /** Its whole name in the offering: "essential oils", for a search that says only "oils". */
  name: string[];
}

/**
 * The word of a name that says what the thing is: "cleaner", for a "carpet
 * cleaner", which no page called "Carpets" has. Null in a language we do not
 * know to put it first or last.
 */
export function thingOf(name: readonly string[], language: string | null | undefined): string | null {
  const words = name.filter(isNamingWord);
  const code = (language ?? "").toLowerCase().split(/[-_]/)[0];
  return (NOUN_LAST.has(code) ? words.at(-1) : NOUN_FIRST.has(code) ? words[0] : null) ?? null;
}

/** The one of these things a search is about: the one it says most words of, and of two the shorter name. Null when it names none. */
export function productAsked(query: string, items: readonly string[][]): AskedProduct | null {
  const asked = parts(query);
  let best: AskedProduct | null = null;
  for (const name of items) {
    const words = name.filter((w) => asked.some((a) => sameWord(w, a)));
    if (!words.some(isNamingWord)) continue;
    if (!best || words.length > best.words.length || (words.length === best.words.length && name.length < best.name.length)) best = { words, name };
  }
  if (!best) return null;
  // "Is vitamin D safe", for "vitamins": the reader's is the narrower name.
  const more: string[] = [];
  asked.forEach((w, i) => {
    if (w.length === 2 && !/\d/.test(w)) return;
    if (isMark(asked, i) && (more.includes(asked[i - 1]) || best!.words.some((x) => sameWord(x, asked[i - 1])))) more.push(w);
  });
  return { words: [...new Set([...best.words, ...more])], name: [...new Set([...best.name, ...more])] };
}
