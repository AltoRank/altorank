import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A good homepage on a server that errors on robots.txt, sitemap.xml and
// llms.txt: nobody can say whether those are there. Everyone who lists or
// counts the checks used to call them failures, and handed out instructions
// for files the site may already have.

vi.mock("@/lib/agent/http", () => ({ withAgent: (handler: unknown) => handler }));

import { GET } from "@/app/api/agent/v1/readiness/route";
import { buildGrowthPlan } from "@/lib/growth-plan/build";
import { renderGrowthPlanEmail } from "@/lib/growth-plan/email";
import { sortFindings } from "../readiness-findings";
import { buildReadinessReport } from "../readiness-report";

const HOME = `<!doctype html><html><head><title>Acme</title><meta name="description" content="Pumps">
<script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script></head><body><main><h1>Acme</h1><p>Pumps and valves.</p></main></body></html>`;
const UNREAD = ["robots_reachable", "ai_crawlers_allowed", "sitemap", "machine_readable", "content_signals"];

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) =>
    new URL(url).pathname === "/" ? new Response(HOME, { headers: { "content-type": "text/html" } }) : new Response("try later", { status: 503 }),
  );
});
afterAll(() => void vi.unstubAllGlobals());

describe("checks the site did not let us decide", () => {
  it("are neither failed nor passed", async () => {
    const { result } = await buildReadinessReport("acme.example");
    const { failed, unread, passed } = sortFindings(result.findings);
    expect(unread.map((f) => f.check)).toEqual(UNREAD);
    expect(failed).toEqual([]);
    expect(passed).toHaveLength(4);
    expect(result.score).toBeNull();
  });

  it("get no instruction and no llms.txt in the report", async () => {
    expect((await buildReadinessReport("acme.example")).artifacts).toEqual([]);
  });

  it("are told to an agent as unknown", async () => {
    const answer = await GET(new NextRequest("https://app.altorank.test/api/agent/v1/readiness?domain=acme.example"), {} as never);
    const { agent_guidance } = answer as unknown as { agent_guidance: string };
    expect(agent_guidance).toBe(
      "No score (not enough could be read), no failing check. 5 check(s) could not be read, " +
        "because the site refused, returned an error or did not answer in time. Report those as unknown, not as failures.",
    );
  });

  it("are named as such in the growth plan and its email", async () => {
    const plan = await buildGrowthPlan("acme.example", { ranked: async () => [], competitors: async () => [], readiness: buildReadinessReport });
    expect(plan.readiness.failing).toEqual([]);
    expect(plan.readiness.unread?.map((f) => f.check)).toEqual(UNREAD);
    expect(plan.layers.find((l) => l.id === "readiness")?.detail).toBe("No score (not enough could be read)");
    const email = renderGrowthPlanEmail(plan, "https://app.altorank.test/signup");
    expect(email).toContain("Could not be read, so not counted: robots reachable, ai crawlers allowed, sitemap, machine readable, content signals.");
    expect(email).toContain("No score: we could not read enough of the site.");
    expect(email).not.toMatch(/null|\/100/);
    expect(email).not.toContain("Every check passes");
    expect(email).not.toContain("Failing:");
  });
});
