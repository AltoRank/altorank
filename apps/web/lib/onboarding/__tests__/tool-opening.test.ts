import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SafeFetch, SafeFetchResult } from "@/lib/public-tools/safe-fetch";
import { getTool } from "@/lib/public-tools/registry";
import { crawlersResult, linksResult, metadataResult, rankingsResult, toolOpeningFrom } from "../tool-opening";
import { loadToolOpening, loadToolResult } from "../tool-result";
import { stepProps } from "../step-props";
import { isClientStep } from "../step-names";
import { fakeDb } from "./fake-runs-client";

const page = (over: Partial<SafeFetchResult>): SafeFetchResult =>
  ({ url: "https://acme.example/", status: 200, headers: { "content-type": "text/html" }, body: "", bodyBuffer: Buffer.from(over.body ?? ""), bytes: 0, truncated: false, redirects: [], ...over }) as SafeFetchResult;
const answering = (res: Partial<SafeFetchResult>) => vi.fn(async () => page(res)) as unknown as SafeFetch & ReturnType<typeof vi.fn>;
const site = { id: "ws1", domain: "acme.example" };
const noDb = {} as SupabaseClient;

describe("which tool a signup came from", () => {
  it("prefers the last tool it ran, over the page it signed up from, over the one it landed on", () => {
    expect(toolOpeningFrom({ tool: "robots-txt-tester,backlink-checker", src: "/tools/google-rank-checker/", lp: "/tools/sitemap-checker/" })).toEqual({ tool: "backlink checker", check: "links" });
    expect(toolOpeningFrom({ src: "/tools/google-rank-checker/", lp: "/tools/sitemap-checker/" })?.check).toBe("rankings");
    expect(toolOpeningFrom({ src: "/pricing/", lp: "/tools/website-metadata-checker/" })?.check).toBe("metadata");
  });

  it("skips tools setup cannot answer, and anything that is not a tool", () => {
    expect(toolOpeningFrom({ tool: "backlink-checker,word-counter" })?.check).toBe("links");
    expect(toolOpeningFrom({ tool: "word-counter", src: "/pricing/", lp: "/blog/tools/backlink-checker/" })).toBeNull();
    expect(toolOpeningFrom({ tool: "constructor", src: "/tools/toString", lp: 4 })).toBeNull();
    expect(toolOpeningFrom(null)).toBeNull();
  });

  it("names slugs the free tools answer to", () => {
    for (const slug of ["backlink-checker", "google-rank-checker", "website-worth-calculator", "website-metadata-checker", "ai-crawler-simulator", "robots-txt-tester", "sitemap-checker"]) {
      expect(getTool(slug), slug).toBeTruthy();
      expect(toolOpeningFrom({ tool: slug }), slug).not.toBeNull();
    }
  });

  it("reads it off the account's own signup, and only while that is recent", async () => {
    const event = (account_id: string, created_at: string, tool: string) => ({ account_id, created_at, source: "signup", level: "info", context: { stage: "created", tool } });
    const db = fakeDb({ system_events: [event("other", "2026-12-20T00:00:00.000Z", "google-rank-checker"), event("a1", "2026-12-20T00:00:00.000Z", "backlink-checker")] });
    expect(await loadToolOpening(db.client, "a1", Date.parse("2026-12-21T00:00:00Z"))).toEqual({ tool: "backlink checker", check: "links" });
    expect(await loadToolOpening(db.client, "a1", Date.parse("2027-01-21T00:00:00Z"))).toBeNull();
    expect(await loadToolOpening({ from: () => { throw new Error("down"); } } as unknown as SupabaseClient, "a1")).toBeNull();
  });
});

