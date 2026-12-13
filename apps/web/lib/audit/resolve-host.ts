// ---------------------------------------------------------------------------
// The addresses a hostname resolves to
// ---------------------------------------------------------------------------
//
// Its own module so the unit tier can stand in for DNS in one place
// (lib/__tests__/support/unit-setup.ts): every crawler asks through here
// before it fetches (lib/audit/lenient-fetch.ts `assertPublicAddress`).

import { promises as dns } from "node:dns";

const RESOLVE_TIMEOUT_MS = 3_000;
/** A crawl asks for one host dozens of times in a minute; the resolver is asked once. */
const KEEP_MS = 60_000;
const MAX_KEPT = 500;
const kept = new Map<string, { at: number; answer: Promise<string[]> }>();

/**
 * Every address `host` resolves to, or an empty list when it resolves to
 * nothing or the resolver did not answer in time. Never throws: a name that
 * cannot be resolved is the fetch's error to report, not this one's.
 */
export function resolveHost(host: string, now = Date.now()): Promise<string[]> {
  const key = host.trim().toLowerCase().replace(/\.$/, "");
  const hit = kept.get(key);
  if (hit && now - hit.at < KEEP_MS) return hit.answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = Promise.race([
    dns.lookup(key, { all: true }).then((records) => records.map((r) => r.address)),
    new Promise<string[]>((resolve) => {
      timer = setTimeout(() => resolve([]), RESOLVE_TIMEOUT_MS);
    }),
  ])
    .catch(() => [] as string[])
    .finally(() => clearTimeout(timer));
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string);
  kept.set(key, { at: now, answer });
  return answer;
}
