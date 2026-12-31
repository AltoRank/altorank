import { afterEach, describe, it, expect, vi } from "vitest";
import { fanOutDrafts, MAX_FAN_OUT, selfInvocation, selfInvoke } from "../fan-out";
import {
  MAX_ARTICLES_PER_RUN,
  OBSERVED_SECONDS_PER_ARTICLE,
  RUN_BUDGET_SECONDS,
  roomForAnother,
} from "../generate-queue";

const targets = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ keywordId: `k${i}`, term: `term ${i}` }));

const deps = (fetchImpl: typeof fetch) => ({
  baseUrl: "https://app.example.com",
  secret: "s3cret",
  fetchImpl,
});

describe("fanOutDrafts", () => {
  it("sends one request per draft, so they run concurrently", () => {
    const f = vi.fn().mockResolvedValue(new Response("{}"));
    const r = fanOutDrafts("ws1", targets(6), deps(f as unknown as typeof fetch));
    expect(r.dispatched).toBe(6);
    expect(f).toHaveBeenCalledTimes(6);
    // One draft per call is the point: a loop inside one request would rebuild
    // the per-invocation bottleneck this exists to remove.
    const bodies = f.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string));
    expect(bodies.map((b) => b.keywordId)).toEqual(["k0", "k1", "k2", "k3", "k4", "k5"]);
    expect(new Set(bodies.map((b) => b.workspaceId))).toEqual(new Set(["ws1"]));
  });

  it("authenticates server-to-server, since there is no session to forward", () => {
    const f = vi.fn().mockResolvedValue(new Response("{}"));
    fanOutDrafts("ws1", targets(1), deps(f as unknown as typeof fetch));
    const headers = (f.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers["x-cron-secret"]).toBe("s3cret");
    expect(f.mock.calls[0][0]).toBe("https://app.example.com/api/internal/draft");
  });

  it("caps the burst rather than firing a whole month at the model", () => {
    const f = vi.fn().mockResolvedValue(new Response("{}"));
    const r = fanOutDrafts("ws1", targets(30), deps(f as unknown as typeof fetch));
    expect(r.dispatched).toBe(MAX_FAN_OUT);
    expect(f).toHaveBeenCalledTimes(MAX_FAN_OUT);
  });

  it("no-ops without a secret or a base URL instead of throwing", () => {
    const f = vi.fn();
    expect(fanOutDrafts("ws1", targets(3), { baseUrl: "https://x", secret: null, fetchImpl: f as never }))
      .toMatchObject({ dispatched: 0, skipped: "no-secret" });
    expect(fanOutDrafts("ws1", targets(3), { baseUrl: null, secret: "s", fetchImpl: f as never }))
      .toMatchObject({ dispatched: 0, skipped: "no-base-url" });
    expect(fanOutDrafts("ws1", [], deps(f as never)))
      .toMatchObject({ dispatched: 0, skipped: "nothing-to-do" });
    expect(f).not.toHaveBeenCalled();
  });

  it("does not reject when a dispatch fails: the entry is left for the cron", async () => {
    const f = vi.fn().mockRejectedValue(new Error("network down"));
    expect(() => fanOutDrafts("ws1", targets(2), deps(f as unknown as typeof fetch))).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("the arithmetic this exists for: a week does not fit in one invocation", () => {
    // Why fan out at all. One draft fits in a 300s function; at today's 209s
    // a second does not, so seven can only be fast if they are seven
    // invocations. The cron's count cap stays at two as a ceiling; the clock
    // (`roomForAnother`) is what actually decides.
    expect(OBSERVED_SECONDS_PER_ARTICLE).toBeLessThan(RUN_BUDGET_SECONDS);
    expect(OBSERVED_SECONDS_PER_ARTICLE * MAX_ARTICLES_PER_RUN).toBeGreaterThan(RUN_BUDGET_SECONDS);
    expect(roomForAnother(OBSERVED_SECONDS_PER_ARTICLE * 1000, OBSERVED_SECONDS_PER_ARTICLE * 1000)).toBe(false);
  });
});

describe("an app that is one server calls itself without leaving it", () => {
  afterEach(() => vi.unstubAllEnvs());

  const call = (fetchImpl: unknown) => {
    const how = selfInvocation({ secret: "s3cret", fetchImpl: fetchImpl as typeof fetch });
    if ("skipped" in how) throw new Error(how.skipped);
    return selfInvoke("/api/internal/draft", { a: 1 }, how);
  };
  const failure = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });

  it("uses SELF_INVOKE_URL when it is set, and the public address when it is not", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com/");
    const f = vi.fn().mockResolvedValue(new Response("{}"));
    await call(f);
    vi.stubEnv("SELF_INVOKE_URL", "http://127.0.0.1:3000/");
    await call(f);
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      "https://app.example.com/api/internal/draft",
      "http://127.0.0.1:3000/api/internal/draft",
    ]);
  });

  it("goes to the public address once it takes no connections any more", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    vi.stubEnv("SELF_INVOKE_URL", "http://127.0.0.1:3000");
    const f = vi.fn().mockRejectedValueOnce(failure("ECONNREFUSED")).mockResolvedValue(new Response("{}"));
    expect((await call(f)).status).toBe(200);
    expect(f.mock.calls[1][0]).toBe("https://app.example.com/api/internal/draft");
    expect(f.mock.calls[1][1]).toEqual(f.mock.calls[0][1]);
  });

  it("does not send a draft twice when the connection broke after it was sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    vi.stubEnv("SELF_INVOKE_URL", "http://127.0.0.1:3000");
    const f = vi.fn().mockRejectedValue(failure("ECONNRESET"));
    await expect(call(f)).rejects.toThrow("fetch failed");
    expect(f).toHaveBeenCalledTimes(1);
  });
});