describe("the sentence each check ends in", () => {
  it("counts links, says none as none, and says nothing when not measured", () => {
    expect(linksResult("acme.example", { referring_domains: 1240, authority: 12 })).toMatchObject({ headline: "1,240 sites link to acme.example", rows: [{ value: "12 of 100" }] });
    expect(linksResult("acme.example", { referring_domains: 1, authority: null })).toMatchObject({ headline: "1 site links to acme.example", rows: [] });
    expect(linksResult("acme.example", { referring_domains: 0, authority: 0 })?.headline).toBe("We found no other sites linking to acme.example yet");
    expect(linksResult("acme.example", { referring_domains: null, authority: 12 })).toBeNull();
  });

  it("never calls an unknown ranking count zero", () => {
    expect(rankingsResult("acme.example", { ranking_keywords: 1, traffic: null })?.headline).toBe("acme.example shows up in Google for 1 search");
    expect(rankingsResult("acme.example", { ranking_keywords: null, traffic: 40 })).toBeNull();
  });

  it("puts what is broken before what is merely weak, three at most", () => {
    const r = metadataResult("acme.example", [
      { label: "Title", value: "long", status: "warn" },
      { label: "Meta description", value: "missing", status: "fail" },
      { label: "Viewport", value: "missing", status: "fail" },
      { label: "Open Graph", value: "2 missing", status: "warn" },
      { label: "Structured data (JSON-LD)", value: "none", status: "warn" },
    ]);
    expect(r.headline).toBe("4 things to fix in the metadata on acme.example");
    expect(r.rows.map((x) => x.label)).toEqual(["Meta description", "Title", "Open Graph"]);
    expect(metadataResult("acme.example", [{ label: "Title", value: "ok", status: "pass" }]).headline).toContain("in good shape");
  });

  it("names the crawlers a robots.txt turns away", () => {
    expect(crawlersResult("acme.example", { blocked: ["OAI-SearchBot", "GPTBot"], google: true, sitemap: false })).toMatchObject({
      headline: "acme.example’s robots.txt blocks 1 of 5 AI search crawlers",
      rows: [{ label: "Blocked", value: "OAI-SearchBot (ChatGPT search)", status: "warn" }, { value: "Allowed" }, { value: "Not listed" }],
    });
  });

  it("does not call a blocked training crawler a problem", () => {
    expect(crawlersResult("acme.example", { blocked: ["GPTBot"], google: true, sitemap: true })).toMatchObject({
      headline: "acme.example’s robots.txt lets AI search crawlers in",
      rows: [{ label: "Blocked, but not used for AI search", value: "GPTBot", status: "info" }, { value: "Allowed" }, { value: "Listed" }],
    });
  });
});

describe("measuring it on the owner's site", () => {
  it("reads the links the run stored, and waits until it has", async () => {
    const db = fakeDb({ workspace_metrics: [] });
    expect(await loadToolResult(db.client, site, "links")).toEqual({ state: "waiting" });
    db.tables.workspace_metrics.push({ workspace_id: "ws1", measured_on: "2026-12-22", referring_domains: 7, authority: 3, traffic: null, ranking_keywords: null });
    expect(await loadToolResult(db.client, site, "links")).toMatchObject({ state: "ready", result: { headline: "7 sites link to acme.example" } });
    // Measured, and this one came back empty: stop asking.
    expect(await loadToolResult(db.client, site, "rankings")).toEqual({ state: "none" });
  });

  it("reads the homepage's metadata with one request to the owner's own domain", async () => {
    const fetch = answering({ body: "<html><head><title>Acme</title></head><body><h1>Acme</h1></body></html>" });
    const said = await loadToolResult(noDb, site, "metadata", fetch);
    expect(said).toMatchObject({ state: "ready", result: { rows: [{ label: "Meta description", value: "missing" }, {}, {}] } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("https://acme.example/");
  });

  it("does not grade an error page, a bot wall or a file that is not a page", async () => {
    const refused: Partial<SafeFetchResult>[] = [
      { status: 404, body: "<title>Not found</title>" },
      { headers: { "content-type": "text/html", "cf-mitigated": "challenge" }, body: "<title>Just a moment</title>" },
      { headers: { "content-type": "application/pdf" }, body: "%PDF" },
    ];
    for (const res of refused) expect(await loadToolResult(noDb, site, "metadata", answering(res))).toEqual({ state: "none" });
    const down = vi.fn(async () => { throw new Error("no answer"); }) as unknown as SafeFetch;
    expect(await loadToolResult(noDb, site, "metadata", down)).toEqual({ state: "none" });
    // An unanswered robots.txt is not a rule the owner wrote.
    expect(await loadToolResult(noDb, site, "crawlers", down)).toEqual({ state: "none" });
  });

  it("reads who robots.txt lets in", async () => {
    const said = await loadToolResult(noDb, site, "crawlers", answering({ headers: { "content-type": "text/plain" }, body: "User-agent: GPTBot\nDisallow: /\n\nSitemap: https://acme.example/sitemap.xml\n" }));
    expect(said).toMatchObject({ state: "ready", result: { rows: [{ value: "GPTBot" }, { value: "Allowed" }, { value: "Listed" }] } });
  });
});

it("is recorded as a step that says which check, and nothing else", () => {
  expect(isClientStep("tool_result_shown")).toBe(true);
  expect(stepProps("tool_result_shown", { check: "links", headline: "7 sites link to acme.example" })).toEqual({ check: "links" });
  expect(stepProps("tool_result_shown", { check: "acme.example" })).toEqual({});
});
