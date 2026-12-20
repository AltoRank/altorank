import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { toolAccess } from "../viewer";
import { POST as plan } from "@/app/api/growth-plan/route";
import { POST as mail } from "@/app/api/growth-plan/lead/route";
import { GET as back } from "@/app/(auth)/tool-return/route";
import { corsHeaders } from "@/lib/growth-plan/http";

const f = vi.hoisted(() => ({
  auth: vi.fn(), reserve: vi.fn(), build: vi.fn(), from: vi.fn(), send: vi.fn(),
}));
vi.mock("@/lib/auth/require-auth", () => ({ requireAuth: f.auth }));
vi.mock("../spend", () => ({ reserveSpend: f.reserve }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => ({ from: f.from }) }));
vi.mock("@/lib/growth-plan/build", () => ({
  buildGrowthPlan: f.build, normalizeDomain: (name: string) => name, DOMAIN_PATTERN: /^example\.org$/,
}));
vi.mock("@/lib/growth-plan/email", () => ({ growthPlanSubject: () => "subject", renderGrowthPlanEmail: () => "html" }));
vi.mock("@/lib/email/resend", () => ({ sendToolResultEmail: f.send }));

const origin = "https://altorank.co";
const caller = { accountId:"a", user:{id:"u",email:"owner@example.org",email_confirmed_at:"2026-12-01"} };
function request(site = origin, content = "application/json") {
  return new NextRequest("https://app.altorank.co/api/growth-plan", {
    method:"POST", headers:{ origin:site, "content-type":content, "x-real-ip":"192.0.2.111" },
    body:JSON.stringify({domain:"example.org",email:"other@example.org", accountId:"another"}),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  f.auth.mockResolvedValue(caller);
  f.reserve.mockResolvedValue("allowed");
  f.from.mockImplementation(() => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data:null }) }) }),
    upsert: vi.fn(),
  }));
  f.build.mockResolvedValue({layers:[]});
});

describe("verified tool routes", () => {
  it("only enables credentialed CORS for trusted origins and denies simple cross-site posts", async () => {
    expect(corsHeaders(origin)["Access-Control-Allow-Credentials"]).toBe("true");
    expect(corsHeaders("https://other.example")["Access-Control-Allow-Credentials"]).toBeUndefined();
    expect(await toolAccess(request("https://other.example"))).toBe("forbidden");
    expect(await toolAccess(request(origin,"text/plain"))).toBe("forbidden");
    expect(f.auth).not.toHaveBeenCalled();
  });
  it("requires a verified email and account for plans, cached plans and delivery", async () => {
    f.auth.mockRejectedValue(new Error("signed out"));
    expect((await plan(request())).status).toBe(401);
    expect((await mail(request())).status).toBe(401);
    f.auth.mockResolvedValue({...caller,user:{...caller.user,email_confirmed_at:null}});
    expect((await plan(request())).status).toBe(403);
    expect(f.from).not.toHaveBeenCalled();
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.build).not.toHaveBeenCalled();
  });
  it("serves a recent plan only after authentication without spending again", async () => {
    f.from.mockReturnValue({select:()=>({eq:()=>({maybeSingle:async()=>({data:{plan:{},created_at:new Date().toISOString()}})})})});
    expect(await (await plan(request())).json()).toMatchObject({ cached:true });
    expect(f.auth).toHaveBeenCalled();
    expect(f.reserve).not.toHaveBeenCalled();
  });
  it("reserves against trusted identities and rejects exhausted plans before any provider call", async () => {
    f.reserve.mockResolvedValue("plan_cap");
    const result = await plan(request());
    expect(result.status).toBe(429);
    expect(result.headers.get("Retry-After")).toBeTruthy();
    expect(f.reserve).toHaveBeenCalledWith("growth-plan",30,expect.objectContaining({accountId:"a",userId:"u"}),"192.0.2.111");
    expect(f.build).not.toHaveBeenCalled();
  });
  it("runs a permitted plan", async () => {
    expect((await plan(request())).status).toBe(200);
    expect(f.build).toHaveBeenCalledWith("example.org");
  });
  it("sends a saved plan only to the verified address", async () => {
    f.from.mockReturnValue({insert: async()=>({}), select:()=>({eq:()=>({maybeSingle:async()=>({data:{plan:{}}})})})});
    expect((await mail(request())).status).toBe(200);
    expect(f.send).toHaveBeenCalledWith("owner@example.org","subject","html");
  });
  it("returns only to known tools and strips other parameters", () => {
    const dest = (slug:string) => back(new Request("https://app.altorank.co/tool-return?tool="+slug+"&token=x")).headers.get("location");
    expect(dest("keyword-research")).toBe(origin+"/tools/keyword-research/");
    expect(dest("growth-plan")).toBe(origin+"/growth-plan/");
    expect(dest("//other.example")).toBe(origin+"/tools/");
  });
});
