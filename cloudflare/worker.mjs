// Cloudflare entry point: the app in one container, and this Worker in front.
//
// The container runs the image of docker/Dockerfile unchanged. The Worker
//   - gives the app what Vercel gave it: the caller's address, https, HSTS;
//   - keeps in Cloudflare's cache what is the same for everybody: the hashed files
//     under /_next/static, and the documents that say where an assistant signs in;
//   - tells an assistant without a key where to sign in, so that the app is not
//     asked, however often one comes back;
//   - starts the scheduled jobs, one Cron Trigger per job;
//   - moves visitors to a new version only once that version answers;
//   - sends a mail when the app does not answer and does not mend itself.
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

/**
 * Not a job: the alarm looks whether the app answers. In minutes without a job,
 * because Cloudflare does not document whether it starts two schedules that are
 * due in the same one.
 */
const LOOK = "3-58/5 * * * *";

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
/** Longest wait of the alarm for one answer. */
const LOOK_MS = 30 * SECOND;
/** No answer now and none after this long: a mail. An app that hangs is replaced and back before that. */
const AGAIN_MS = 10 * MINUTE;
/** Cloudflare stops a container this long after its last request. */
const IDLE_MS = 30 * MINUTE;
/** How long a replaced container may take to finish the jobs it has open. */
const DRAIN_MS = 15 * MINUTE;
/** The largest body Vercel let through. The app holds each one in memory. */
const MAX_BODY = 4.5 * 1024 * 1024;
const SIGTERM = 15;

/**
 * Cloudflare stored nothing that this container printed (seen on 2026-12-30),
 * probably because it runs in the EU jurisdiction; no documentation says so. So
 * the app writes to files, and every minute what is new in them goes into this
 * Worker's log.
 */
