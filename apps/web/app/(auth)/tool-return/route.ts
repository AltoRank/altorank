import { NextResponse } from "next/server";
import { getTool } from "@/lib/public-tools/registry";

// The auth flow accepts only local next paths. Never forward an arbitrary URL,
// inputs, or any of the auth query string to the marketing site.
export function GET(request: Request) {
  const slug = new URL(request.url).searchParams.get("tool") ?? "";
  const path = slug === "growth-plan" ? "/growth-plan/" : getTool(slug) ? "/tools/" + slug + "/" : "/tools/";
  const origin = process.env.NODE_ENV === "development" ? "http://localhost:4321" : "https://altorank.co";
  return NextResponse.redirect(new URL(path, origin));
}
