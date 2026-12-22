import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { loadToolOpening, loadToolResult } from "@/lib/onboarding/tool-result";
import type { ToolResultAnswer } from "@/lib/onboarding/tool-opening";
import { checkToolRateLimit } from "@/lib/tools/rate-limit";

// ---------------------------------------------------------------------------
// GET /api/onboard/tool-result?workspaceId= — the check this signup came for
// ---------------------------------------------------------------------------
//
// A route and not a server action: the browser runs actions one at a time,
// and the site read ahead of it holds that queue for up to a minute. Which
// check it is comes from the signup's own event, never from the browser. The
// two checks that fetch the site are limited per site, so a signed-in tab
// cannot be used to send requests at it.

export const maxDuration = 20;

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspaceId = request.nextUrl.searchParams.get("workspaceId");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  const { data: site } = await supabase.from("workspaces").select("id, account_id, domain").eq("id", workspaceId).maybeSingle();
  if (!site) return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  const { data: member } = await supabase
    .from("account_members")
    .select("id")
    .eq("account_id", site.account_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!member) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const answer = (body: ToolResultAnswer) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  const opening = await loadToolOpening(createServiceClient(), site.account_id as string);
  if (!opening || !site.domain) return answer({ state: "none" });
  const fetches = opening.check === "metadata" || opening.check === "crawlers";
  if (fetches && !checkToolRateLimit("setup-tool-result", site.id as string, 10, 10 * 60 * 1000)) return answer({ state: "none" });
  return answer(await loadToolResult(supabase, { id: site.id as string, domain: site.domain as string }, opening.check));
}
