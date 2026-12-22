// ---------------------------------------------------------------------------
// A mail provider's name, one slip away
// ---------------------------------------------------------------------------
//
// `owner@yahho.com` has the right shape (lib/auth/email-shape.ts) and reaches
// nobody. An owner coming back to read their article typed that on a phone
// (2026-12-22): the sign-in form made a second, empty account for it and sent
// the code to a host that takes no mail.
//
// So the host is compared with the big providers and, one slip away, the form
// asks "Did you mean …?" before anything is made. It asks and never refuses:
// a host that looks like a typo can be somebody's own, so the answer "no"
// travels with the form (KEPT_HOST_FIELD) and the address goes through as
// typed. The server asks too, for a submit made before the page's script ran.
//
// Deliberately narrow, because a wrong question costs a real visitor: only
// providers with a name long enough for one slip to mean something (not
// aol, gmx, live, me), only a name that starts with the right letter (ymail,
// email and cloud are their own hosts), and only an ending the provider uses
// or a misspelled `.com`. Client-safe.

/** Each provider's name and the endings its mail lives on. */
const PROVIDERS: Record<string, readonly string[]> = {
  gmail: ["com"],
  yahoo: [
    "com", "ca", "de", "dk", "es", "fr", "gr", "ie", "in", "it", "no", "pl", "ro", "se",
    "co.id", "co.in", "co.jp", "co.kr", "co.nz", "co.th", "co.uk", "co.za",
    "com.ar", "com.au", "com.br", "com.hk", "com.mx", "com.ph", "com.sg", "com.tr", "com.tw", "com.vn",
  ],
  hotmail: ["com", "be", "ch", "de", "dk", "es", "fr", "gr", "it", "nl", "no", "se", "co.jp", "co.th", "co.uk", "com.ar", "com.br", "com.tr"],
  outlook: ["com", "at", "be", "cl", "cz", "de", "dk", "es", "fr", "hu", "ie", "in", "it", "jp", "kr", "ph", "pt", "sa", "sg", "sk", "co.id", "co.il", "co.th", "com.ar", "com.au", "com.br", "com.gr", "com.tr", "com.vn"],
  icloud: ["com"],
  protonmail: ["com", "ch"],
};

/** `.com`, mistyped. None of these is an ending a provider above uses. */
const DOT_COM_SLIPS = new Set(["co", "cm", "om", "con", "cim", "cmo", "cok", "cpm", "ocm", "vom", "xom", "comm", "coom", "ccom", "como"]);

/** One letter wrong, missing, extra, or two neighbours swapped. */
function oneSlipApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  if (a.slice(i + 1) === b.slice(i + 1)) return true;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

/** The provider's host this one is a slip of, or null. */
function meantHost(host: string): string | null {
  const dot = host.indexOf(".");
  if (dot < 1) return null;
  const name = host.slice(0, dot);
  const ending = host.slice(dot + 1);
  for (const [provider, endings] of Object.entries(PROVIDERS)) {
    const exact = name === provider;
    if (!exact && !(name[0] === provider[0] && oneSlipApart(name, provider))) continue;
    if (endings.includes(ending)) return exact ? null : `${provider}.${ending}`;
    return DOT_COM_SLIPS.has(ending) ? `${provider}.com` : null;
  }
  return null;
}

export type EmailTypo = {
  /** The host as typed: `yahho.com`. */
  host: string;
  /** The host it looks like: `yahoo.com`. */
  meant: string;
  /** The whole address, corrected. */
  email: string;
};

/** The form field, and the query parameter, holding a host the visitor said is right. */
export const KEPT_HOST_FIELD = "kept_host";

/** A kept host from a form or an address: a plausible host, or null. */
export function readKeptHost(raw: unknown): string | null {
  const host = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return host.length <= 253 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/**
 * What to ask about an address before it is used: the provider it looks like
 * a slip of, or null when there is nothing to ask, including when the visitor
 * already said this host is right (`kept`).
 */
export function emailTypo(raw: string | null | undefined, kept?: string | null): EmailTypo | null {
  const email = (raw ?? "").trim();
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const host = email.slice(at + 1).toLowerCase();
  if (host === kept) return null;
  const meant = meantHost(host);
  return meant ? { host, meant, email: `${email.slice(0, at)}@${meant}` } : null;
}

/**
 * The server's way of asking, on the form it sends the visitor back to. Only
 * the hosts are named: this sentence travels in an address, and an email
 * address does not belong in one.
 */
export function emailTypoMessage({ host, meant }: Pick<EmailTypo, "host" | "meant">): string {
  return `Did you mean ${meant}? You typed ${host}. Enter your email again: if ${host} is right, it will go through this time.`;
}
