// ---------------------------------------------------------------------------
// The WordPress address a person types, as the address the API lives under
// ---------------------------------------------------------------------------
//
// No imports: the connect dialog (a client component) uses this for the link
// into the person's own admin, and the server uses it on what is saved.

/**
 * "example.com", "https://example.com/wp-admin/index.php" and
 * "https://example.com/" all mean https://example.com. A subdirectory is kept
 * ("example.com/blog"), because WordPress may be installed in one. Text that is
 * not an address comes back as typed, for the caller's own validation.
 */
export function normalizeSiteUrl(input: string): string {
  const typed = input.trim();
  if (!typed) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return typed;
  }
  const path = url.pathname.replace(/\/(?:wp-admin|wp-json|wp-login\.php|index\.php)(?:\/.*)?$/i, "").replace(/\/+$/, "");
  return `${url.protocol}//${url.username ? `${url.username}@` : ""}${url.host}${path}`;
}

/** The profile page where WordPress makes application passwords, on the person's own site. */
export function applicationPasswordUrl(siteUrl: string): string | null {
  const base = normalizeSiteUrl(siteUrl);
  if (!/^https?:\/\/[^/]+\.[^/]+/i.test(base)) return null;
  return `${base}/wp-admin/profile.php#application-passwords-section`;
}
