import { describe, it, expect, vi, afterEach } from "vitest";
import { z } from "zod";

vi.mock("@/lib/billing/default-spend", () => ({ recordSpendByDefault: vi.fn(), spendClient: () => null }));

import { parsePublicUrl } from "../url";
import { networkBucket, reserveSpend, dailyCapCents, FREE_TOOL_RUNS_A_MONTH } from "../spend";
import { askHaiku, askHaikuJson, extractJson, MAX_OUTPUT_TOKENS } from "../ai";
import { dataforseoLive } from "../data";
import { ToolError, denied } from "../errors";
import { listTools } from "../registry";

afterEach(() => vi.unstubAllEnvs());

describe("parsePublicUrl", () => {
  it.each([
    ["example.com", "https://example.com/"],
    ["  https://Example.com/a?b=1#frag ", "https://example.com/a?b=1"],
    ["//example.com/x", "https://example.com/x"],
    ["http://www.example.com", "http://www.example.com/"],
  ])("%s -> %s", (raw, out) => {
    expect(parsePublicUrl(raw)).toEqual({ ok: true, url: out });
  });

  it.each([
    ["", /Enter a web address/],
    ["javascript:alert(1)", /Only http and https/],
    ["mailto:a@b.com", /Only http and https/],
    ["http://localhost:3000", /Port 3000|private or local/],
    ["http://10.0.0.1/", /private or local/],
    ["http://printer.local/", /private or local/],
    ["https://intranet.corp/", /not a public site/],
    ["not a url at all", /does not look like a web address/],
  ])("refuses %s", (raw, msg) => {
    const r = parsePublicUrl(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(msg);
  });
});

describe("reserveSpend", () => {
  const viewer = { userId: "user", accountId: "account" };
  const paying = async () => false;
  it("counts alternate IPv6 and mapped IPv4 addresses together", () => {
    expect(networkBucket("2001:0db8:0:1::1")).toBe(networkBucket("2001:db8:0:1:1111::42"));
    expect(networkBucket("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(networkBucket("invalid")).toBe("unknown");
  });
  const client = (result: { data: unknown; error: { message: string } | null } | Error) => ({
    rpc: vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
  });

  it("passes tool, estimate and the env cap to the RPC", async () => {
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "250");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const c = client({ data: "allowed", error: null });
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", c, paying)).toBe("allowed");
    expect(c.rpc).toHaveBeenCalledWith("reserve_tool_run", { p_month_runs: null, p_month_plans: null, p_user: "user", p_account: "account", p_network: expect.stringMatching(/^[a-f0-9]{64}$/), p_tool: "x", p_estimate_cents: 3, p_cap_cents: 250 });
  });

  it("defaults the cap to 100 when billing is on, and fails closed on junk", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "");
    expect(dailyCapCents()).toBe(100);
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "lots");
    expect(dailyCapCents()).toBe(0);
  });

  it("defaults the cap to 0 when billing is off, so a self-host spends nothing on anonymous visitors", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "");
    expect(dailyCapCents()).toBe(0);
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "lots");
    expect(dailyCapCents()).toBe(0);
  });

  it("takes an explicit cap with billing on or off, 0 included", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "120");
    expect(dailyCapCents()).toBe(120);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("PUBLIC_TOOLS_DAILY_CAP_CENTS", "0");
    expect(dailyCapCents()).toBe(0);
  });

  it("reports when the cap is reached", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", client({ data: "daily_cap", error: null }), paying)).toBe("daily_cap");
  });

  it("asks for the monthly limit for an account without a plan, and reports it", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const c = client({ data: "month_cap", error: null });
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", c, async () => true)).toBe("month_cap");
    expect(c.rpc).toHaveBeenCalledWith("reserve_tool_run", expect.objectContaining({ p_month_runs: 10, p_month_plans: 1 }));
    const refused = denied("month_cap");
    expect(refused.status).toBe(429);
    expect(refused.body.error).toContain(`${FREE_TOOL_RUNS_A_MONTH} free runs for this month`);
    // The 1st, not midnight.
    const now = new Date();
    const first = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    expect(Math.abs(Number(refused.headers["Retry-After"]) - (first - now.getTime()) / 1000)).toBeLessThan(5);
  });

  it("keeps the daily limits while the monthly function is not there yet", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const rpc = vi.fn(async (fn: string, _args: Record<string, unknown>) =>
      fn === "reserve_tool_run" ? { data: null, error: { code: "PGRST202", message: "not found" } } : { data: "account_cap", error: null });
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", { rpc }, async () => true)).toBe("account_cap");
    expect(rpc.mock.calls[1][0]).toBe("reserve_verified_tool_run");
    expect(rpc.mock.calls[1][1]).not.toHaveProperty("p_month_runs");
  });

  it("runs nothing when the account's plan cannot be read", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const c = client({ data: "allowed", error: null });
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", c, async () => { throw new Error("quota"); })).toBe("unavailable");
    expect(c.rpc).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("FAILS CLOSED on an RPC error, a throw, or no client", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", client({ data: null, error: { message: "function does not exist" } }), paying)).toBe("unavailable");
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", client(new Error("network")), paying)).toBe("unavailable");
    expect(await reserveSpend("x", 3, viewer, "192.0.2.1", null)).toBe("unavailable");
    spy.mockRestore();
  });
});

