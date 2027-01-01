// ---------------------------------------------------------------------------
// The Worker in front of the hosted app (/cloudflare/worker.mjs)
// ---------------------------------------------------------------------------
//
// It replaces what Vercel did around the app: who is calling, https, addresses
// in redirects, the jobs, and the change to a new version. None of that is
// visible in the app's own tests, and a fault in it reaches every visitor, so
// this runs the Worker against small stand-ins for Cloudflare's objects.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

import { forTrial, OPTIONAL, readConfig, REQUIRED, withBuildValues } from "../../../../cloudflare/deploy.mjs";
import worker, {
  AppContainer,
  appSettings,
  callerNetwork,
  counted,
  forApp,
  forVisitor,
  logEntries,
} from "../../../../cloudflare/worker.mjs";

const MINUTE = 60_000;
/** What a request to an app that hangs ends with. One that has closed its port refuses instead. */
const hangs = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

/** A container that answers as long as it runs, or does what `behave` says. */
class FakeContainer {
  running = false;
  started: Record<string, unknown>[] = [];
  signals: number[] = [];
  destroyed: string[] = [];
  asked: Request[] = [];
  idle: number[] = [];
  images = { base: "registry/app@sha256:1" };
  /** What the app has printed and nobody has read yet. */
  printed = { stdout: "", stderr: "" };
  behave: (request: Request) => Response | Promise<Response> = () => new Response("ok");
  private end: () => void = () => {};

  start(options: Record<string, unknown>) {
    if (this.running) throw new Error("already running");
    this.running = true;
    this.started.push(options);
  }
  monitor() {
    return new Promise<void>((resolve) => (this.end = resolve));
  }
  async setInactivityTimeout(ms: number) {
    this.idle.push(ms);
  }
  signal(n: number) {
    this.signals.push(n);
  }
  async exec(_command: string[], _options: { signal: AbortSignal }): Promise<{ output(): Promise<object> }> {
    if (!this.running) throw new Error("The container is not running");
    const { stdout, stderr } = this.printed;
    this.printed = { stdout: "", stderr: "" };
    const bytes = (text: string) => new TextEncoder().encode(text).buffer;
    return { output: async () => ({ stdout: bytes(stdout), stderr: bytes(stderr), exitCode: 0 }) };
  }
  async destroy(why: string) {
    this.destroyed.push(why);
    this.exit();
  }
  exit() {
    this.running = false;
    this.end();
  }
  getTcpPort() {
    return {
      fetch: async (input: Request | string, init?: RequestInit) => {
        const request = new Request(input, init);
        if (!this.running) throw new Error("The container is not running");
        if (!request.url.endsWith("/signin")) this.asked.push(request);
        return this.behave(request);
      },
    };
  }
}

class FakeStorage {
  data = new Map<string, unknown>();
  alarmAt: number | null = null;
  async get(key: string) {
    return this.data.get(key);
  }
  async put(key: string, value: unknown) {
    this.data.set(key, value);
  }
  async delete(keys: string | string[]) {
    for (const key of [keys].flat()) this.data.delete(key);
  }
  async deleteAll() {
    this.data.clear();
    this.alarmAt = null;
  }
  async setAlarm(at: number) {
    this.alarmAt = at;
  }
}

type AppObject = InstanceType<typeof AppContainer> & { alarm(): Promise<void> };

/** Cloudflare's side: one object per name, each with its own container and storage. */
function cloudflare(version = "v1") {
  const objects = new Map<string, { object: AppObject; container: FakeContainer; storage: FakeStorage }>();
  let made = 0;
  const newVersion = (id: string): { id: string; timestamp?: string } => ({
    id,
    timestamp: new Date(Date.UTC(2026, 11, 30, 0, made++)).toISOString(),
  });
  const env = {
    VERSION: newVersion(version),
    JURISDICTION: "eu",
    CRON_SECRET: "s3cret",
    STRIPE_SECRET_KEY: "sk",
    APP: {
      jurisdiction: vi.fn(() => env.APP),
      idFromName: (name: string) => ({ name, equals: (other: { name: string }) => other.name === name }),
      get: (id: { name: string }) => at(id.name).object,
    },
  };
  function at(name: string) {
    let entry = objects.get(name);
    if (!entry) {
      const container = new FakeContainer();
      const storage = new FakeStorage();
      const ctx = {
        id: env.APP.idFromName(name),
        container,
        storage,
        waitUntil: () => {},
        blockConcurrencyWhile: (run: () => unknown) => run(),
      };
      entry = { object: new AppContainer(ctx, env) as unknown as AppObject, container, storage };
      objects.set(name, entry);
    }
    return entry;
  }
  return { env, at, deploy: (id: string) => void (env.VERSION = newVersion(id)) };
}

const visit = (cf: ReturnType<typeof cloudflare>, url: string, init?: RequestInit) =>
  worker.fetch(new Request(url, init), cf.env, { waitUntil: () => {} });

