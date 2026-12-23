import { requireAuth } from "@/lib/auth/require-auth";
import { allowedToolOrigin } from "@/lib/growth-plan/http";

export type Viewer = { userId: string; accountId: string; email?: string };
export type ToolAccess = (Viewer & {email: string}) | "auth_required" | "email_unverified" | "forbidden";

// Credentialed browser calls only. CORS alone doesn't prevent a cross-site POST.
export async function toolAccess(request: Request): Promise<ToolAccess> {
  const origin = request.headers.get("origin");
  if (!origin || (!allowedToolOrigin(origin) && origin !== new URL(request.url).origin)
    || request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return "forbidden";
  }
  try {
    const { user, accountId } = await requireAuth();
    if (user.is_anonymous || !user.email || !user.email_confirmed_at) return "email_unverified";
    return { userId: user.id, accountId, email: user.email };
  } catch {
    return "auth_required";
  }
}
