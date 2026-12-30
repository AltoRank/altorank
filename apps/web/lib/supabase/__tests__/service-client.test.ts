// ---------------------------------------------------------------------------
// A service client leaves nothing running
// ---------------------------------------------------------------------------
//
// One is made for most requests. With supabase-js's defaults each starts a
// 30-second timer that keeps the request's memory (about 44 KB) for as long as
// the process lives. That was invisible on short-lived instances and ends a
// server that runs for days.

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { spendClient } from "@/lib/billing/default-spend";
import { createServiceClient } from "../server";

describe("service clients", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["createServiceClient", createServiceClient],
    ["spendClient", spendClient],
  ])("%s starts no timer", async (_, make) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const timer = vi.spyOn(globalThis, "setInterval");
    expect(make()).toBeTruthy();
    // supabase-js starts it after its own asynchronous set-up.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(timer).not.toHaveBeenCalled();
  });
});