let cached: Map<string, Response>;
beforeEach(() => {
  cached = new Map();
  vi.stubGlobal("caches", {
    default: {
      match: async (request: Request) => cached.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => void cached.set(request.url, response),
    },
  });
  for (const level of ["log", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what the app is told about a request", () => {
  const asApp = (headers: Record<string, string>, url = "https://app.altorank.co/check/a.com?x=1&y=%20") =>
    forApp(new Request(url, { headers }), new URL(url));

  it("names the caller by Cloudflare's word only", () => {
    const seen = asApp({
      "cf-connecting-ip": "203.0.113.7",
      "x-real-ip": "10.0.0.1",
      "x-forwarded-for": "10.0.0.2, 10.0.0.3",
      "x-vercel-forwarded-for": "10.0.0.4",
      "x-forwarded-host": "evil.example",
      forwarded: "for=10.0.0.5",
    });
    expect(seen.headers.get("x-real-ip")).toBe("203.0.113.7");
    expect(seen.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(seen.headers.get("x-forwarded-host")).toBe("app.altorank.co");
    expect(seen.headers.get("x-vercel-forwarded-for")).toBeNull();
    expect(seen.headers.get("forwarded")).toBeNull();
  });

  it("leaves the caller unknown rather than believe the client", () => {
    const seen = asApp({ "x-real-ip": "10.0.0.1", "x-forwarded-for": "10.0.0.2" });
    expect(seen.headers.get("x-real-ip")).toBeNull();
    expect(seen.headers.get("x-forwarded-for")).toBeNull();
  });

  it("counts an IPv6 visitor by network, as they can change the rest at will", () => {
    expect(callerNetwork("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::");
    expect(callerNetwork("2001:db8:1:2:aaaa::6")).toBe("2001:db8:1:2::");
    expect(callerNetwork("2001:db8::6")).toBe("2001:db8:0:0::");
    expect(callerNetwork("::1")).toBe("0:0:0:0::");
    expect(callerNetwork("203.0.113.7")).toBe("203.0.113.7");
    expect(asApp({ "cf-connecting-ip": "2001:db8:1:2::9" }).headers.get("x-real-ip")).toBe("2001:db8:1:2::");
  });

  it("brings who is signed in, except for what everybody gets alike", () => {
    const cookie = "session=1";
    expect(asApp({ cookie }).headers.get("cookie")).toBe(cookie);
    expect(asApp({ cookie }, "https://app.altorank.co/.well-known/oauth-authorization-server").headers.get("cookie")).toBeNull();
  });

  it("says https, keeps path and query, and does not follow redirects itself", () => {
    const seen = asApp({});
    expect(seen.headers.get("x-forwarded-proto")).toBe("https");
    expect(seen.url).toBe("http://app.altorank.co/check/a.com?x=1&y=%20");
    expect(seen.redirect).toBe("manual");
  });
});

describe("what a visitor gets back", () => {
  const url = new URL("https://app.altorank.co/callback");
  const redirect = (location: string) =>
    forVisitor(new Response(null, { status: 307, headers: { location } }), url).headers.get("location");

  it("lets a GET through that brings a body or the length of none, as some API clients do", () => {
    const url = "https://app.altorank.co/api/agent/v1/auth/whoami";
    for (const method of ["GET", "HEAD"]) {
      const request = new Request(url, { method, headers: { "content-length": "2", authorization: "Bearer key" } });
      Object.defineProperty(request, "body", { value: new Blob(["{}"]).stream() });
      const passed = forApp(request, new URL(url));
      expect(passed.method).toBe(method);
      expect(passed.body).toBeNull();
      // Announced and not sent, it would be read from the next request on the connection.
      expect(passed.headers.has("content-length")).toBe(false);
      expect(passed.headers.get("authorization")).toBe("Bearer key");
    }
  });

  it("turns the app's own address into the public one", () => {
    expect(redirect("https://0.0.0.0:3000/articles?status=review")).toBe(
      "https://app.altorank.co/articles?status=review",
    );
    expect(redirect("http://localhost:3000/connect?error=x")).toBe("https://app.altorank.co/connect?error=x");
    expect(redirect("https://0.0.0.0:3000")).toBe("https://app.altorank.co");
  });

  it("leaves every other address alone", () => {
    for (const other of [
      "/signin",
      "https://altorank.co/pricing",
      "https://0.0.0.0:30001/x",
      "https://accounts.google.com/o?redirect_uri=https://0.0.0.0:3000/x",
    ]) {
      expect(redirect(other)).toBe(other);
    }
  });

  it("keeps every cookie and adds HSTS", () => {
    const answer = new Response("hi", { status: 201 });
    answer.headers.append("set-cookie", "a=1");
    answer.headers.append("set-cookie", "b=2");
    const out = forVisitor(answer, url);
    expect(out.status).toBe(201);
    expect(out.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(out.headers.get("strict-transport-security")).toBe("max-age=63072000");
  });

  it("passes on what the visitor's browser can unpack, and wants plain files for the cache", () => {
    const from = (path: string, own: string | null, accepted?: string) => {
      const request = new Request(`https://app.altorank.co${path}`, { headers: own ? { "accept-encoding": own } : {} });
      if (accepted !== undefined) Object.assign(request, { cf: { clientAcceptEncoding: accepted } });
      return forApp(request, new URL(request.url)).headers.get("accept-encoding");
    };
    expect(from("/signin", "br, gzip", "gzip, deflate")).toBe("gzip, deflate");
    expect(from("/signin", "br, gzip", "")).toBeNull();
    expect(from("/signin", "gzip")).toBe("gzip");
    expect(from("/_next/static/a.js", "br, gzip", "gzip")).toBe("identity");
  });

  it("asks Cloudflare not to rewrite pages, and leaves other files' caching alone", () => {
    const html = new Response("<p>a@b.co</p>", {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
    });
    expect(forVisitor(html, url).headers.get("cache-control")).toBe("private, no-store, no-transform");
    const script = new Response("1", { headers: { "content-type": "text/javascript", "cache-control": "max-age=1" } });
    expect(forVisitor(script, url).headers.get("cache-control")).toBe("max-age=1");
  });

  it("sends plain http to https before the app sees it", async () => {
    const cf = cloudflare();
    const res = await visit(cf, "http://app.altorank.co/signin?a=1");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://app.altorank.co/signin?a=1");
    expect(cf.at("v1").container.started).toHaveLength(0);
  });
});

describe("the container", () => {
  it("starts with the settings, in the EU, and answers the visitor who started it", async () => {
    const cf = cloudflare();
    const res = await visit(cf, "https://app.altorank.co/dashboard");
    expect(await res.text()).toBe("ok");
    const { container } = cf.at("v1");
    expect(container.started).toEqual([
      {
        image: "registry/app@sha256:1",
        entrypoint: expect.any(Array),
        instance: "basic",
        enableInternet: true,
        env: { JURISDICTION: "eu", CRON_SECRET: "s3cret", STRIPE_SECRET_KEY: "sk" },
      },
    ]);
    expect(container.idle.length).toBeGreaterThan(0);
    expect(cf.at("v1").storage.alarmAt).toBeGreaterThan(Date.now());
    expect(cf.env.APP.jurisdiction).toHaveBeenCalledWith("eu");
  });

  it("takes the size from the settings", async () => {
    const cf = cloudflare();
    const size = { vcpu: 1, memoryMib: 1024, diskMb: 4000 };
    Object.assign(cf.env, { CONTAINER_SIZE: size });
    await visit(cf, "https://app.altorank.co/");
    expect(cf.at("v1").container.started[0].instance).toEqual(size);
  });

  it("hands over text values only, not the Worker's own bindings", () => {
    expect(appSettings({ A: "1", APP: {}, VERSION: { id: "x" }, N: 3 })).toEqual({ A: "1" });
  });

  it("is started once for visitors who arrive together", async () => {
    const cf = cloudflare();
    await Promise.all(["/a", "/b", "/c"].map((p) => visit(cf, `https://app.altorank.co${p}`)));
    expect(cf.at("v1").container.started).toHaveLength(1);
    expect(cf.at("v1").container.asked).toHaveLength(3);
  });

  it("is started again when it has died, and a page load does not notice", async () => {
    const cf = cloudflare();
    await visit(cf, "https://app.altorank.co/a");
    cf.at("v1").container.exit();
    const res = await visit(cf, "https://app.altorank.co/b");
    expect(res.status).toBe(200);
    expect(cf.at("v1").container.started).toHaveLength(2);
  });

  it("answers 503 with a wait time while the app cannot be reached", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    cf.at("v1").container.behave = () => {
      throw new Error("connection refused");
    };
    const page = visit(cf, "https://app.altorank.co/", { headers: { accept: "text/html" } });
    const call = visit(cf, "https://app.altorank.co/api/webhooks/stripe", { method: "POST", body: "{}" });
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    for (const res of [await page, await call]) {
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("10");
    }
    expect((await page).headers.get("content-type")).toContain("text/html");
    expect((await call).headers.get("content-type")).toContain("application/json");
  });

  it("keeps a visitor waiting 25 seconds at most, and a job for the whole start", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { container } = cf.at("v1");
    container.behave = () => {
      if (Date.now() < ready) throw new Error("connection refused");
      return new Response("ok");
    };
    const ready = Date.now() + 40_000;
    const page = visit(cf, "https://app.altorank.co/");
    const job = worker.scheduled({ cron: "0 9 * * *" }, cf.env);
    await vi.advanceTimersByTimeAsync(26_000);
    expect((await page).status).toBe(503);
    expect(container.asked).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(20_000);
    await job;
    expect(container.asked.map((r) => new URL(r.url).pathname)).toEqual(["/api/cron/publish"]);
    expect(container.started).toHaveLength(1);
  });

  it("is asked once whether it is ready, however many visitors wait for that", async () => {
    const cf = cloudflare();
    let ready = () => {};
    const checks: Response[] = [];
    cf.at("v1").container.behave = async (request) => {
      const answer = new Response("ok");
      if (!request.url.endsWith("/signin")) return answer;
      checks.push(answer);
      await new Promise<void>((resolve) => (ready = resolve));
      return answer;
    };
    const first = visit(cf, "https://app.altorank.co/a");
    await vi.waitFor(() => expect(checks).toHaveLength(1));
    const second = visit(cf, "https://app.altorank.co/b");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checks).toHaveLength(1);
    ready();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    // An answer that is not read to the end can break the next request.
    expect(checks[0].bodyUsed).toBe(true);
  });

  it("is not ready while the app answers with an error", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const ready = Date.now() + 5_000;
    cf.at("v1").container.behave = () => new Response("", { status: Date.now() < ready ? 500 : 200 });
    const page = visit(cf, "https://app.altorank.co/");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(cf.at("v1").container.asked).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await page).status).toBe(200);
  });

  it("dies under a page load, which is then repeated, or under a job, which is not", async () => {
    const cf = cloudflare();
    const { container } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    let deadly = true;
    container.behave = (request) => {
      if (deadly && !request.url.endsWith("/signin")) {
        deadly = false;
        container.exit();
        throw new Error("connection lost");
      }
      return new Response("ok");
    };
    expect((await visit(cf, "https://app.altorank.co/b")).status).toBe(200);
    expect(container.asked.map((r) => new URL(r.url).pathname)).toEqual(["/a", "/b", "/b"]);

    deadly = true;
    await expect(worker.scheduled({ cron: "0 7 * * *" }, cf.env)).rejects.toThrow("connection lost");
    expect(container.asked.map((r) => new URL(r.url).pathname).slice(3)).toEqual(["/api/cron/generate"]);
    expect(console.error).toHaveBeenLastCalledWith("cron /api/cron/generate -> no answer: connection lost");
  });

  it("is replaced after five minutes without an answer, not before", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { object, container, storage } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    container.behave = () => {
      if (container.started.length === 1) hangs();
      return new Response("ok");
    };
    for (let minute = 0; minute < 5; minute++) {
      await object.alarm();
      expect(storage.alarmAt).toBe(Date.now() + MINUTE);
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(container.destroyed).toEqual([]);
    await object.alarm();
    expect(container.destroyed).toEqual(["no answer"]);
    expect(container.started).toHaveLength(2);
  });

  it("is given the five minutes anew after every answer", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { object, container } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    let silent = false;
    container.behave = () => {
      if (silent) hangs();
      return new Response("ok");
    };
    for (const state of [true, true, true, true, false, true, true, true, true]) {
      silent = state;
      await object.alarm();
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(container.destroyed).toEqual([]);
  });

  it("is replaced at the second check when Cloudflare has told it to stop and a job keeps it going", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { object, container } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    container.behave = () => {
      if (container.started.length === 1) throw new Error("connection refused");
      return new Response("ok");
    };
    await object.alarm();
    expect(container.destroyed).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await object.alarm();
    expect(container.destroyed).toEqual(["no answer"]);
    expect((await visit(cf, "https://app.altorank.co/b")).status).toBe(200);
  });

  it("has the five minutes too when it takes long to start, though it refuses until then", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { object, container } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    container.exit();
    container.behave = () => {
      throw new Error("connection refused");
    };
    void visit(cf, "https://app.altorank.co/b");
    for (let minute = 0; minute < 5; minute++) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      await object.alarm();
    }
    expect(container.destroyed).toEqual([]);
    expect(container.started).toHaveLength(2);
  });

  it("is brought back by the check when its host went away", async () => {
    const cf = cloudflare();
    await visit(cf, "https://app.altorank.co/a");
    cf.at("v1").container.exit();
    await cf.at("v1").object.alarm();
    expect(cf.at("v1").container.running).toBe(true);
  });
});

