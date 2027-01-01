import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** However many ask, one process puts one question to the database in this time. */
const KEEP_MS = 10_000;
/** Longest wait for its answer. */
const PATIENCE_MS = 5_000;

let last: { at: number; answers: Promise<boolean> } | null = null;

/**
 * GET /api/health: 200 while the app answers and can read its database, 503
 * when it cannot. The alarm of the hosted app asks this (cloudflare/worker.mjs).
 *
 * Not for deciding whether to start the app again, which does not mend a
 * database. The checks that decide that ask for /signin.
 */
export async function GET() {
  // Not the time of day, which can be set back.
  const now = performance.now();
  if (!last || now - last.at >= KEEP_MS) last = { at: now, answers: databaseAnswers() };
  const ok = await last.answers;
  return NextResponse.json(ok ? { ok } : { ok, error: "The app cannot read its database." }, {
    status: ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

async function databaseAnswers(): Promise<boolean> {
  const { data, error } = await createServiceClient()
    .from("accounts")
    .select("id")
    .limit(1)
    // By itself the client tries four times, which takes longer than PATIENCE_MS.
    .retry(false)
    .abortSignal(AbortSignal.timeout(PATIENCE_MS));
  // The client reports no error for some answers without content.
  const ok = !error && data !== null;
  if (!ok) console.error(`health: cannot read the database: ${error?.message || "an empty answer"}`);
  return ok;
}