const START_APP = ["sh", "-c", "exec node apps/web/server.js >>/tmp/app.out 2>>/tmp/app.err"];
/** Prints what was added since the last time, at most the last 60 KB of each file. */
const NEW_LINES = `cd /tmp
new() {
  [ -f app.$1 ] || return 0
  size=$(stat -c %s app.$1)
  sent=$(cat sent.$1 2>/dev/null || echo 0)
  tail -c +$((sent + 1)) app.$1 | head -c $((size - sent)) | tail -c 60000
  if [ $size -gt 100000000 ]; then : >app.$1; size=0; fi
  echo $size >sent.$1
}
new out
new err >&2`;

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
  /** True once this container has answered. Before that a refusal only means that it still starts. */
  wasUp = false;
  /** True while it refuses connections although it was up: told to stop, it only finishes its jobs. */
  closed = false;
  starting = null;
  /** True once the object "versions" knows that this version has answered. */
  noted = false;

  constructor(ctx, env) {
    super(ctx, env);
    this.container = ctx.container;
    if (this.container.running) {
      // An object that restarts (each deploy restarts them all, within minutes)
      // has no idle limit until it sets one, and Cloudflare would stop the
      // container soon.
      ctx.blockConcurrencyWhile(() => this.container.setInactivityTimeout(IDLE_MS));
      this.watch();
    }
  }

  // ── Requests ───────────────────────────────────────────────────────────────

  /**
   * The Worker asks the object of its own version. Right after a deploy that
   * object can still run the code of the version before, or an old one already
   * the new code, and would start the wrong image with the wrong settings. The
   * object of the version it runs has the right container.
   */
  async fetch(request) {
    return this.runsItsVersion() ? this.visit(request) : named(this.env, liveVersion(this.env)).visit(request);
  }

  runsItsVersion() {
    return idOf(this.env, liveVersion(this.env)).equals(this.ctx.id);
  }

  async visit(request) {
    if (!this.answering && (this.starting || !(await this.ping()))) {
      const start = this.start();
      // Without an answer to that, the visitor waits for the start.
      const before = await this.versionBefore().catch(() => null);
      start.then(
        () => this.note(),
        () => {},
      );
      if (before && (await before.isServing())) return before.serve(request);
      await (request.headers.has("x-cron-secret") ? start : this.briefly(start));
    }
    this.note();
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
    // Only a page load is repeated. A body can be sent only once, and a job
    // would do its paid work twice, or bring the app down a second time.
    const pageLoad = ["GET", "HEAD"].includes(request.method) && !request.headers.has("x-cron-secret");
    const again = pageLoad ? request.clone() : null;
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
    // A container that was told to stop keeps the time it was given for its jobs.
    if (!(await this.ctx.storage.get("retired"))) await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    const until = Date.now() + START_MS;
    while (Date.now() < until) {
      if (!this.container.running) {
        await this.ctx.storage.delete(["retired", "silentSince"]);
        // Again: the alarm that ended a retired container has cleared this one.
        await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
        this.wasUp = false;
        this.container.start({
          image: this.container.images.base,
          entrypoint: START_APP,
          instance: this.env.CONTAINER_SIZE ?? "basic",
          enableInternet: true,
          env: appSettings(this.env),
        });
        this.watch();
        await this.container.setInactivityTimeout(IDLE_MS);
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
      this.wasUp ||= this.answering;
      this.closed = false;
    } catch (err) {
      this.answering = false;
      this.closed = this.wasUp && err?.name !== "TimeoutError";
    }
    return this.answering;
  }

  // ── Versions ───────────────────────────────────────────────────────────────

  /**
   * The Durable Object to use until this version answers, or null. The object
   * named "versions" keeps two ids, the live one (and when it was made) and the
   * last one that answered ("good"); it never starts a container.
   */
  async versionBefore() {
    this.noted = false;
    const before = await named(this.env, "versions").goLive(liveVersion(this.env), this.env.VERSION?.timestamp);
    return before ? named(this.env, before) : null;
  }

  /**
   * On the object named "versions": `id` is live from now on. Returns the last
   * version that answered, which is not always the one before: a fix that
   * follows a broken version falls back on the one before that. A version that
   * is taken back falls back on the one it replaces.
   */
  async goLive(id, made) {
    const { live, good } = await this.versions();
    const last = good && good !== id ? good : live;
    if (live !== id) await this.ctx.storage.put("versions", { live: id, made, good: last });
    return last === id ? null : last;
  }

  /** On the object named "versions": the live version `id` has answered. */
  async answered(id) {
    const { live, made, good } = await this.versions();
    if (live === id && good !== id) await this.ctx.storage.put("versions", { live, made, good: id });
  }

  /** On the object named "versions". */
  async versions() {
    return (await this.ctx.storage.get("versions")) ?? { live: null, good: null };
  }

  /** On the object named "versions": what the last mail of the alarm was (see look). */
  async told(mail) {
    if (mail) await this.ctx.storage.put("told", mail);
    return this.ctx.storage.get("told");
  }

  /** Says once that this version answers. No visitor waits for it. */
  note() {
    if (this.noted || !this.runsItsVersion()) return;
    this.noted = true;
    this.ctx.waitUntil(
      named(this.env, "versions")
        .answered(liveVersion(this.env))
        .catch((err) => {
          this.noted = false;
          console.error(`versions: ${err.message}`);
        }),
    );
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
   * open requests and `after()` jobs finish, and exits. The alarm reads what it
   * prints meanwhile, and ends it if it has not stopped after DRAIN_MS.
   */
  async retire() {
    await this.ctx.storage.put("retired", Date.now());
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    this.answering = false;
    this.container.signal(SIGTERM);
  }

  // ── Every minute ───────────────────────────────────────────────────────────

  async alarm() {
    const retired = await this.ctx.storage.get("retired");
    if (retired) {
      await this.copyLines();
      if (this.container.running && Date.now() - retired < DRAIN_MS) {
        await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
        return;
      }
      if (this.container.running) await this.container.destroy("a newer version is live");
      await this.ctx.storage.deleteAll();
      return;
    }
    // First, so that a failure further down does not end the checks.
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    // Before anything below ends the container: its files go with it.
    await this.copyLines();
    if (await this.isReplaced()) {
      if (this.container.running) await this.retire();
      else await this.ctx.storage.deleteAll();
      return;
    }
    if (await this.ping()) {
      await this.ctx.storage.delete("silentSince");
      return;
    }
    if (this.container.running) {
      const since = await this.ctx.storage.get("silentSince");
      if (!since) return this.ctx.storage.put("silentSince", Date.now());
      // Cloudflare can stop a container for its own reasons, and nobody gets in
      // while that one finishes its jobs. Two checks in a row are enough then:
      // a job that is still open is cut off, and everybody else gets in again.
      if (!this.closed && Date.now() - since < STUCK_MS) return;
      const why = this.closed ? "it was told to stop and takes no visitors" : `no answer for ${STUCK_MS / MINUTE} minutes`;
      console.error(`container: ${why}, replacing it`);
      await this.container.destroy("no answer");
    }
    // It would start the image of another version, which has an object of its own.
    if (!this.runsItsVersion()) return this.ctx.storage.deleteAll();
    await this.start();
  }

  /** Puts into the log what the app has printed since the last time. The checks never wait long for it. */
  async copyLines() {
    if (!this.container.running) return;
    const copied = this.container
      .exec(["sh", "-c", NEW_LINES], { signal: AbortSignal.timeout(PING_MS) })
      .then((command) => command.output())
      .then(({ stdout, stderr }) => {
        for (const entry of logEntries(stdout)) console.log(`app: ${entry}`);
        for (const entry of logEntries(stderr)) console.error(`app: ${entry}`);
      })
      .catch((err) => console.error(`container: the app's lines were not read: ${err.message}`));
    await Promise.race([copied, sleep(PING_MS)]);
  }
}

/** One entry per message: the lines of a stack trace stay with it. Mail addresses stay out of the log. */
export function logEntries(bytes) {
  return new TextDecoder()
    .decode(bytes)
    .replace(/[\w.+%-]{1,64}@[\w-]+\.[\w.-]+/g, "<address>")
    .split(/\n(?!\s{2}|\})/)
    .filter((entry) => entry.trim());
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

/**
 * What everybody gets alike, so that Cloudflare's cache can keep it: files whose
 * name holds a hash of their content, which are never out of date, and the
 * documents that tell an assistant where to sign in. The app lets those be kept
 * for an hour.
 */
const isShared = (request, url) =>
  request.method === "GET" && (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/.well-known/oauth-"));

/** The request as the app expects it: public host, and only our own word for who is calling. */
export function forApp(request, url) {
  const headers = new Headers(request.headers);
  // Cloudflare asks for its own compressions and keeps what the visitor accepts
  // in `cf`. Pages go out as the app compressed them (see forVisitor), so the
  // app has to know. Files for the cache stay plain: every visitor gets a copy.
  const accepted = isShared(request, url)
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
  // Everybody gets the answer, and the app renews a session at any address.
  if (isShared(request, url)) headers.delete("cookie");
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", isLocal(url) ? url.protocol.slice(0, -1) : "https");
  let body = request.body;
  if (["GET", "HEAD"].includes(request.method)) {
    // Some API clients send one all the same, or its length of 0. No route reads
    // it, and a Request refuses to carry it.
    body = null;
    for (const name of ["content-length", "transfer-encoding"]) headers.delete(name);
  } else if (body && !request.headers.has("content-length")) {
    body = counted(body);
  }
  return new Request(`http://${url.host}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    body,
    // Node wants this beside a body, for the tests. Cloudflare has no use for it.
    duplex: "half",
    redirect: "manual",
    signal: request.signal,
  });
}

/** A body that came without its length is counted on the way, and cut off above the limit. */
export function counted(body) {
  let size = 0;
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_BODY) controller.error(new Error("the request is too large"));
        else controller.enqueue(chunk);
      },
    }),
  );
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

/** A call to /api/mcp that brings no key, read the way the app reads it (bearerFrom in lib/agent/auth.ts). */
const hasNoKey = (request, url) =>
  url.pathname === "/api/mcp" &&
  ["GET", "HEAD", "POST", "DELETE"].includes(request.method) &&
  !/^bearer \s*\S/i.test(request.headers.get("authorization") ?? "");

/**
 * What the app says to that (app/api/mcp/route.ts, a test compares the two):
 * where to sign in. It is the same for everybody, so the app need not be asked.
 * Not a limit per caller: many people share an address, and an assistant that
 * is signed in can begin without its key. A 429 would not tell them where to
 * sign in.
 */
const signInFirst = (url) =>
  Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code: -32001,
        message: "Authorization required. Connect with OAuth or send an AltoRank API key as a bearer token.",
      },
      id: null,
    },
    {
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/api/mcp"`,
        "cache-control": "no-store",
      },
    },
  );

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

// ── The alarm ────────────────────────────────────────────────────────────────

const inTime = (promise) =>
  Promise.race([
    promise,
    sleep(LOOK_MS).then(() => {
      throw new Error(`no answer in ${LOOK_MS / SECOND} s`);
    }),
  ]);

/** Asks as a visitor does, but from here: a Worker cannot fetch its own domain. Empty when all is well. */
async function whatIsWrong(env) {
  const url = new URL(`https://${env.VERCEL_PROJECT_PRODUCTION_URL}/api/health`);
  const ask = async () => {
    const res = await named(env, liveVersion(env)).fetch(forApp(new Request(url), url));
    const text = await res.text();
    return res.status === 200 ? "" : `${res.status} ${text.slice(0, 200)}`;
  };
  // An error without a text is bad news too.
  return inTime(ask()).catch((err) => err.message || String(err));
}

/** Short for the key, the sender and the addresses of the mails. */
async function mailSettings(env) {
  const all = [env.RESEND_API_KEY, env.RESEND_FROM_EMAIL, env.ADMIN_EMAILS].join("\n");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(all));
  return btoa(String.fromCharCode(...new Uint8Array(hash, 0, 6)));
}

