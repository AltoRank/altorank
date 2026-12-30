// Cloudflare entry point: the app in one container, and this Worker in front.
//
// The container runs the image of docker/Dockerfile unchanged. The Worker
//   - gives the app what Vercel gave it: the caller's address, https, HSTS;
//   - keeps the hashed files under /_next/static in Cloudflare's cache;
//   - starts the scheduled jobs, one Cron Trigger per job;
//   - moves visitors to a new version only once that version answers.
//
// Every version of this Worker has its own Durable Object, and a Durable Object
// owns at most one container. A deploy or a changed secret is a new version, so
// it starts a second container beside the old one. Until the new one answers,
// the old one keeps serving; within a minute after that the old one tells its
// container to stop, which finishes the jobs it has open and exits.
//
// Plain JavaScript on purpose: `next build` type-checks every .ts file it finds
// and has no types for `cloudflare:workers`.

import { DurableObject } from "cloudflare:workers";

/**
 * Every job in apps/web/vercel.json on the same schedule, so that moving the
 * app does not change what runs when. Cloudflare hands over only the expression
 * that fired, so no two jobs may share one. wrangler.jsonc lists the same
 * expressions; lib/__tests__/cron-schedules.test.ts compares all three.
 */
const CRON_ROUTES = {
  "0 9 * * *": "/api/cron/publish",
  "0 2 * * *": "/api/cron/analyze",
  "0 4 * * *": "/api/cron/analytics",
  "0 3 * * *": "/api/cron/serp",
  "20 3 * * *": "/api/cron/serp-collect",
  "0 5 * * *": "/api/cron/exchange",
  "0 7 * * *": "/api/cron/generate",
  "0 6 1 * *": "/api/cron/reports",
  "0 8 * * *": "/api/cron/geo",
  "30 7 * * *": "/api/cron/refresh",
  "0 10 * * *": "/api/cron/site-pages",
  "0 11 * * *": "/api/cron/ops-digest",
  "30 8 * * *": "/api/cron/shopify-billing",
  "30 9 * * *": "/api/cron/trial-guarantee",
};

/** Where the app listens inside the container (PORT in docker/Dockerfile). */
const PORT = 3000;
/**
 * A route handler outside Vercel sees its own address as HOSTNAME:PORT, so a
 * redirect built from `request.url` (every emailed link, the Google consent)
 * points here. Visitors must get the public address instead.
 */
const INTERNAL_ORIGIN = /^https?:\/\/(0\.0\.0\.0|localhost):3000(?=[/?#]|$)/;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Longest wait for a new container to answer its first request. */
const START_MS = 90 * SECOND;
/** A visitor waits this long for it, and then gets a page that reloads itself. */
const PATIENCE_MS = 25 * SECOND;
/** Longest wait for one answer to a health check. */
const PING_MS = 20 * SECOND;
/** How often the live container is checked, and started again if it is gone. */
const CHECK_MS = MINUTE;
/** One process serves everybody: no answer for this long, and it is replaced. */
const STUCK_MS = 5 * MINUTE;
/** Cloudflare stops a container this long after its last request. */
const IDLE_MS = 30 * MINUTE;
/** How long a replaced container may take to finish the jobs it has open. */
const DRAIN_MS = 15 * MINUTE;
const SIGTERM = 15;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** With JURISDICTION "eu" the objects and their containers stay in the EU. */
const space = (env) => (env.JURISDICTION ? env.APP.jurisdiction(env.JURISDICTION) : env.APP);
const idOf = (env, name) => space(env).idFromName(name);
const named = (env, name) => space(env).get(idOf(env, name), { locationHint: "weur" });

const liveVersion = (env) => env.VERSION?.id || "dev";

/** What the app reads from its environment: every variable and secret of the Worker. */
export function appSettings(env) {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === "string"));
}

export class AppContainer extends DurableObject {
  /** True while the container is known to answer. Only in memory: a new object asks once. */
  answering = false;
  starting = null;

  constructor(ctx, env) {
    super(ctx, env);
    this.container = ctx.container;
    if (this.container.running) {
      // An object that restarts (each deploy restarts them all) has no idle
      // limit until it sets one, and Cloudflare would stop the container soon.
      ctx.blockConcurrencyWhile(() => this.container.setInactivityTimeout(IDLE_MS));
      this.watch();
    }
  }

  // ── Requests ───────────────────────────────────────────────────────────────

  async fetch(request) {
    if (!this.answering && (this.starting || !(await this.ping()))) {
      const start = this.start();
      const before = await this.versionBefore();
      if (before && (await before.isServing())) return before.serve(request);
      await (request.headers.has("x-cron-secret") ? start : this.briefly(start));
    }
    return this.serve(request);
  }

