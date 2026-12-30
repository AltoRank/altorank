import { afterEach, expect, it, vi } from "vitest";

vi.mock("../lenient-fetch", async (original) => ({
  ...(await original<typeof import("../lenient-fetch")>()),
  fetchLenient: async (url: string) => ({
    status: 200, url, headers: { "content-type": "text/html" }, tlsUnverified: true,
    body: Array.from({ length: 16 }, (_, i) => `<a href="https://acme.example/${i}">${i}</a>`).join(""),
  }),
}));

import { crawlSite } from "../crawler";
import { resetHostCircuit } from "../host-circuit";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; resetHostCircuit(); });

// A page behind a certificate nobody can verify is read by another road
// (../lenient-fetch.ts). It is an answer all the same: without it, the closed
// connections in between would look like a site that has had enough of us.
it("reads a site with a broken certificate to its end, though it closes every other connection", async () => {
  globalThis.fetch = (async (url: string) => {
    const closed = Number(/\d+$/.exec(url)?.[0] ?? 0) % 2 === 1;
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: closed ? "UND_ERR_SOCKET" : "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } });
  }) as typeof fetch;
  const pages = await crawlSite("https://acme.example", 20, 1, 0);
  expect(pages).toHaveLength(17);
  expect(pages.filter((p) => p.tlsUnverified)).toHaveLength(9);
});