async function look(env) {
  // A new stub for every call: one whose object was reset while this run slept fails for good.
  const versions = () => named(env, "versions");
  // Once a newer version is live. This run can outlast its own, and asking then would bring that one back.
  let before;
  const isOver = () =>
    inTime(versions().versions()).then(
      ({ live, made }) => {
        // A commit from before this alarm does not say when its version was made.
        // That one is newer if it took over during this run.
        const isNewer = made ? made > env.VERSION?.timestamp : live !== (before ?? live);
        before = live;
        return live !== liveVersion(env) && isNewer;
      },
      () => false,
    );
  if (await isOver()) return;
  let wrong = await whatIsWrong(env);
  if (wrong) {
    console.error(`alarm: ${wrong}`);
    await sleep(AGAIN_MS);
    if (await isOver()) return;
    wrong = await whatIsWrong(env);
    if (!wrong) return;
  }
  const settings = await mailSettings(env);
  const last = await inTime(versions().told()).catch(() => null);
  const isSame = (news) => last?.news === news && last.settings === settings;
  let news = "down";
  if (!wrong) {
    // While "versions" cannot say what the last mail was, only bad news goes out.
    if (last === null || isSame("on") || isSame("up")) return;
    // With other settings the first mail comes again and shows that they work.
    news = last?.news === "down" ? "up" : "on";
  }
  // A second outage in the same hour is news again.
  const turn = (last?.turn ?? 0) + (isSame(news) ? 0 : 1);
  if (await mail(env, news, turn, wrong)) {
    await inTime(versions().told({ news, settings, turn })).catch((err) => console.error(`alarm: ${err.message}`));
  }
}