describe("ai helpers", () => {
  const fakeClient = (textOut: string, stop = "end_turn") => ({
    messages: {
      create: vi.fn(async () => ({
        content: [{ type: "text", text: textOut }],
        usage: { input_tokens: 10, output_tokens: 5 },
        stop_reason: stop,
      })),
    },
  });

  it("extractJson tolerates fences and prose", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! Here it is: {"a":[1,2]} hope that helps')).toEqual({ a: [1, 2] });
    expect(() => extractJson("no json here")).toThrow();
  });

  it("pins the Haiku model and caps max_tokens", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "some-large-model");
    const c = fakeClient("hello");
    const r = await askHaiku({ tool: "t", system: "s", user: "u", maxTokens: 999_999, client: c as never });
    expect(r.text).toBe("hello");
    const args = (c.messages.create.mock.calls[0] as unknown[])[0] as { model: string; max_tokens: number };
    expect(args.model).toBe("claude-haiku-4-5-20251001");
    expect(args.max_tokens).toBe(MAX_OUTPUT_TOKENS);
  });

  it("askHaikuJson validates against the schema; a miss is upstream", async () => {
    const schema = z.object({ ideas: z.array(z.string()) });
    const ok = await askHaikuJson({ tool: "t", system: "s", user: "u", schema, client: fakeClient('{"ideas":["a"]}') as never });
    expect(ok.data.ideas).toEqual(["a"]);

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      askHaikuJson({ tool: "t", system: "s", user: "u", schema, client: fakeClient('{"ideas":"a"}') as never }),
    ).rejects.toMatchObject({ code: "upstream" });
    await expect(
      askHaikuJson({ tool: "t", system: "s", user: "u", schema, client: fakeClient('{"ideas":["a"', "max_tokens") as never }),
    ).rejects.toBeInstanceOf(ToolError);
    spy.mockRestore();
  });

  it("maps a provider failure and a missing key to upstream", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { messages: { create: vi.fn(async () => { throw new Error("529 overloaded"); }) } };
    await expect(askHaiku({ tool: "t", system: "s", user: "u", client: broken as never })).rejects.toMatchObject({ code: "upstream" });
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(askHaiku({ tool: "t", system: "s", user: "u" })).rejects.toMatchObject({ code: "upstream" });
    spy.mockRestore();
  });
});

describe("dataforseoLive", () => {
  it("returns the first task's rows", async () => {
    const post = vi.fn(async () => ({ tasks: [{ result: [{ k: 1 }] }] }));
    expect(await dataforseoLive("t", "/x/live", { a: 1 }, { post: post as never })).toEqual([{ k: 1 }]);
    expect(post).toHaveBeenCalledWith("/x/live", [{ a: 1 }], { maxAttempts: undefined });
  });

  it("maps a provider error to upstream", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const post = vi.fn(async () => { throw new Error("40201 suspended"); });
    await expect(dataforseoLive("t", "/x/live", {}, { post: post as never })).rejects.toMatchObject({ code: "upstream" });
    spy.mockRestore();
  });

  it("refuses queued endpoints", async () => {
    await expect(dataforseoLive("t", "/x/task_post", {}, { post: vi.fn() as never })).rejects.toThrow(/live endpoints only/);
  });
});

describe("registry", () => {
  it("has unique slugs and free fetch tools", () => {
    const tools = listTools();
    expect(new Set(tools.map((t) => t.slug)).size).toBe(tools.length);
    for (const t of tools) if (t.kind === "fetch") expect(t.estimateCents).toBe(0);
  });
});
