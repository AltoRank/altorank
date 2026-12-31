import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { siteFetch } = vi.hoisted(() => ({ siteFetch: vi.fn() }));
vi.mock("../site-fetch", () => ({ siteFetch }));

import { fetchRemoteImage, fingerprintedFilename } from "../remote-image";

const png = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const asked = () => siteFetch.mock.calls.map((c) => c[0]);

beforeEach(() => siteFetch.mockReset());
afterEach(() => vi.unstubAllGlobals());

describe("fetchRemoteImage", () => {
  it("sends every hop of a redirect through the address check, and names the file after the first", async () => {
    siteFetch.mockResolvedValueOnce(redirect("/files/abc")).mockResolvedValueOnce(redirect("https://cdn.example.net/x")).mockResolvedValueOnce(png());
    const image = await fetchRemoteImage("https://img.example.com/chart.png");
    expect(asked()).toEqual(["https://img.example.com/chart.png", "https://img.example.com/files/abc", "https://cdn.example.net/x"]);
    expect(image.filename).toBe("chart.png");
  });

  it("stops when the check refuses where a redirect points", async () => {
    siteFetch.mockResolvedValueOnce(redirect("http://169.254.169.254/latest")).mockRejectedValueOnce(new Error("refused"));
    await expect(fetchRemoteImage("https://img.example.com/a.png")).rejects.toThrow("refused");
  });

  it("gives up on a redirect loop", async () => {
    siteFetch.mockImplementation(async () => redirect("https://img.example.com/a.png"));
    await expect(fetchRemoteImage("https://img.example.com/a.png")).rejects.toThrow("Image fetch failed (302)");
    expect(siteFetch).toHaveBeenCalledTimes(4);
  });

  it("refuses a page that is not an image", async () => {
    siteFetch.mockResolvedValue(new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expect(fetchRemoteImage("https://img.example.com/a.png")).rejects.toThrow("Not an image (text/html)");
  });
});

describe("fingerprintedFilename", () => {
  it("is the same for the same address and differs when only the query does", () => {
    const one = fingerprintedFilename("https://img.example.com/Chart v1.2.png?w=1", "image/png");
    expect(one).toMatch(/^chart-v1-2-[0-9a-f]{10}\.png$/);
    expect(fingerprintedFilename("https://img.example.com/Chart v1.2.png?w=1", "image/png")).toBe(one);
    expect(fingerprintedFilename("https://img.example.com/Chart v1.2.png?w=2", "image/png")).not.toBe(one);
  });
});
