/**
 * A host with letters outside ASCII ("bücher.de", "acme。co.uk") as the name
 * DNS knows it by ("xn--bcher-kva.de", "acme.co.uk"). The browser and Node
 * read a host the same way, so the form's check and the server's agree: the
 * form used to refuse what the server would have taken (2026-12-11).
 */
function asciiHost(host: string): string {
  if (!/[^\x00-\x7f]/.test(host)) return host;
  try {
    return new URL(`https://${host}`).hostname.toLowerCase();
  } catch {
    return host;
  }
}

/** "https://www.Acme.com/path" -> "acme.com". Client-safe. */
export function normalizeDomain(raw: string): string {
  return asciiHost(
    raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/[/?#].*$/, ""),
  ).replace(/^www\./, "");
}

/**
 * A domain's shape only: whether it resolves is lib/domain/reachable.ts. The
 * last label is letters, or an internationalised ending in the form DNS
 * holds it (`xn--p1ai` is ".рф").
 */
export const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.([a-z]{2,}|xn--[a-z0-9-]*[a-z0-9])$/;
