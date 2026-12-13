// ---------------------------------------------------------------------------
// Labels people read, codes the database stores
// ---------------------------------------------------------------------------
//
// The wizard shows "Italian" and "Italy". `workspaces.language` is a locale
// code and `workspaces.location_code` is a DataForSEO location id, and both
// are read by every research call. Writing the label into the code column was
// the bug the first wizard shipped with; this is the one place the mapping
// lives so it cannot happen again.

import { LOCALES } from "@/lib/seo/locales";

export const GLOBAL_MARKET = "Global (English)";

/** Language options for a select: the label people see, the code we store. */
export const LANGUAGE_OPTIONS: { code: string; label: string }[] = Object.entries(LOCALES)
  .map(([code, e]) => ({ code, label: e.label }))
  .sort((a, b) => a.label.localeCompare(b.label));

/**
 * Markets: "Global" first, then each country we have a search location for.
 * The hint copy is the honest version of what "Global" means: US English
 * search data as the broadest international signal.
 */
export const MARKET_OPTIONS: { label: string; locationCode: number; hint?: string }[] = [
  { label: GLOBAL_MARKET, locationCode: 2840, hint: "Uses US English search data as the broadest international signal." },
  ...Array.from(
    new Map(Object.values(LOCALES).map((e) => [e.country, { label: e.country, locationCode: e.locationCode }])).values(),
  ).sort((a, b) => a.label.localeCompare(b.label)),
];

export interface ResolvedLocale {
  /** Key of `LOCALES`, e.g. "it", "en-gb". */
  language: string;
  /** DataForSEO location id, e.g. 2380 for Italy. */
  locationCode: number;
}

const norm = (s: string) => s.trim().toLowerCase();

/** The LOCALES entry a language label names, or null when it names none. */
function languageEntry(languageLabel: string): [string, (typeof LOCALES)[string]] | null {
  const lang = norm(languageLabel);
  if (!lang) return null;
  const entries = Object.entries(LOCALES);
  return (
    entries.find(([, e]) => norm(e.label) === lang) ??
    entries.find(([code, e]) => code === lang || norm(e.languageCode) === lang) ??
    entries.find(([, e]) => norm(e.label).startsWith(lang) && lang.length >= 3) ??
    entries.find(([, e]) => norm(e.label).split(" ")[0] === lang.split(" ")[0]) ??
    null
  );
}

/** The LOCALES entry for a country by name, or null. */
function countryEntry(marketLabel: string) {
  const market = norm(marketLabel);
  return Object.values(LOCALES).find((e) => norm(e.country) === market) ?? null;
}

const isGlobal = (marketLabel: string) => !norm(marketLabel) || norm(marketLabel).startsWith("global");

/**
 * Turn the wizard's two labels into what the workspace row needs.
 *
 * Tolerant on purpose: the model that proposes the profile writes "English",
 * "english", "en" or "English (UK)", and a person may type any of them. When
 * the market is a country we know, the country decides the location and the
 * language stays as chosen; when the market is Global or unknown, the
 * language's own default location is used.
 */
export function resolveLocale(languageLabel: string, marketLabel: string): ResolvedLocale {
  const [code, entry] = languageEntry(languageLabel) ?? ["en", LOCALES.en];

  if (isGlobal(marketLabel)) {
    // Global means English/US data unless the language itself points elsewhere.
    return { language: code, locationCode: code === "en" ? 2840 : entry.locationCode };
  }
  return { language: code, locationCode: countryEntry(marketLabel)?.locationCode ?? entry.locationCode };
}

/**
 * What research and the writer will actually use for a profile's two labels,
 * in words, and whether that is what the profile says.
 *
 * The model that reads a site may name any language and any country, and the
 * screens printed its words: "Croatian · Croatia" over research run on the
 * United States' results and an article written in English (2026-12-11). The
 * line is now built from what would be saved, and a stand-in is said out
 * loud, before anything is spent on it.
 */
export interface ResearchMarket {
  /** The language the articles are written in. */
  language: string;
  /** The country whose searches are read. */
  country: string;
  /** False when the language or the country the profile names is one we have nothing for. */
  exact: boolean;
  /** The stand-in, said plainly; null when there is none. */
  note: string | null;
}

export function researchMarket(languageLabel: string, marketLabel: string): ResearchMarket {
  const asked = { language: languageLabel.trim(), country: marketLabel.trim() };
  const languageKnown = !asked.language || languageEntry(asked.language) !== null;
  const named = isGlobal(asked.country) ? null : countryEntry(asked.country);
  const countryKnown = isGlobal(asked.country) || named !== null;
  const saved = resolveLocale(asked.language, asked.country);
  const shown = localeLabels(saved.language, saved.locationCode);
  // A country we have, by its own name: "United States" for an English site,
  // not the "Global (English)" its location code also stands for.
  const country = named ? named.country : shown.country;
  const data = country === GLOBAL_MARKET ? "United States search data" : `search data for ${theCountry(country)}`;
  const notes = [
    languageKnown ? null : `${asked.language} is not a language we write in yet, so your articles would be in ${shown.language}.`,
    countryKnown ? null : `We have no search data for ${asked.country} yet, so research would use ${data}.`,
  ].filter((n): n is string => n !== null);
  return { language: shown.language, country, exact: notes.length === 0, note: notes.length ? `${notes.join(" ")} Pick the closest language and market before we start.` : null };
}

const WITH_ARTICLE = new Set(["United States", "United Kingdom", "Netherlands", "Philippines", "United Arab Emirates", "Czech Republic"]);
const theCountry = (country: string) => (WITH_ARTICLE.has(country) ? `the ${country}` : country);

/**
 * The country a search count was measured in, as it reads after "in": "Spain",
 * "the United States". A count with no country on it was read as the site's
 * own: "About 30 searches a month" for a Croatian winery was the United
 * States' figure. Null for a location we have no name for.
 */
export function marketName(locationCode: number | null | undefined): string | null {
  const country = Object.values(LOCALES).find((e) => e.locationCode === (locationCode ?? 2840))?.country;
  return country ? theCountry(country) : null;
}

/** The reverse, for a wizard that reopens on a saved workspace. */
export function localeLabels(language: string | null | undefined, locationCode: number | null | undefined): { language: string; country: string } {
  const entry = LOCALES[language ?? "en"] ?? LOCALES.en;
  const country = Object.values(LOCALES).find((e) => e.locationCode === locationCode)?.country;
  return {
    language: entry.label,
    country: !locationCode || (locationCode === 2840 && entry.languageCode === "en") ? GLOBAL_MARKET : country ?? GLOBAL_MARKET,
  };
}