describe("a new version", () => {
  it("takes over only once it answers, and the old one then stops by itself", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    cf.at("v1").container.behave = () => new Response("old");
    await visit(cf, "https://app.altorank.co/a");

    cf.deploy("v2");
    let ready = false;
    cf.at("v2").container.behave = () => {
      if (!ready) throw new Error("starting");
      return new Response("new");
    };
    expect(await (await visit(cf, "https://app.altorank.co/b")).text()).toBe("old");
    await cf.at("v1").object.alarm();
    expect(cf.at("v1").container.signals).toEqual([]);

    ready = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await visit(cf, "https://app.altorank.co/c")).text()).toBe("new");
    expect(cf.at("v2").container.started).toHaveLength(1);

    await cf.at("v1").object.alarm();
    expect(cf.at("v1").container.signals).toEqual([15]);
    expect(cf.at("v1").container.running).toBe(true);
    expect(cf.at("v1").storage.alarmAt).toBe(Date.now() + MINUTE);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await cf.at("v1").object.alarm();
    expect(cf.at("v1").container.running).toBe(false);
    expect(cf.at("v1").storage.alarmAt).toBeNull();

    await cf.at("v2").object.alarm();
    expect(cf.at("v2").container.signals).toEqual([]);
    expect(cf.at("v2").container.running).toBe(true);
  });

  it("does not send visitors to a container that was told to stop", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    cf.at("v1").container.behave = () => new Response("old");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    cf.at("v2").container.behave = () => new Response("new");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    await cf.at("v1").object.alarm();
    cf.at("v2").container.exit();
    await vi.advanceTimersByTimeAsync(0);
    expect(await (await visit(cf, "https://app.altorank.co/c")).text()).toBe("new");
    expect(cf.at("v2").container.started).toHaveLength(2);
  });

  it("that never answers leaves the old one in place", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    cf.at("v2").container.behave = () => {
      throw new Error("broken");
    };
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await cf.at("v1").object.alarm();
    const res = await visit(cf, "https://app.altorank.co/c");
    expect(res.status).toBe(200);
    expect(cf.at("v1").container.asked).toHaveLength(3);
    expect(cf.at("v1").container.signals).toEqual([]);
  });

  it("that follows a broken one falls back on the last one that answered", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    cf.at("v1").container.behave = () => new Response("good");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    cf.at("v2").container.behave = () => {
      throw new Error("broken");
    };
    expect(await (await visit(cf, "https://app.altorank.co/b")).text()).toBe("good");

    cf.deploy("v3");
    let ready = false;
    cf.at("v3").container.behave = () => {
      if (!ready) throw new Error("starting");
      return new Response("fixed");
    };
    expect(await (await visit(cf, "https://app.altorank.co/c")).text()).toBe("good");
    await cf.at("v1").object.alarm();
    expect(cf.at("v1").container.signals).toEqual([]);

    ready = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await visit(cf, "https://app.altorank.co/d")).text()).toBe("fixed");
    for (const old of ["v1", "v2"]) {
      await cf.at(old).object.alarm();
      expect(cf.at(old).container.signals).toEqual([15]);
    }
  });

  it("falls back on the version that was taken back, not on the one it replaced", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    cf.at("v1").container.behave = () => new Response("one");
    cf.at("v2").container.behave = () => new Response("two");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    await cf.at("v1").object.alarm();
    cf.at("v1").container.exit();
    cf.deploy("v1");
    await visit(cf, "https://app.altorank.co/c");
    await vi.advanceTimersByTimeAsync(1000);
    await cf.at("v2").object.alarm();
    expect(cf.at("v2").container.signals).toEqual([15]);

    cf.deploy("v3");
    cf.at("v3").container.behave = () => {
      throw new Error("starting");
    };
    expect(await (await visit(cf, "https://app.altorank.co/d")).text()).toBe("one");
  });

  it("is served by the old container while its own object still runs the old code", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    cf.at("v1").container.behave = () => new Response("old");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    const { object, container } = cf.at("v2");
    container.behave = () => new Response("new");
    const code = object as unknown as { env: typeof cf.env };
    code.env = { ...cf.env, VERSION: { id: "v1" } };
    expect(await (await visit(cf, "https://app.altorank.co/b")).text()).toBe("old");
    expect(container.started).toHaveLength(0);

    code.env = cf.env;
    await visit(cf, "https://app.altorank.co/c");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await visit(cf, "https://app.altorank.co/d")).text()).toBe("new");
  });

  it("also gets the visitors of a server that has not heard of it yet", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    const late = { ...cf.env, VERSION: { id: "v1" } };
    cf.deploy("v2");
    cf.at("v2").container.behave = () => new Response("new");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    await cf.at("v1").object.alarm();
    cf.at("v1").container.exit();
    const res = await worker.fetch(new Request("https://app.altorank.co/c"), late, { waitUntil: () => {} });
    expect(await res.text()).toBe("new");
    expect(cf.at("v1").container.started).toHaveLength(1);
  });

  it("keeps the checks going when one of them fails", async () => {
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    const { object, storage } = cf.at("v1");
    storage.alarmAt = null;
    vi.spyOn(cf.at("versions").object, "versions").mockRejectedValue(new Error("unreachable"));
    await expect(object.alarm()).rejects.toThrow("unreachable");
    expect(storage.alarmAt).toBeGreaterThan(Date.now());
  });

  it("leaves the old container its time when a visitor still reaches the old code", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    const late = { ...cf.env, VERSION: { id: "v1" } };
    cf.deploy("v2");
    cf.at("v2").container.behave = () => new Response("new");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    const { object, container, storage } = cf.at("v1");
    await object.alarm();
    const stopsAt = Date.now() + MINUTE;
    expect(storage.alarmAt).toBe(stopsAt);

    container.behave = () => {
      throw new Error("no new connections");
    };
    (object as unknown as { env: typeof cf.env }).env = late;
    await vi.advanceTimersByTimeAsync(5000);
    const res = await worker.fetch(new Request("https://app.altorank.co/c"), late, { waitUntil: () => {} });
    expect(await res.text()).toBe("new");
    expect(storage.alarmAt).toBe(stopsAt);
    expect(container.destroyed).toEqual([]);
  });

  it("that is broken and taken back starts nothing in its place", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    const broken = cf.at("v2");
    broken.container.behave = () => {
      throw new Error("broken");
    };
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    broken.container.exit();
    const starts = broken.container.started.length;

    cf.deploy("v1");
    broken.container.behave = () => new Response("the old image in the wrong place");
    await broken.object.alarm();
    await cf.at("v1").object.alarm();
    expect(broken.container.started.length).toBe(starts);
    expect(broken.storage.alarmAt).toBeNull();
    expect(cf.at("v1").container.signals).toEqual([]);
  });

  it("remembers which version can serve while the live one starts", async () => {
    const { object } = cloudflare().at("versions");
    expect(await object.goLive("v1")).toBeNull();
    await object.answered("v1");
    expect(await object.goLive("v2")).toBe("v1");
    // Taken back before v2 ever answered.
    expect(await object.goLive("v1")).toBe("v2");
    expect(await object.goLive("v1")).toBe("v2");
    await object.answered("v1");
    expect(await object.goLive("v1")).toBeNull();
    expect(await object.goLive("v3")).toBe("v1");
  });

  it("is waited for when nobody can say which one was there before", async () => {
    const cf = cloudflare("v1");
    vi.spyOn(cf.at("versions").object, "goLive").mockRejectedValue(new Error("unreachable"));
    expect((await visit(cf, "https://app.altorank.co/a")).status).toBe(200);
  });

  it("that is taken back is checked again after its unfinished job was ended", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    const { object, container, storage } = cf.at("v1");
    await object.alarm();
    container.behave = () => {
      if (container.started.length === 1) throw new Error("no new connections");
      return new Response("back");
    };
    cf.deploy("v1");
    await visit(cf, "https://app.altorank.co/c");
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await object.alarm();
    expect(container.destroyed).toEqual(["a newer version is live"]);
    await visit(cf, "https://app.altorank.co/d");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await visit(cf, "https://app.altorank.co/e")).text()).toBe("back");
    expect(storage.alarmAt).toBeGreaterThan(Date.now());
  });

  it("can be taken back while the old one is still stopping", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    cf.at("v2").container.behave = () => new Response("new");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    const old = cf.at("v1").container;
    old.behave = () => {
      if (old.started.length === 1 && old.signals.length) throw new Error("no new connections");
      return new Response("old");
    };
    await cf.at("v1").object.alarm();
    expect(old.signals).toEqual([15]);

    cf.deploy("v1");
    expect(await (await visit(cf, "https://app.altorank.co/c")).text()).toBe("new");
    old.exit();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await visit(cf, "https://app.altorank.co/d")).text()).toBe("old");
    expect(old.started).toHaveLength(2);
    await cf.at("v1").object.alarm();
    expect(old.running).toBe(true);
  });
});

