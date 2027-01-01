// The alarm of the hosted app believes this address, so it runs against a real
// server in place of the database: one that answers, refuses or never answers.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("GET /api/health", () => {
  let database: Server;
  let asked: string[];
  let connections: number;
  let answer: { status: number; body: string } | null;
  let GET: () => Promise<Response>;

  beforeEach(async () => {
    asked = [];
    connections = 0;
    answer = { status: 200, body: "[]" };
    database = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      if (answer) res.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
    });
    database.on("connection", () => connections++);
    await new Promise<void>((resolve) => database.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `http://127.0.0.1:${(database.address() as AddressInfo).port}`);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.resetModules();
    ({ GET } = await import("../route"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    database.closeAllConnections();
    await new Promise((resolve) => database.close(resolve));
  });

  it("asks the database once for everybody who comes within ten seconds", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const answers = await Promise.all(Array.from({ length: 50 }, () => GET()));
    expect(new Set(answers.map((res) => res.status))).toEqual(new Set([200]));
    expect(await answers[0].json()).toEqual({ ok: true });
    expect(answers[0].headers.get("cache-control")).toBe("no-store");
    expect(asked).toEqual(["GET /rest/v1/accounts?select=id&limit=1"]);

    answer = { status: 503, body: "" };
    vi.advanceTimersByTime(9_999);
    expect((await GET()).status).toBe(200);
    vi.advanceTimersByTime(1);
    expect((await GET()).status).toBe(503);
    expect(asked).toHaveLength(2);
  });

  it.each([
    ["is away", { status: 503, body: "upstream" }],
    ["refuses the key", { status: 401, body: '{"message":"Invalid API key"}' }],
    ["lacks the table", { status: 404, body: '{"code":"PGRST205","message":"no table"}' }],
    ["is not what answers", { status: 404, body: "" }],
  ])("says so when the database %s", async (_, refusal) => {
    answer = refusal;
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "The app cannot read its database." });
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/^health: cannot read the database: ./));
    expect(asked).toHaveLength(1);
  });

  it("gives up after five seconds on a database that never answers", { timeout: 15_000 }, async () => {
    answer = null;
    const start = performance.now();
    const answers = await Promise.all([GET(), GET()]);
    expect(answers.map((res) => res.status)).toEqual([503, 503]);
    expect(performance.now() - start).toBeGreaterThan(4_900);
    expect(performance.now() - start).toBeLessThan(7_000);
    expect(asked).toHaveLength(1);
    // Node connects once more when it has given up. With nobody there the network guard would fail this file.
    await vi.waitFor(() => expect(connections).toBe(2)).catch(() => {});
  });
});
