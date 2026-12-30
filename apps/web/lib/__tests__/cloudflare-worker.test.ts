// ---------------------------------------------------------------------------
// The Worker in front of the hosted app (/cloudflare/worker.mjs)
// ---------------------------------------------------------------------------
//
// It replaces what Vercel did around the app: who is calling, https, addresses
// in redirects, the jobs, and the change to a new version. None of that is
// visible in the app's own tests, and a fault in it reaches every visitor, so
// this runs the Worker against small stand-ins for Cloudflare's objects.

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

import { forTrial, readConfig, withBuildValues } from "../../../../cloudflare/deploy.mjs";
import worker, {
  AppContainer,
  appSettings,
  callerNetwork,
  forApp,
  forVisitor,
} from "../../../../cloudflare/worker.mjs";

const MINUTE = 60_000;

/** A container that answers as long as it runs, or does what `behave` says. */
class FakeContainer {
  running = false;
  started: Record<string, unknown>[] = [];
  signals: number[] = [];
  destroyed: string[] = [];
  asked: Request[] = [];
  idle: number[] = [];
  images = { base: "registry/app@sha256:1" };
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
  const env = {
    VERSION: { id: version },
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
  return { env, at, deploy: (id: string) => void (env.VERSION = { id }) };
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

  it("is replaced after five minutes without an answer, not before", async () => {
    vi.useFakeTimers();
    const cf = cloudflare();
    const { object, container, storage } = cf.at("v1");
    await visit(cf, "https://app.altorank.co/a");
    container.behave = () => {
      if (container.started.length === 1) throw new Error("no answer");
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
      if (silent) throw new Error("no answer");
      return new Response("ok");
    };
    for (const state of [true, true, true, true, false, true, true, true, true]) {
      silent = state;
      await object.alarm();
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(container.destroyed).toEqual([]);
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
    expect(cf.at("v1").storage.alarmAt).toBe(Date.now() + 15 * MINUTE);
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
  });

  it("do nothing without a route or a secret, and say so", async () => {
    const cf = cloudflare();
    await worker.scheduled({ cron: "1 1 * * *" }, cf.env);
    await worker.scheduled({ cron: "0 7 * * *" }, { ...cf.env, CRON_SECRET: "" });
    expect(cf.at("v1").container.started).toHaveLength(0);
    expect(console.error).toHaveBeenCalledTimes(2);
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
    expect(out.vars.VERCEL_GIT_COMMIT_SHA).toBe("abc123");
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

  it("touches neither the domain nor the jobs on a trial", () => {
    const trial = withBuildValues(forTrial(config), env);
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
    expect(known).toContain("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN");
  });
});