describe("what the app prints", () => {
  const lines = (level: "log" | "error") => vi.mocked(console[level]).mock.calls.map(([line]) => line as string);

  async function running() {
    const cf = cloudflare();
    await visit(cf, "https://app.altorank.co/");
    return { ...cf.at("v1"), cf };
  }

  it("goes to files, since Cloudflare does not keep it, and node stays the process that is told to stop", async () => {
    const { container } = await running();
    const [shell, flag, command] = container.started[0].entrypoint as string[];
    expect([shell, flag]).toEqual(["sh", "-c"]);
    expect(command).toMatch(/^exec node apps\/web\/server\.js /);
    // The same file as the image starts by itself (docker/Dockerfile).
    const dockerfile = readFileSync(path.join(__dirname, "../../../../docker/Dockerfile"), "utf8");
    expect(dockerfile).toContain('CMD ["node", "apps/web/server.js"]');
  });

  it("is in the log within a minute, errors as errors, and only once", async () => {
    const { object, container } = await running();
    container.printed = { stdout: "Ready in 86ms\n", stderr: " ⨯ Error: no such row\n    at get (page.js:1:2) {\n  digest: '1'\n}\n" };
    await object.alarm();
    await object.alarm();
    expect(lines("log").filter((line) => line.startsWith("app: "))).toEqual(["app: Ready in 86ms"]);
    expect(lines("error").filter((line) => line.startsWith("app: "))).toEqual([
      "app:  ⨯ Error: no such row\n    at get (page.js:1:2) {\n  digest: '1'\n}",
    ]);
  });

  it("is read once more before a container is ended", async () => {
    const { object, container, storage, cf } = await running();
    await storage.put("retired", Date.now() - 15 * MINUTE);
    container.printed.stderr = "the last words\n";
    await object.alarm();
    expect(container.destroyed).toHaveLength(1);
    expect(lines("error")).toContain("app: the last words");
    expect(cf.at("v1").storage.data.size).toBe(0);
  });

  it("keeps coming while a replaced container finishes its jobs", async () => {
    vi.useFakeTimers();
    const cf = cloudflare("v1");
    await visit(cf, "https://app.altorank.co/a");
    cf.deploy("v2");
    await visit(cf, "https://app.altorank.co/b");
    await vi.advanceTimersByTimeAsync(1000);
    const { object, container, storage } = cf.at("v1");
    await object.alarm();
    expect(container.signals).toEqual([15]);
    container.printed.stderr = "the job failed\n";
    // Cloudflare runs the alarm when it is due; the container exits by itself in minute 3.
    for (let minute = 1; minute <= 20 && storage.alarmAt !== null; minute++) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      if (minute === 3) {
        container.printed.stderr = "";
        container.exit();
        await vi.advanceTimersByTimeAsync(0);
      }
      if (storage.alarmAt !== null && storage.alarmAt <= Date.now()) await object.alarm();
    }
    expect(lines("error")).toContain("app: the job failed");
    expect(container.destroyed).toEqual([]);
    expect(storage.data.size).toBe(0);
  });

  it("never holds up the checks, whether reading fails or hangs", async () => {
    const { object, container, storage } = await running();
    container.exec = async () => {
      throw new Error("no exec here");
    };
    storage.alarmAt = null;
    await object.alarm();
    expect(storage.alarmAt).not.toBeNull();
    expect(lines("error").join()).toContain("no exec here");

    vi.useFakeTimers();
    container.exec = () => new Promise(() => {});
    storage.data.set("silentSince", 1);
    const check = object.alarm();
    await vi.advanceTimersByTimeAsync(MINUTE);
    await check;
    expect(storage.data.has("silentSince")).toBe(false);
  });

  it("keeps a message together and mail addresses out", () => {
    const entries = logEntries(
      new TextEncoder().encode("mail to jane.doe+x@shop.example failed\n\nTypeError: x\n    at a.js:1\nnext one").buffer,
    );
    expect(entries).toEqual(["mail to <address> failed", "TypeError: x\n    at a.js:1", "next one"]);
    // A long line without a space is no work for the search.
    const start = Date.now();
    logEntries(new TextEncoder().encode("a".repeat(60_000)).buffer);
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("a request that is too large", () => {
  it("is refused before the app holds it in memory", async () => {
    const cf = cloudflare();
    const send = (bytes: number) =>
      visit(cf, "https://app.altorank.co/api/webhooks/x", { method: "POST", body: "x", headers: { "content-length": `${bytes}` } });
    expect((await send(4.5 * 1024 * 1024)).status).toBe(200);
    expect((await send(4.5 * 1024 * 1024 + 1)).status).toBe(413);
    expect(cf.at("v1").container.asked).toHaveLength(1);
  });

  it("is counted on the way when it does not say how large it is", async () => {
    const chunks = (n: number) => {
      let sent = 0;
      return new ReadableStream<Uint8Array>({
        pull: (c) => (sent++ < n ? c.enqueue(new Uint8Array(1024 * 1024)) : c.close()),
      });
    };
    expect((await new Response(counted(chunks(4))).arrayBuffer()).byteLength).toBe(4 * 1024 * 1024);
    await expect(new Response(counted(chunks(5))).arrayBuffer()).rejects.toThrow("too large");

    const cf = cloudflare();
    cf.at("v1").container.behave = async (request) => new Response(`${(await request.arrayBuffer()).byteLength}`);
    const send = (n: number) =>
      visit(cf, "https://app.altorank.co/api/webhooks/x", { method: "POST", body: chunks(n), duplex: "half" } as RequestInit);
    expect(await (await send(4)).text()).toBe(`${4 * 1024 * 1024}`);
    expect((await send(5)).status).toBe(503);
  });

  it("is not a normal one, whose body arrives as it was sent", async () => {
    const cf = cloudflare();
    const body = '{"id": "evt_1",  "text": "caffè"}\n';
    await visit(cf, "https://app.altorank.co/api/webhooks/stripe", { method: "POST", body });
    expect(await cf.at("v1").container.asked[0].text()).toBe(body);
  });
});

describe("an assistant that calls /api/mcp", () => {
  const mcp = "https://app.altorank.co/api/mcp";

  it("hears without a key what the app would say, and the app is not asked", { timeout: 60_000 }, async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.altorank.co");
    const app = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const cf = cloudflare();
    for (const method of ["GET", "POST", "DELETE"] as const) {
      for (const authorization of [undefined, "", "Bearer", "Bearer  ", "Basic eDp5", "altorank_live_x"]) {
        const headers = new Headers(authorization === undefined ? {} : { authorization });
        const theirs = await app[method](new NextRequest(mcp, { method, headers }));
        const ours = await visit(cf, mcp, { method, headers });
        expect([method, authorization, ours.status, await ours.text()]).toEqual([method, authorization, 401, await theirs.text()]);
        expect(Object.fromEntries(ours.headers)).toEqual({
          ...Object.fromEntries(theirs.headers),
          "strict-transport-security": "max-age=63072000",
        });
      }
    }
    expect((await visit(cf, mcp, { method: "HEAD" })).status).toBe(401);
    expect(cf.at("v1").container.started).toHaveLength(0);
  });

  it("gets its answer from the app when it brings a key, whatever that is worth", async () => {
    const cf = cloudflare();
    const { container } = cf.at("v1");
    for (const authorization of ["Bearer key", "bearer  key", "BEARER key"]) {
      expect((await visit(cf, mcp, { method: "POST", headers: { authorization } })).status).toBe(200);
      expect(container.asked.at(-1)!.headers.get("authorization")).toBe(authorization);
    }
    expect((await visit(cf, mcp, { method: "OPTIONS" })).status).toBe(200);
    expect((await visit(cf, "https://app.altorank.co/api/agent/v1/auth/whoami")).status).toBe(200);
    expect(container.asked).toHaveLength(5);
  });

  it("gets from Cloudflare's cache the document that says where to sign in", async () => {
    const cf = cloudflare();
    cf.at("v1").container.behave = (request) => Response.json({ encoding: request.headers.get("accept-encoding") });
    for (const accepted of ["gzip", "br"]) {
      const res = await visit(cf, "https://app.altorank.co/.well-known/oauth-protected-resource/api/mcp", {
        headers: { "accept-encoding": accepted },
      });
      expect(await res.json()).toEqual({ encoding: "identity" });
    }
    expect(cf.at("v1").container.asked).toHaveLength(1);
  });

  it("gets nobody's session with it", async () => {
    const cf = cloudflare();
    // The app renews a session that has run out at any address (lib/supabase/middleware.ts).
    cf.at("v1").container.behave = (request) =>
      Response.json({}, { headers: request.headers.has("cookie") ? { "set-cookie": "session=new" } : {} });
    const document = "https://app.altorank.co/.well-known/oauth-authorization-server";
    await visit(cf, document, { headers: { cookie: "session=old" } });
    expect((await visit(cf, document)).headers.get("set-cookie")).toBeNull();
  });
});

describe("files with a hash in their name", () => {
  const file = "https://app.altorank.co/_next/static/chunks/abc123.js";

  it("come from Cloudflare's cache the second time", async () => {
    const cf = cloudflare();
    await visit(cf, file);
    await visit(cf, file);
    expect(cf.at("v1").container.asked).toHaveLength(1);
  });

  it("are not kept when they are missing, and pages never are", async () => {
    const cf = cloudflare();
    cf.at("v1").container.behave = (request) =>
      new Response("", { status: request.url.includes("/_next/static/") ? 404 : 200 });
    await visit(cf, file);
    expect((await visit(cf, "https://app.altorank.co/dashboard")).status).toBe(200);
    expect((await visit(cf, "https://app.altorank.co/_next/image?url=x")).status).toBe(200);
    expect(cached.size).toBe(0);
  });
});

describe("the scheduled jobs", () => {
  it("call their route with the secret", async () => {
    const cf = cloudflare();
    await worker.scheduled({ cron: "0 7 * * *" }, cf.env);
    const [asked] = cf.at("v1").container.asked;
    expect(new URL(asked.url).pathname).toBe("/api/cron/generate");
    expect(asked.headers.get("x-cron-secret")).toBe("s3cret");
    expect(console.log).toHaveBeenLastCalledWith("cron /api/cron/generate -> 200 ok");
  });

  it("leave an error in the log when their route refuses or fails", async () => {
    const cf = cloudflare();
    cf.at("v1").container.behave = (request) =>
      request.url.endsWith("/signin") ? new Response("ok") : Response.json({ error: "no database" }, { status: 500 });
    await worker.scheduled({ cron: "0 7 * * *" }, cf.env);
    expect(console.error).toHaveBeenLastCalledWith('cron /api/cron/generate -> 500 {"error":"no database"}');
  });

  it("do nothing without a route or a secret, and say so", async () => {
    const cf = cloudflare();
    await worker.scheduled({ cron: "1 1 * * *" }, cf.env);
    await worker.scheduled({ cron: "0 7 * * *" }, { ...cf.env, CRON_SECRET: "" });
    expect(cf.at("v1").container.started).toHaveLength(0);
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});

describe("the alarm", { timeout: 30_000 }, () => {
  let resend: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 30, 3, 13) });
    resend = vi.fn(async () => Response.json({ id: "1" }));
    vi.stubGlobal("fetch", resend);
    // The real one answers from another thread, and the clock of these tests would run on meanwhile.
    vi.spyOn(crypto.subtle, "digest").mockImplementation(
      async (_, data) => new Uint8Array(createHash("sha256").update(data as Uint8Array).digest()).buffer,
    );
  });

  function app(settings: Record<string, string> = {}) {
    const cf = cloudflare();
    Object.assign(cf.env, {
      VERCEL_PROJECT_PRODUCTION_URL: "app.altorank.co",
      RESEND_API_KEY: "re_1",
      RESEND_FROM_EMAIL: "App <app@mail.example>",
      ADMIN_EMAILS: " one@mail.example ,two@mail.example,",
      ...settings,
    });
    return { ...cf, ...cf.at("v1") };
  }
  /** One look and the time it may need, with the object's own check every minute. */
  async function look(cf: ReturnType<typeof app>, minutes = 11) {
    const run = worker.scheduled({ cron: "3-58/5 * * * *" }, cf.env);
    for (let i = 0; i < minutes; i++) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      // Cloudflare repeats a check that fails.
      if (cf.storage.alarmAt && cf.storage.alarmAt <= Date.now()) void cf.object.alarm().catch(() => {});
    }
    await run;
  }
  const mails = () => resend.mock.calls.map(([, init]) => JSON.parse(init.body as string) as { subject: string; text: string });
  const keys = () => resend.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["idempotency-key"]);
  const notFound = () => new Response("Not found", { status: 404 });
  /** Takes every request and never answers. Only the object's own check has a time limit of its own. */
  const stuck = (request: Request) => (request.url.endsWith("/signin") ? hangs() : new Promise<Response>(() => {}));

  it("says once that it is on, and nothing more while the app answers", async () => {
    const cf = app();
    for (let i = 0; i < 3; i++) await look(cf);
    expect(mails().map((mail) => mail.subject)).toEqual(["The alarm for app.altorank.co is on"]);
    expect(cf.container.asked.map((request) => new URL(request.url).pathname)).toEqual(Array(3).fill("/api/health"));
  });

  it("does not wake anybody for an app that hangs and is started again", async () => {
    for (let late = 0; late < 5; late++) {
      const cf = app();
      await look(cf);
      let ready = 0;
      const start = cf.container.start.bind(cf.container);
      // It takes a minute to be ready again, longer than any start seen so far.
      cf.container.start = (options) => {
        start(options);
        ready = Date.now() + MINUTE;
      };
      cf.container.behave = (request) => (ready && Date.now() >= ready ? new Response("ok") : stuck(request));
      for (let i = 0; i < late; i++) {
        await vi.advanceTimersByTimeAsync(MINUTE);
        void cf.object.alarm();
      }
      await look(cf);
      expect(cf.container.destroyed).toEqual(["no answer"]);
    }
    expect(mails().filter((mail) => mail.subject.includes("does not answer"))).toEqual([]);
  });

  it("waits longer than an app that hangs can take to be back", () => {
    const source = readFileSync(path.join(__dirname, "../../../../cloudflare/worker.mjs"), "utf8");
    const ms = (name: string) => {
      const [, n, unit] = source.match(new RegExp(`^const ${name} = (\\d+) \\* (SECOND|MINUTE);$`, "m")) ?? [];
      return Number(n) * (unit === "MINUTE" ? MINUTE : 1000);
    };
    // While visitors ask for it, the checks are START_MS apart: one notices that it hangs, one comes
    // just before STUCK_MS is over, the next one replaces it, and the start takes its time as well.
    expect(ms("AGAIN_MS")).toBeGreaterThan(ms("PING_MS") + ms("STUCK_MS") + 3 * ms("START_MS"));
  });

  it("sends one mail an hour while the app does not answer", async () => {
    const cf = app();
    cf.container.behave = notFound;
    await look(cf); // ends at 3:24
    await look(cf);
    await look(cf);
    await look(cf); // ends at 3:57
    await look(cf);
    // Resend sends the first mail with a key and drops the others.
    expect(keys()).toEqual([...Array(4).fill("down-app.altorank.co-2026-12-30T03-1"), "down-app.altorank.co-2026-12-30T04-1"]);
    const [[url, { headers }]] = resend.mock.calls;
    expect(url).toBe("https://api.resend.com/emails");
    expect(headers).toMatchObject({ authorization: "Bearer re_1", "user-agent": "altorank-app" });
    // A mail service that never answers holds nothing up.
    expect(resend.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(console.error).toHaveBeenCalledWith("alarm: 404 Not found");
    expect(mails()[0]).toMatchObject({
      from: "App <app@mail.example>",
      to: ["one@mail.example", "two@mail.example"],
      subject: "app.altorank.co does not answer",
      text: expect.stringContaining("What came back: 404 Not found\n"),
    });
  });

  it("gives up after half a minute on an app that takes a request and never answers", async () => {
    const cf = app();
    cf.container.behave = (request) => (request.url.endsWith("/signin") ? new Response("ok") : stuck(request));
    await look(cf, 12);
    expect(mails()[0].text).toContain("What came back: no answer in 30 s\n");
  });

  it("says that the app does not start, and not that it will be there in a few seconds", async () => {
    const cf = app();
    cf.container.behave = stuck;
    await look(cf, 12);
    expect(mails()[0].text).toContain("What came back: still starting after 25 s\n");
  });

  it("takes an error without a text for bad news", async () => {
    const cf = app();
    cf.object.fetch = () => Promise.reject(new Error());
    await look(cf);
    expect(mails()[0].text).toContain("What came back: Error\n");
  });

  it("says once when it is over, and is ready for the next time, in the same hour too", async () => {
    const cf = app();
    for (const behave of [notFound, () => new Response("ok"), () => new Response("ok"), notFound]) {
      cf.container.behave = behave;
      await look(cf);
    }
    expect(mails().map((mail) => mail.subject)).toEqual([
      "app.altorank.co does not answer",
      "app.altorank.co answers again",
      "app.altorank.co does not answer",
    ]);
    expect(mails()[1].text).toContain("answers again, and so does its database.");
    // Resend would drop a mail whose key it knows.
    expect(new Set(keys()).size).toBe(3);
  });

  it("tries another key, sender or address at once, and only once", async () => {
    const cf = app();
    for (const change of [{}, { RESEND_API_KEY: "re_2" }, { RESEND_FROM_EMAIL: "App <new@mail.example>" }, { ADMIN_EMAILS: "three@mail.example" }]) {
      Object.assign(cf.env, change);
      await look(cf, 1);
      await look(cf, 1);
    }
    expect(mails().map((mail) => mail.subject)).toEqual(Array(4).fill("The alarm for app.altorank.co is on"));
    expect(new Set(keys()).size).toBe(4);
  });

  it.each([
    ["refuses", async () => Promise.reject(new Error("internal error"))],
    ["never answers", () => new Promise(() => {})],
  ])("needs nothing but the Worker for bad news: its memory %s", async (_, gone) => {
    const cf = app();
    Object.assign(cf.at("versions").object, { versions: gone, told: gone });
    await look(cf, 14);
    expect(resend).not.toHaveBeenCalled();
    cf.container.behave = notFound;
    await look(cf, 14);
    await look(cf, 14);
    expect(mails().map((mail) => mail.subject)).toEqual(Array(2).fill("app.altorank.co does not answer"));
    expect(new Set(keys()).size).toBe(1);
  });

  it("finds its memory again when Cloudflare has restarted that during the wait", async () => {
    const cf = app();
    const { get } = cf.env.APP;
    let restarts = 0;
    cf.env.APP.get = (id) => {
      const object = get(id);
      if (id.name !== "versions") return object;
      // A stub from before fails from then on.
      const mine = restarts;
      const stub = { ...object } as typeof object;
      for (const method of ["versions", "told", "goLive", "answered"] as const) {
        const call = object[method].bind(object) as (...args: unknown[]) => Promise<never>;
        stub[method] = async (...args: unknown[]) => {
          if (mine !== restarts) throw new Error("Durable Object reset.");
          return call(...args);
        };
      }
      return stub;
    };
    cf.container.behave = notFound;
    setTimeout(() => restarts++, 5 * MINUTE);
    await look(cf);
    cf.container.behave = () => new Response("ok");
    await look(cf);
    expect(mails().map((mail) => mail.subject)).toEqual(["app.altorank.co does not answer", "app.altorank.co answers again"]);
  });

  it("does not wait for the first visitor of a new version", async () => {
    const cf = app();
    await look(cf);
    cf.deploy("v2");
    for (const version of ["v1", "v2"]) cf.at(version).container.behave = notFound;
    await look(cf);
    expect(mails().at(-1)?.subject).toBe("app.altorank.co does not answer");
  });

  it("goes on when a late visitor makes the version before the live one again", async () => {
    const cf = app();
    await look(cf);
    const before = cf.env.VERSION;
    cf.deploy("v2");
    await look(cf);
    await cf.at("versions").object.goLive("v1", before.timestamp);
    cf.at("v2").container.behave = notFound;
    await look(cf);
    expect(mails().at(-1)?.subject).toBe("app.altorank.co does not answer");
  });

  it("ends with its version, rather than start that again after the repair was deployed", async () => {
    const cf = app();
    cf.container.behave = notFound;
    const old = { ...cf.env };
    const run = worker.scheduled({ cron: "3-58/5 * * * *" }, old);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    cf.deploy("v2");
    await visit(cf, "https://app.altorank.co/dashboard");
    await vi.advanceTimersByTimeAsync(1000);
    // The old object still runs its own code. Its container is told to stop, and does.
    (cf.object as unknown as { env: typeof old }).env = old;
    await cf.object.alarm();
    cf.container.exit();
    await cf.object.alarm();
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    await run;
    // Cloudflare can start a run of the version before for a while.
    const late = worker.scheduled({ cron: "3-58/5 * * * *" }, old);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    await late;
    expect(cf.container.started).toHaveLength(1);
    expect(await cf.at("versions").object.versions()).toMatchObject({ live: "v2", good: "v2" });
    expect(resend).not.toHaveBeenCalled();
  });

  it("can follow a commit from before the alarm and go back to it, though that one does not say when it was made", async () => {
    const cf = app();
    const { object } = cf.at("versions");
    await object.goLive("v0");
    await look(cf);
    expect(mails().map((mail) => mail.subject)).toEqual(["The alarm for app.altorank.co is on"]);

    cf.container.behave = notFound;
    const run = worker.scheduled({ cron: "3-58/5 * * * *" }, cf.env);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await object.goLive("v0");
    await object.answered("v0");
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    await run;
    expect(mails()).toHaveLength(1);
    expect(await object.versions()).toMatchObject({ live: "v0", good: "v0" });
  });

  it("leaves in the log what Resend refuses, and tries again at the next look", async () => {
    const cf = app();
    resend.mockResolvedValueOnce(Response.json({ message: "not allowed: one@mail.example" }, { status: 403 }));
    resend.mockRejectedValueOnce(new Error("Network connection lost."));
    // The mail of this hour is out already, with another answer in it.
    resend.mockResolvedValueOnce(Response.json({ name: "invalid_idempotent_request" }, { status: 409 }));
    for (let i = 0; i < 4; i++) await look(cf);
    expect(resend).toHaveBeenCalledTimes(3);
    expect(vi.mocked(console.error).mock.calls.flat()).toEqual([
      'alarm: Resend refused the mail: 403 {"message":"not allowed: <address>"}',
      "alarm: the mail did not leave: Network connection lost.",
    ]);
  });

  it("has only the log, and only for bad news, without a key for Resend or somebody to write to", async () => {
    for (const missing of ["RESEND_API_KEY", "ADMIN_EMAILS"]) {
      const cf = app({ [missing]: "" });
      await look(cf);
      expect(console.error).not.toHaveBeenCalled();
      cf.container.behave = notFound;
      await look(cf);
      expect(console.error).toHaveBeenLastCalledWith("alarm: no mail without RESEND_API_KEY and ADMIN_EMAILS");
      vi.mocked(console.error).mockClear();
    }
    expect(resend).not.toHaveBeenCalled();
  });
});

