import { describe, it, expect, vi, afterEach } from "vitest";
import { assertPublicAddress, fetchSite, isTlsChainError } from "../lenient-fetch";
import { resolveHost } from "../resolve-host";

describe("fetchSite", () => {
  const real = globalThis.fetch;
  afterEach(() => { globalThis.fetch = real; });

  it("passes a verified response straight through", async () => {
    globalThis.fetch = vi.fn(async () => new Response("<html>ok</html>", { status: 200 })) as never;
    const res = await fetchSite("https://x.co/");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-altorank-tls-unverified")).toBeNull();
  });

  it("rethrows anything that is not a chain error", async () => {
    const err = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
    globalThis.fetch = vi.fn(async () => { throw err; }) as never;
    await expect(fetchSite("https://nope.invalid/")).rejects.toBe(err);
    expect(isTlsChainError(err)).toBe(false);
  });
});

// 2026-12-11: a public name whose DNS answers with a loopback or metadata
// address passed signup as a "website" and was read from inside the deployment.
describe("a public name that resolves to a private address", () => {
  const real = globalThis.fetch;
  const resolve = vi.mocked(resolveHost);
  afterEach(() => {
    globalThis.fetch = real;
    resolve.mockReset().mockResolvedValue([]);
    delete process.env.ALTORANK_ALLOW_PRIVATE_FETCH;
  });

  it.each([["127.0.0.1"], ["10.0.0.7"], ["169.254.169.254"], ["192.168.1.10"], ["::1"], ["fd00::1"]])("is refused before any request leaves (%s)", async (address) => {
    const fetchMock = vi.fn(async () => new Response("secret"));
    globalThis.fetch = fetchMock as never;
    resolve.mockResolvedValue([address]);
    await expect(fetchSite("https://inside.example-site.com/")).rejects.toThrow(/resolves to a private or local address/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is refused when only one of its addresses is private", async () => {
    resolve.mockResolvedValue(["93.184.216.34", "10.0.0.7"]);
    await expect(assertPublicAddress("https://mixed.example-site.com/")).rejects.toThrow(/private or local/);
  });

  it("lets a public name through, and one that resolves to nothing (the fetch reports that)", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok")) as never;
    resolve.mockResolvedValue(["93.184.216.34"]);
    expect((await fetchSite("https://acme.com/")).status).toBe(200);
    resolve.mockResolvedValue([]);
    expect((await fetchSite("https://acme.com/")).status).toBe(200);
  });

  it("drops the answer of a public site that redirected to one", async () => {
    const landed = new Response("secret");
    Object.defineProperty(landed, "redirected", { value: true });
    Object.defineProperty(landed, "url", { value: "https://inside.example-site.com/admin" });
    globalThis.fetch = vi.fn(async () => landed) as never;
    resolve.mockImplementation(async (host: string) => (host === "inside.example-site.com" ? ["10.0.0.7"] : ["93.184.216.34"]));
    await expect(fetchSite("https://acme.com/")).rejects.toThrow(/inside\.example-site\.com resolves to a private or local address/);

    const literal = new Response("secret");
    Object.defineProperty(literal, "redirected", { value: true });
    Object.defineProperty(literal, "url", { value: "http://169.254.169.254/latest/meta-data" });
    globalThis.fetch = vi.fn(async () => literal) as never;
    await expect(fetchSite("https://acme.com/")).rejects.toThrow(/private or local address/);
  });

  it("is let through on a self-hosted install that reads its own network", async () => {
    process.env.ALTORANK_ALLOW_PRIVATE_FETCH = "1";
    globalThis.fetch = vi.fn(async () => new Response("ok")) as never;
    resolve.mockResolvedValue(["10.0.0.7"]);
    expect((await fetchSite("https://intranet.example-site.com/")).status).toBe(200);
  });
});