  /** The start goes on for the next visitor when this one has waited long enough. */
  briefly(start) {
    const tooLong = sleep(PATIENCE_MS).then(() => {
      throw new Error(`still starting after ${PATIENCE_MS / SECOND} s`);
    });
    return Promise.race([start, tooLong]);
  }

  async serve(request) {
    // A body can be sent only once, so only a request without one is repeated.
    const again = request.method === "GET" || request.method === "HEAD" ? request.clone() : null;
    try {
      return await this.container.getTcpPort(PORT).fetch(request);
    } catch (err) {
      this.answering = false;
      if (!again || this.container.running) throw err;
      await this.start();
      return this.container.getTcpPort(PORT).fetch(again);
    }
  }

  // ── The container ──────────────────────────────────────────────────────────

  /** Resolves once the container answers. Requests that arrive meanwhile share one start. */
  start() {
    if (!this.starting) {
      this.starting = this.startNow().finally(() => {
        this.starting = null;
      });
      // It goes on when nobody waits for it any more.
      this.ctx.waitUntil(this.starting.catch((err) => console.error(`container: ${err.message}`)));
    }
    return this.starting;
  }

  async startNow() {
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    const until = Date.now() + START_MS;
    while (Date.now() < until) {
      if (!this.container.running) {
        await this.ctx.storage.delete(["retired", "silentSince"]);
        this.container.start({
          image: this.container.images.base,
          instance: this.env.CONTAINER_SIZE ?? "basic",
          enableInternet: true,
          env: appSettings(this.env),
        });
        await this.container.setInactivityTimeout(IDLE_MS);
        this.watch();
      }
      if (await this.ping()) {
        console.log(`container: version ${liveVersion(this.env)} answers`);
        return;
      }
      await sleep(250);
    }
    throw new Error(`no answer ${START_MS / SECOND} s after the start`);
  }

  /** Logs the end of the container and notices it at once. */
  watch() {
    this.ctx.waitUntil(
      this.container.monitor().then(
        () => this.ended("exited"),
        (err) => this.ended(`stopped: ${err?.message ?? err}`),
      ),
    );
  }

  ended(how) {
    this.answering = false;
    console.log(`container: ${how}`);
  }

  async ping() {
    if (!this.container.running) return (this.answering = false);
    try {
      const res = await this.container
        .getTcpPort(PORT)
        .fetch("http://localhost:3000/signin", { redirect: "manual", signal: AbortSignal.timeout(PING_MS) });
      // Read to the end: dropping the answer can end the connection under the next request.
      await res.arrayBuffer();
      this.answering = res.status < 500;
    } catch {
      this.answering = false;
    }
    return this.answering;
  }

  // ── Versions ───────────────────────────────────────────────────────────────

  /**
   * The Durable Object of the version that was live before this one, or null.
   * The object named "versions" keeps the pair; it never starts a container.
   */
  async versionBefore() {
    const before = await named(this.env, "versions").goLive(liveVersion(this.env));
    return before ? named(this.env, before) : null;
  }

  /** On the object named "versions": `id` is live from now on. Returns the one before it. */
  async goLive(id) {
    const { live, before } = await this.versions();
    if (live === id) return before;
    await this.ctx.storage.put("versions", { live: id, before: live });
    return live;
  }

  /** On the object named "versions". */
  async versions() {
    return (await this.ctx.storage.get("versions")) ?? { live: null, before: null };
  }

  /** Whether another version is live and answers, so that this one can stop. */
  async isReplaced() {
    const { live } = await named(this.env, "versions").versions();
    if (!live || idOf(this.env, live).equals(this.ctx.id)) return false;
    return named(this.env, live).isServing();
  }

  /** Whether this version's container answers and has not been told to stop. */
  async isServing() {
    return !(await this.ctx.storage.get("retired")) && (await this.ping());
  }

  /**
   * Tells the container to stop. Next.js then takes no new connections, lets
   * open requests and `after()` jobs finish, and exits. The alarm ends it if it
   * has not.
   */
  async retire() {
    await this.ctx.storage.put("retired", Date.now());
    await this.ctx.storage.setAlarm(Date.now() + DRAIN_MS);
    this.answering = false;
    this.container.signal(SIGTERM);
  }

  // ── Every minute ───────────────────────────────────────────────────────────

