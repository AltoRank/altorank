import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb, type Row } from "./fake-runs-client";

// A signup who closed the tab while the site was being read (2026-12-11): the
// read landed on the server and nothing started the run, because the screen
// is what starts one. The nightly pass starts it.

const recordEvent = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/observability/record", () => ({ recordEvent: (...a: unknown[]) => recordEvent(...a) }));
const recordRunStarted = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
vi.mock("../step-events", () => ({ recordRunStarted: (...a: unknown[]) => recordRunStarted(...a) }));
vi.mock("../run-dispatch", () => ({ dispatchWorker: async () => undefined }));
vi.mock("../provider-retry-gate", () => ({ providerRetryAllowed: async () => true }));

import { LEFT_SETUP_BATCH, startLeftSetups } from "../left-setup";
import { EMPTY_PROFILE } from "../profile-shape";

const NOW = Date.parse("2026-12-12T02:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const PROFILE = { ...EMPTY_PROFILE, name: "Pipe & Co", description: "A plumbing firm.", offerings: ["Boiler servicing"], language: "English", country: "United Kingdom" };
const site = (id: string, over: Row = {}): Row => ({
  id, account_id: `acct-${id}`, domain: `${id}.example`, name: `${id}.example`, status: "setup",
  onboarded_at: null, onboarding_skipped_at: null, business_profile: null, ...over,
});
const read = (workspaceId: string, minutesAgo: number, result: unknown = { profile: PROFILE, reason: "ok", source: "homepage" }): Row => ({
  id: `use-${workspaceId}-${minutesAgo}`, door: "wizard-site-read", workspace_id: workspaceId, account_id: `acct-${workspaceId}`, used_at: ago(minutesAgo), cache_key: "k", result,
});

let db: FakeDb;
const dispatch = vi.fn(async (_runId: string) => undefined);
const allowed = vi.fn(async (..._a: unknown[]) => true);
const sweep = () => startLeftSetups(db.client, NOW, { dispatch, allowed });

beforeEach(() => {
  dispatch.mockClear();
  allowed.mockReset().mockResolvedValue(true);
  recordEvent.mockClear();
  recordRunStarted.mockClear();
  delete process.env.ONBOARDING_AUTOSTART;
});

describe("startLeftSetups", () => {
  it("does what the screen would have done: the profile saved with no confirmation, the site set up, the run started", async () => {
    db = fakeDb({ workspaces: [site("ws1")], spend_door_uses: [read("ws1", 60)] });
    const out = await sweep();

    expect(out).toEqual([{ workspaceId: "ws1", runId: expect.any(String) }]);
    expect(db.tables.workspaces[0]).toMatchObject({
      onboarded_at: new Date(NOW).toISOString(), auto_generate: true, status: "on", name: "Pipe & Co", language: expect.any(String),
      business_profile: { ...PROFILE, confirmedAt: null },
    });
    expect(db.tables.onboarding_runs).toHaveLength(1);
    expect(db.tables.onboarding_runs[0]).toMatchObject({ workspace_id: "ws1", account_id: "acct-ws1", status: "running" });
    expect(dispatch).toHaveBeenCalledWith(out[0].runId);
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ source: "onboarding.left_setup", workspaceId: "ws1", accountId: "acct-ws1" }), db.client);
    expect(recordRunStarted).toHaveBeenCalledWith(db.client, expect.objectContaining({ workspaceId: "ws1", userId: null, trigger: "first" }));
  });

  it("leaves alone a screen that may still be open, a site that finished or skipped, one that has had a run, and a paused one", async () => {
    db = fakeDb({
      workspaces: [
        site("fresh"),
        site("done", { onboarded_at: ago(50) }),
        site("skipped", { onboarding_skipped_at: ago(50) }),
        site("ran"),
        site("paused", { status: "paused" }),
      ],
      spend_door_uses: [read("fresh", 5), read("done", 60), read("skipped", 60), read("ran", 60), read("paused", 60), read("old", 60 * 24 * 4)],
      onboarding_runs: [{ id: "r0", workspace_id: "ran", account_id: "acct-ran", status: "error", started_at: ago(55), updated_at: ago(55) }],
    });
    const out = await sweep();
    expect(out).toEqual([{ workspaceId: "paused", skipped: "paused" }]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(db.tables.onboarding_runs).toHaveLength(1);
  });

  it("starts nothing from a read that failed, or one that names nothing to write about", async () => {
    db = fakeDb({
      workspaces: [site("failed"), site("empty")],
      spend_door_uses: [
        read("failed", 60, { profile: null, reason: "unreadable", source: "none" }),
        read("empty", 60, { profile: { ...EMPTY_PROFILE, name: "Empty" }, reason: "ok", source: "homepage" }),
      ],
    });
    expect(await sweep()).toEqual([{ workspaceId: "empty", skipped: "nothing to write about" }]);
    expect(db.tables.workspaces.every((w) => w.onboarded_at === null)).toBe(true);
  });

  it("starts from what the person had on the form when they left, if it can start a run", async () => {
    const edited = { ...PROFILE, description: "Emergency plumbers in Leeds." };
    db = fakeDb({ workspaces: [site("ws1", { business_profile: edited })], spend_door_uses: [read("ws1", 60)] });
    await sweep();
    expect(db.tables.workspaces[0].business_profile).toEqual({ ...edited, confirmedAt: null });
  });

  it("asks the spend gate, and saves nothing for an account it refuses", async () => {
    allowed.mockResolvedValue(false);
    db = fakeDb({ workspaces: [site("ws1")], spend_door_uses: [read("ws1", 60)] });
    expect(await sweep()).toEqual([{ workspaceId: "ws1", skipped: "not allowed" }]);
    expect(db.tables.workspaces[0]).toMatchObject({ onboarded_at: null, business_profile: null });
    expect(db.tables.onboarding_runs).toHaveLength(0);
  });

  it(`starts at most ${LEFT_SETUP_BATCH} a night, and none on an install that turned the auto start off`, async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const seed = () => fakeDb({ workspaces: ids.map((id) => site(id)), spend_door_uses: ids.map((id, i) => read(id, 60 + i)) });
    db = seed();
    expect((await sweep()).filter((r) => r.runId)).toHaveLength(LEFT_SETUP_BATCH);
    expect(db.tables.workspaces.filter((w) => w.onboarded_at === null)).toHaveLength(ids.length - LEFT_SETUP_BATCH);

    process.env.ONBOARDING_AUTOSTART = "0";
    db = seed();
    expect(await sweep()).toEqual([]);
    expect(db.tables.onboarding_runs).toHaveLength(0);
  });

  it("starts nothing on a language or a country we have nothing for: the screen stops there too", async () => {
    db = fakeDb({
      workspaces: [site("bd"), site("ec")],
      spend_door_uses: [
        read("bd", 60, { profile: { ...PROFILE, language: "Bengali", country: "Bangladesh" }, reason: "ok", source: "homepage" }),
        read("ec", 60, { profile: { ...PROFILE, language: "Spanish", country: "Ecuador" }, reason: "ok", source: "homepage" }),
      ],
    });
    expect((await sweep()).sort((x, y) => x.workspaceId.localeCompare(y.workspaceId))).toEqual([
      { workspaceId: "bd", skipped: "market not supported" },
      { workspaceId: "ec", skipped: "market not supported" },
    ]);
    expect(db.tables.workspaces.every((w) => w.onboarded_at === null)).toBe(true);
    expect(db.tables.onboarding_runs ?? []).toHaveLength(0);
    expect(allowed).not.toHaveBeenCalled();
  });
});
