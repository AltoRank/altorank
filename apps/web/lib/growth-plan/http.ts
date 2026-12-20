// Shared by the two growth-plan routes: the marketing site is static Astro on
// another origin, so these are the only routes in the app that answer
// cross-origin browser requests. Everything else is same-origin or a cron.

import { NextResponse } from "next/server";

const ALLOWED_ORIGINS = new Set([
  "https://altorank.co",
  "https://www.altorank.co",
  // Astro dev server and a local preview of the built site.
  "http://localhost:4321",
  "http://127.0.0.1:4321",
  "http://localhost:4323",
  "http://127.0.0.1:4323",
]);

export function allowedToolOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin) && (origin.startsWith("https:") || process.env.NODE_ENV !== "production");
}

// A cross-origin page can read only the CORS-safelisted response headers
// (Content-Type and a few others) unless the response names the rest here.
// Without this, the altorank.co widgets read Retry-After as null and tell a
// rate-limited visitor "a few minutes" when the window can run for an hour.
export const EXPOSED_HEADERS = ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"] as const;

export function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && allowedToolOrigin(origin) ? origin : "https://altorank.co";
  return {
    "Access-Control-Allow-Origin": allow,
    ...(origin && allowedToolOrigin(origin) ? { "Access-Control-Allow-Credentials": "true" } : {}),
    "Cache-Control": "private, no-store",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": EXPOSED_HEADERS.join(", "),
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function json(body: unknown, status: number, origin: string | null, extra: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...corsHeaders(origin), ...extra } });
}

export function preflight(origin: string | null) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(origin) });
}

export { clientIp } from "@/lib/tools/client-ip";
