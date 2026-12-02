// ---------------------------------------------------------------------------
// Where the suite is allowed to point
// ---------------------------------------------------------------------------
//
// Loaded by playwright.config.ts before anything else, so the guard runs before
// a server is started or a row is written. The suite creates and deletes users
// with the service role; the only database it may ever do that to is the local
// one from `supabase start`.
//
// The loader and the loopback check are the same ones the vitest `db` project
// uses (lib/__tests__/support/local-db.ts), so the two suites cannot disagree
// about what counts as local.

import { assertLocalEnv, assertLoopback, loadLocalEnv } from "../../lib/__tests__/support/local-db";
import { E2E_PORT } from "./server-env";

// The Supabase URL and keys from the files `next dev` reads, in its order
// (.env.development.local first), so the tests and the server agree on which
// Supabase they are talking to. Nothing else is taken from those files; the
// dev server reads the rest itself.
loadLocalEnv();
// Every database URL the server could pick up, not only the Supabase one.
assertLocalEnv(process.env);

function local(label: string, url: string | undefined): string {
  if (!url) {
    throw new Error(`${label} is not set. The e2e suite needs the local Supabase from \`supabase start\` (see e2e/README.md).`);
  }
  return assertLoopback(label, url);
}

export const BASE_URL = local("E2E_BASE_URL", process.env.E2E_BASE_URL ?? `http://localhost:${E2E_PORT}`);
export const SUPABASE_URL = local("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL);

const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set; `supabase status -o env` prints the local one.");
export const SERVICE_ROLE_KEY: string = serviceKey;