  async alarm() {
    if (await this.ctx.storage.get("retired")) {
      if (this.container.running) await this.container.destroy("a newer version is live");
      await this.ctx.storage.deleteAll();
      return;
    }
    if (await this.isReplaced()) {
      if (this.container.running) await this.retire();
      return;
    }
    // Before the check, so that a failure in it does not end the checks.
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    if (await this.ping()) {
      await this.ctx.storage.delete("silentSince");
      return;
    }
    if (this.container.running) {
      const since = (await this.ctx.storage.get("silentSince")) ?? Date.now();
      await this.ctx.storage.put("silentSince", since);
      if (Date.now() - since < STUCK_MS) return;
      console.error(`container: no answer for ${STUCK_MS / MINUTE} minutes, replacing it`);
      await this.container.destroy("no answer");
    }
    await this.start();
  }
}

// ── The Worker ───────────────────────────────────────────────────────────────

/**
 * The address that a limit per caller counts. An IPv6 visitor has a whole /64
 * to change addresses in, so only the network part says who is calling.
 */
export function callerNetwork(ip) {
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
  return `${groups.slice(0, 4).join(":")}::`;
}

/** A file whose name holds a hash of its content: a copy of it is never out of date. */
const isHashed = (request, url) => request.method === "GET" && url.pathname.startsWith("/_next/static/");

/** The request as the app expects it: public host, and only our own word for who is calling. */
export function forApp(request, url) {
  const headers = new Headers(request.headers);
  // Cloudflare asks for its own compressions and keeps what the visitor accepts
  // in `cf`. Pages go out as the app compressed them (see forVisitor), so the
  // app has to know. Files for the cache stay plain: every visitor gets a copy.
  const accepted = isHashed(request, url)
    ? "identity"
    : (request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding"));
  if (accepted) headers.set("accept-encoding", accepted);
  else headers.delete("accept-encoding");
  const caller = callerNetwork(request.headers.get("cf-connecting-ip") ?? "");
  for (const name of [...headers.keys()]) {
    if (name.startsWith("x-vercel-") || name.startsWith("x-forwarded-") || name === "forwarded") headers.delete(name);
  }
  headers.delete("x-real-ip");
  if (caller) {
    headers.set("x-real-ip", caller);
    headers.set("x-forwarded-for", caller);
  }
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", isLocal(url) ? url.protocol.slice(0, -1) : "https");
  return new Request(`http://${url.host}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
    signal: request.signal,
  });
}

export function forVisitor(response, url) {
  const out = new Response(response.body, response);
  const location = out.headers.get("location");
  if (location) out.headers.set("location", location.replace(INTERNAL_ORIGIN, url.origin));
  if (!isLocal(url)) out.headers.set("strict-transport-security", "max-age=63072000");
  // Cloudflare's own rewriting (mail addresses, scripts) would leave React with
  // a page that is not the one it rendered.
  if (out.headers.get("content-type")?.startsWith("text/html")) out.headers.append("cache-control", "no-transform");
  return out;
}

const isLocal = (url) => url.hostname === "localhost" || url.hostname === "127.0.0.1";

function unavailable(request, err) {
  console.error(`container: ${request.method} ${new URL(request.url).pathname}: ${err?.message ?? err}`);
  const headers = { "retry-after": "10", "cache-control": "no-store" };
  if (!request.headers.get("accept")?.includes("text/html")) {
    return Response.json({ error: "The app is starting. Try again in a few seconds." }, { status: 503, headers });
  }
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="10"><title>Starting</title><body style="font:16px/1.5 system-ui;margin:20vh auto;max-width:28rem;padding:0 1rem"><p>The app is starting. This page reloads by itself in a few seconds.</p></body></html>`,
    { status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8" } },
  );
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !isLocal(url)) {
      url.protocol = "https:";
      return new Response(null, { status: 308, headers: { location: url.href } });
    }
    // From the cache, an open page still finds its files after a deploy.
    const hashed = isHashed(request, url);
    try {
      const cached = hashed && (await caches.default.match(request));
      if (cached) return cached;
      const answer = forVisitor(await named(env, liveVersion(env)).fetch(forApp(request, url)), url);
      if (hashed && answer.status === 200) ctx.waitUntil(caches.default.put(request, answer.clone()));
      return answer;
    } catch (err) {
      return unavailable(request, err);
    }
  },

  async scheduled(controller, env) {
    const path = CRON_ROUTES[controller.cron];
    if (!path) {
      console.error(`cron: no route for schedule "${controller.cron}"; check wrangler.jsonc against worker.mjs`);
      return;
    }
    if (!env.CRON_SECRET) {
      // The route would answer 401 anyway. Say so where the log is read.
      console.error(`cron: CRON_SECRET is not set; ${path} would reject the call`);
      return;
    }
    const res = await named(env, liveVersion(env)).fetch(
      new Request(`http://localhost:3000${path}`, { headers: { "x-cron-secret": env.CRON_SECRET } }),
    );
    console.log(`cron ${path} -> ${res.status} ${(await res.text()).slice(0, 500)}`);
  },
};

export default worker;