describe("the deploy", () => {
  const config = readConfig(readFileSync(path.join(__dirname, "../../../../cloudflare/wrangler.jsonc"), "utf8"));
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    NEXT_PUBLIC_APP_URL: "https://app.altorank.co",
    NEXT_PUBLIC_POSTHOG_HOST: "",
    STRIPE_SECRET_KEY: "sk",
  };

  it("compiles only public values into the image, and records the commit", () => {
    const out = withBuildValues(config, env, "abc123");
    expect(out.containers[0].images.base.build_vars).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: "https://db.example",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      NEXT_PUBLIC_APP_URL: "https://app.altorank.co",
    });
    expect(out.vars).toMatchObject({ VERCEL_GIT_COMMIT_SHA: "abc123", VERCEL_PROJECT_PRODUCTION_URL: "app.altorank.co" });
    expect(JSON.stringify(out)).not.toContain('"sk"');
  });

  it("refuses an image for no database or for another address", () => {
    expect(() => withBuildValues(config, { ...env, NEXT_PUBLIC_SUPABASE_URL: " " })).toThrow(
      /NEXT_PUBLIC_SUPABASE_URL/,
    );
    expect(() => withBuildValues(config, { ...env, NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3911" })).toThrow(
      /https:\/\/app\.altorank\.co/,
    );
  });

  it("stops when a secret is missing that the app needs to be paid, to work or to keep promises", () => {
    expect(config.secrets.required).toEqual(
      expect.arrayContaining(["ADMIN_EMAILS", "RESEND_API_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "SUPABASE_SERVICE_ROLE_KEY", "CRON_SECRET", "ENCRYPTION_KEY"]),
    );
    // A name in both places would make every deploy fail.
    expect(config.secrets.required.filter((name: string) => name in config.vars)).toEqual([]);
  });

  it("leaves a replaced container its time before the new code cuts what it has open", () => {
    const source = readFileSync(path.join(__dirname, "../../../../cloudflare/worker.mjs"), "utf8");
    const drain = Number(source.match(/^const DRAIN_MS = (\d+) \* MINUTE;$/m)?.[1]);
    const { mode, max_delay } = config.durable_objects.code_update_strategy;
    expect(mode).toBe("deferred");
    // It is told to stop only when the new one answers, at the next check.
    expect(max_delay / 60).toBeGreaterThanOrEqual(drain + 3);
  });

  it("is a second app on a trial, away from the domain, the jobs and the secrets", () => {
    const trial = withBuildValues(forTrial(config), env);
    expect(trial.name).toBe("altorank-app-try");
    expect(trial.containers[0].name).toBe("altorank-app-try");
    expect(trial.containers[0].class_name).toBe("AppContainer");
    expect(trial.secrets).toBeUndefined();
    expect(config.containers[0].name).toBe("altorank-app");
    expect(trial.routes).toEqual([]);
    expect(trial.triggers.crons).toEqual([]);
    expect(trial.workers_dev).toBe(true);
    expect(config.workers_dev).toBe(false);
  });

  it("offers every build value that the Dockerfile knows", () => {
    const dockerfile = readFileSync(path.join(__dirname, "../../../../docker/Dockerfile"), "utf8");
    const known = [...dockerfile.matchAll(/^ARG (NEXT_PUBLIC_\w+)$/gm)].map((m) => m[1]);
    const used = [...dockerfile.matchAll(/(NEXT_PUBLIC_\w+)=\$(NEXT_PUBLIC_\w+)/g)];
    expect(used.map((m) => m[1]).sort()).toEqual([...known].sort());
    expect(used.every((m) => m[1] === m[2])).toBe(true);
    expect([...REQUIRED, ...OPTIONAL].sort()).toEqual([...known].sort());
  });
});
