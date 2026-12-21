// ---------------------------------------------------------------------------
// What a signup arrived on: the device, the app it was opened in, the language
// ---------------------------------------------------------------------------
//
// Three facts the signup link cannot carry, because the visitor's browser
// states them and the marketing site does not:
//
//   device   phone, tablet or desktop, from User-Agent
//   inApp    the app whose own browser opened the page (a link tapped inside
//            Instagram, LinkedIn, X ...), from User-Agent. Those browsers lose
//            sign-in cookies and block the Stripe redirect more often than a
//            real one, so a signup that dies there is its own finding.
//   lang     the first language the browser asks for, from Accept-Language
//
// Read from the request's headers only, never from the form: a hidden input
// would let anyone type them, and a header is at least what the browser sent.
// They go on the same "account created" event as the source
// (./signup-source.ts), so they are written once and cost no migration.
//
// Nothing here identifies a person: the User-Agent string itself is not kept,
// only the class it falls in. A header that is missing or does not parse
// leaves its fact out, and nothing here can fail a signup.

export const SIGNUP_DEVICES = ["phone", "tablet", "desktop"] as const;
export type SignupDevice = (typeof SIGNUP_DEVICES)[number];

/** Checked in order: the first match names the app. */
const IN_APP: ReadonlyArray<readonly [name: string, test: RegExp]> = [
  ["instagram", /Instagram/i],
  ["facebook", /FBAN|FBAV|FB_IAB|FBIOS/i],
  ["tiktok", /TikTok|musical_ly|BytedanceWebview/i],
  ["linkedin", /LinkedInApp/i],
  ["x", /Twitter/i],
  ["telegram", /Telegram/i],
  ["snapchat", /Snapchat/i],
  ["pinterest", /Pinterest/i],
  ["reddit", /Reddit\//i],
  ["whatsapp", /WhatsApp/i],
  ["chatgpt", /ChatGPT|OpenAI/i],
];
export const IN_APP_BROWSERS = [...IN_APP.map(([name]) => name), "other"] as const;
export type InAppBrowser = (typeof IN_APP_BROWSERS)[number];

export interface SignupClient {
  device?: SignupDevice;
  inApp?: InAppBrowser;
  lang?: string;
}

/** A header longer than this is not a browser's. */
const MAX_HEADER = 1000;

/**
 * The device class and in-app browser of one User-Agent. An iPad on a
 * desktop-class Safari says it is a Mac and reads as desktop here: the header
 * gives no way to tell them apart.
 */
export function signupDevice(userAgent: string | null | undefined): Pick<SignupClient, "device" | "inApp"> {
  const ua = (userAgent ?? "").trim();
  if (!ua || ua.length > MAX_HEADER) return {};
  const tablet = /iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const phone = !tablet && /iPhone|iPod|Android.*Mobile|Windows Phone|Mobile/i.test(ua);
  const device: SignupDevice = tablet ? "tablet" : phone ? "phone" : "desktop";
  const named = IN_APP.find(([, test]) => test.test(ua))?.[0];
  // An Android WebView marks itself "; wv)". An iOS one has no Safari token.
  const webview = /; wv\)/.test(ua) || (/iPhone|iPad|iPod/.test(ua) && /AppleWebKit/.test(ua) && !/Safari\//.test(ua));
  const inApp = named ?? (webview ? "other" : undefined);
  return inApp ? { device, inApp } : { device };
}

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

/**
 * The language the browser prefers: the highest-q tag of Accept-Language, in
 * canonical case ("it-IT", "pt-BR", "en"). Ties keep the header's own order.
 */
export function browserLanguage(acceptLanguage: string | null | undefined): string | undefined {
  const header = (acceptLanguage ?? "").trim();
  if (!header || header.length > MAX_HEADER) return undefined;
  let best: { tag: string; q: number } | undefined;
  for (const part of header.split(",")) {
    const [rawTag, ...params] = part.trim().split(";");
    const tag = rawTag.trim();
    if (!LANGUAGE_TAG.test(tag) || tag.length > 20) continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.toLowerCase().startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!Number.isFinite(q) || q <= 0 || q > 1) continue;
    if (!best || q > best.q) best = { tag, q };
  }
  if (!best) return undefined;
  const [language, ...rest] = best.tag.split("-");
  return [language.toLowerCase(), ...rest.map((p) => (p.length === 2 ? p.toUpperCase() : p.length === 4 ? p[0].toUpperCase() + p.slice(1).toLowerCase() : p.toLowerCase()))].join("-");
}

/** The three facts for one request, as the signup event's context carries them. */
export function signupClientContext(headers: { get(name: string): string | null }): SignupClient {
  const lang = browserLanguage(headers.get("accept-language"));
  return { ...signupDevice(headers.get("user-agent")), ...(lang ? { lang } : {}) };
}

/** The same facts read back off a stored event: anything not on the lists is dropped. */
export function readSignupClient(context: unknown): SignupClient {
  const ctx = context && typeof context === "object" ? (context as Record<string, unknown>) : {};
  const out: SignupClient = {};
  if ((SIGNUP_DEVICES as readonly unknown[]).includes(ctx.device)) out.device = ctx.device as SignupDevice;
  if ((IN_APP_BROWSERS as readonly unknown[]).includes(ctx.inApp)) out.inApp = ctx.inApp as InAppBrowser;
  if (typeof ctx.lang === "string" && LANGUAGE_TAG.test(ctx.lang) && ctx.lang.length <= 20) out.lang = ctx.lang;
  return out;
}
