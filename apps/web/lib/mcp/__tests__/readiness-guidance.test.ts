// What an agent is told to do with a readiness report. When every file was fine
// and the title or the h1 was not, it was told to report the score and stop.
// After a refusal it was told to retry at once, which gives the same answer
// for a minute.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetHostCircuit } from "@/lib/audit/host-circuit";
import { createAltorankServer } from "../server";

const HOME = `<!doctype html><title>Acme</title><script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script><h1>Pumps</h1><h1>Valves</h1>`;
const FILES: Record<string, string> = {
  "/": HOME,
  "/robots.txt": "User-agent: *\nAllow: /\nContent-Signal: ai-train=no, search=yes\nSitemap: https://acme.example/sitemap.xml",
  "/sitemap.xml": "<urlset><url><loc>https://acme.example/</loc></url></urlset>",
  "/llms.txt": "# Acme\n\nPumps and valves for farms, sold and repaired in our own workshop.",
};

async function report(answer: (path: string) => Response) {
  vi.stubGlobal("fetch", async (url: string) => answer(new URL(url).pathname));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([createAltorankServer(vi.fn()).connect(serverSide), client.connect(clientSide)]);
  const { content } = await client.callTool({ name: "altorank_readiness_report", arguments: { domain: "acme.example" } });
  return JSON.parse((content as Array<{ text: string }>)[0].text).agent_guidance as string;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetHostCircuit();
});

describe("altorank_readiness_report", () => {
  it("names the failing checks that no artifact fixes", async () => {
    const type = (path: string) => ({ headers: { "content-type": path === "/" ? "text/html" : "text/plain" } });
    expect(await report((path) => new Response(FILES[path], type(path)))).toBe(
      "No artifact fixes the 2 failing check(s). Score 74/100: report that and the detail of each failing check.",
    );
  });

  it("asks for a retry when one can help", async () => {
    expect(await report(() => new Response("no", { status: 403 }))).toMatch(/^The homepage could not be read over https\..* retry once after a minute;/);
  });
});