const LETTERS = {
  on: (host) => [
    `The alarm for ${host} is on`,
    `You get a mail from this address when https://${host} has not answered for ten minutes, then one every hour, and one more when it answers again.

There is nothing to do now. If this mail was in the spam folder, mark it as not spam.`,
  ],
  down: (host, wrong) => [
    `${host} does not answer`,
    `It did not answer ten minutes ago, and it does not answer now. It has not come back by itself.

What came back: ${wrong}

1. Open https://${host}/api/health. If it shows "ok":true, it is over.
2. Open https://www.cloudflarestatus.com and https://status.supabase.com. If Workers, Containers or Durable Objects have a fault there, or Supabase in the region of your database (Data APIs, Postgres), you can only wait.
3. If something was deployed in the last days, deploy the last good commit again. Do not use "Rollback".
4. If a setting or a key was changed in the last days, set the right one again. A deploy does not do that.
5. The log says more: Cloudflare, Workers & Pages, Observability.

You get this mail every hour until the app answers again, and one more then.`,
  ],
  up: (host) => [
    `${host} answers again`,
    `https://${host} answers again, and so does its database.

A scheduled job that was due in the meantime may not have run. The log shows it in a line that begins with "cron".`,
  ],
};

/**
 * Straight to Resend, because the app cannot send it now. Resend sends one mail
 * per idempotency key and knows a key for a day, so the same news goes out once
 * an hour, however often the alarm looks. True once it is on its way.
 */
