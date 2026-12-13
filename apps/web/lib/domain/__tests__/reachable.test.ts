import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { normaliseDomain, checkDomainReachable } from "../reachable";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns", () => ({ promises: { lookup } }));

const fetchMock = vi.fn();

beforeEach(() => {
  lookup.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("normaliseDomain", () => {
  it("strips scheme, www, path and case, like the workspace schema does", () => {
    expect(normaliseDomain("  https://www.Acme.com/pricing?x=1#top ")).toBe("acme.com");
    expect(normaliseDomain("HTTP://sub.Example.co.uk/")).toBe("sub.example.co.uk");
  });
});

describe("checkDomainReachable", () => {
  it("refuses a reserved TLD without ever asking DNS", async () => {
    // The case that started this: .test satisfies the hostname regex and can
    // never resolve for anyone, but a developer's /etc/hosts may answer it.
    const r = await checkDomainReachable("stripdemo.altorank.test");
    expect(r).toMatchObject({ ok: false, verdict: "no-dns" });
    expect(r.ok === false && r.reason).toContain("reserved");
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each(["example", "invalid", "localhost", "local"])("also refuses .%s", async (tld) => {
    const r = await checkDomainReachable(`site.${tld}`);
    expect(r).toMatchObject({ ok: false, verdict: "no-dns" });
  });

  it("refuses a string that is not a hostname", async () => {
    for (const bad of ["not a domain", "acme", "", "http://"]) {
      expect(await checkDomainReachable(bad)).toMatchObject({ ok: false, verdict: "invalid" });
    }
  });

  it("blocks a domain that resolves to nothing", async () => {
    lookup.mockRejectedValue(new Error("ENOTFOUND"));
    const r = await checkDomainReachable("does-not-exist-9y3.com");
    expect(r).toMatchObject({ ok: false, verdict: "no-dns" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a domain that resolves and answers", async () => {
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockResolvedValue({ ok: true });
    const r = await checkDomainReachable("acme.com");
    expect(r).toEqual({ ok: true, verdict: "live", url: "https://acme.com" });
  });

  it("allows a domain that resolves but refuses our fetch, because a WAF is not a typo", async () => {
    // The judgement call that keeps real customers: blocking here would reject
    // every site behind Cloudflare that turns away unknown bots.
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    const r = await checkDomainReachable("shy.com");
    expect(r).toEqual({ ok: true, verdict: "no-http", reason: expect.any(String) });
    // HEAD then GET, then give up rather than hammer the origin: a refusal
    // is an answer, so www is not asked for a second one.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stores www when the bare name has no address and www does", async () => {
    // 2026-12-11: a site served on www alone was told its domain "does not
    // resolve", however it was typed.
    lookup.mockImplementation(async (host: string) => {
      if (host === "www.only.example.com") return [{ address: "1.2.3.4", family: 4 }];
      throw new Error("ENOTFOUND");
    });
    fetchMock.mockResolvedValue({ ok: true, url: "https://www.only.example.com/" });
    for (const typed of ["only.example.com", "https://www.only.example.com/about"]) {
      expect(await checkDomainReachable(typed)).toEqual({ ok: true, verdict: "live", url: "https://www.only.example.com", host: "www.only.example.com" });
    }
    expect(fetchMock.mock.calls.every((c) => c[0] === "https://www.only.example.com")).toBe(true);
  });

  it("stores www when the bare name has an address with nothing behind it and www answers", async () => {
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "https://www.cert.example.com") return { ok: true, url: "https://www.cert.example.com/" };
      throw new Error("ERR_TLS_CERT_ALTNAME_INVALID");
    });
    expect(await checkDomainReachable("cert.example.com")).toEqual({ ok: true, verdict: "live", url: "https://www.cert.example.com", host: "www.cert.example.com" });
    // HEAD and GET on the bare name, then one GET on www.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps the bare name when neither it nor www answers", async () => {
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    expect(await checkDomainReachable("shy.com")).toEqual({ ok: true, verdict: "no-http", reason: expect.any(String) });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("takes an internationalised name the way DNS holds it", async () => {
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockResolvedValue({ ok: true });
    expect(await checkDomainReachable("Bücher.de")).toMatchObject({ verdict: "live", url: "https://xn--bcher-kva.de" });
    expect(await checkDomainReachable("xn--e1afmkfd.xn--p1ai")).toMatchObject({ verdict: "live" });
  });

  it("falls back to GET when HEAD is refused", async () => {
    lookup.mockResolvedValue([{ address: "1.2.3.4", family: 4 }]);
    fetchMock.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    expect(await checkDomainReachable("acme.com")).toMatchObject({ verdict: "live" });
  });

  it("never throws, whatever DNS or fetch does", async () => {
    lookup.mockImplementation(() => {
      throw new Error("resolver exploded");
    });
    await expect(checkDomainReachable("acme.com")).resolves.toMatchObject({ ok: false });
  });

  // 2026-12-11: a name that resolved to 127.0.0.1 passed signup and was read.
  it.each([["127.0.0.1"], ["169.254.169.254"], ["10.1.2.3"], ["::1"]])("refuses a name that resolves inside a network (%s), and sends it nothing", async (address) => {
    lookup.mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }]);
    const r = await checkDomainReachable("inside-name.com");
    expect(r).toMatchObject({ ok: false, verdict: "no-dns" });
    expect(r.ok === false && r.reason).toContain("private or local address");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a www-only site whose www resolves inside a network", async () => {
    lookup.mockImplementation(async (host: string) => {
      if (host === "www.inside-name.com") return [{ address: "192.168.0.4", family: 4 }];
      throw new Error("ENOTFOUND");
    });
    expect(await checkDomainReachable("inside-name.com")).toMatchObject({ ok: false, verdict: "no-dns", reason: expect.stringContaining("private or local") });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("takes a private address as a site on an install that reads its own network", async () => {
    process.env.ALTORANK_ALLOW_PRIVATE_FETCH = "1";
    try {
      lookup.mockResolvedValue([{ address: "10.1.2.3", family: 4 }]);
      fetchMock.mockResolvedValue(new Response("", { status: 200 }));
      expect(await checkDomainReachable("intranet-name.com")).toMatchObject({ ok: true, verdict: "live" });
    } finally {
      delete process.env.ALTORANK_ALLOW_PRIVATE_FETCH;
    }
  });
});