async function mail(env, news, turn, wrong) {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL;
  const to = env.ADMIN_EMAILS?.match(/[^\s,<>]+@[^\s,<>]+/g);
  if (!env.RESEND_API_KEY || !to) {
    if (wrong) console.error("alarm: no mail without RESEND_API_KEY and ADMIN_EMAILS");
    return false;
  }
  const [subject, text] = LETTERS[news](host, wrong);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": `${news}-${host}-${new Date().toISOString().slice(0, 13)}-${turn}`,
        // Resend asks for one, and a Worker sends none by itself.
        "user-agent": "altorank-app",
      },
      body: JSON.stringify({ from: env.RESEND_FROM_EMAIL || "AltoRank <noreply@updates.altorank.co>", to, subject, text }),
      signal: AbortSignal.timeout(LOOK_MS),
    });
    // 409: this hour's mail is out already, and said that something else came back.
    if (res.ok || res.status === 409) return true;
    const [why = ""] = logEntries(await res.arrayBuffer());
    console.error(`alarm: Resend refused the mail: ${res.status} ${why.slice(0, 200)}`);
  } catch (err) {
    console.error(`alarm: the mail did not leave: ${err.message}`);
  }
  return false;
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && !isLocal(url)) {
      url.protocol = "https:";
      return new Response(null, { status: 308, headers: { location: url.href } });
    }
    if (Number(request.headers.get("content-length")) > MAX_BODY) {
      return Response.json({ error: "The request is too large." }, { status: 413 });
    }
    if (hasNoKey(request, url)) return forVisitor(signInFirst(url), url);
    // From the cache, an open page still finds its files after a deploy.
    const shared = isShared(request, url);
    try {
      const cached = shared && (await caches.default.match(request));
      if (cached) return cached;
      const answer = forVisitor(await named(env, liveVersion(env)).fetch(forApp(request, url)), url);
      if (shared && answer.status === 200) ctx.waitUntil(caches.default.put(request, answer.clone()));
      return answer;
    } catch (err) {
      return unavailable(request, err);
    }
  },

  async scheduled(controller, env) {
    if (controller.cron === LOOK) return look(env);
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
    const call = new Request(`http://localhost:3000${path}`, { headers: { "x-cron-secret": env.CRON_SECRET } });
    try {
      const res = await named(env, liveVersion(env)).fetch(call);
      const line = `cron ${path} -> ${res.status} ${(await res.text()).slice(0, 500)}`;
      if (res.ok) console.log(line);
      else console.error(line);
    } catch (err) {
      console.error(`cron ${path} -> no answer: ${err.message}`);
      throw err;
    }
  },
};

export default worker;
