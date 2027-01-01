// ---------------------------------------------------------------------------
// Every scheduler runs every cron job
// ---------------------------------------------------------------------------
//
// The cron routes are called by schedulers that live in several files:
// vercel.json, /cloudflare (the hosted app: wrangler.jsonc plus worker.mjs),
// docker/crontab (Docker self-host), and apps/web/wrangler.jsonc plus
// apps/web/cloudflare/worker.mjs (Workers self-host). They drifted once
// already: three
// jobs (refresh, site-pages, ops-digest) were added to vercel.json and never
// reached the other two, so a self-hosted Refresh toggle saved a setting that
// nothing ever acted on. This reads all of them and the route directories and
// fails when they disagree about which jobs exist.
//
// Schedules may differ on purpose: vercel.json is written for a plan that
// allows each cron at most once a day, and the hosted app keeps those times
// wherever it runs. The self-host schedulers have no such rule, so publish,
// analyze and generate run more often there. Every other job runs on the same
// schedule everywhere.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB_DIR = path.resolve(__dirname, "..", "..");
const REPO_DIR = path.resolve(WEB_DIR, "..", "..");

const read = (...parts: string[]) => readFileSync(path.join(...parts), "utf8");

/** Route directories under app/api/cron, i.e. the jobs that exist. */
function cronRoutes(): string[] {
  return readdirSync(path.join(WEB_DIR, "app", "api", "cron"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("__"))
    .map((d) => d.name)
    .sort();
}

const jobOf = (route: string) => route.replace(/^\/api\/cron\//, "");

function vercelSchedules(): Map<string, string> {
  const json = JSON.parse(read(WEB_DIR, "vercel.json")) as { crons: { path: string; schedule: string }[] };
  return new Map(json.crons.map((c) => [jobOf(c.path), c.schedule]));
}

function crontabSchedules(): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of read(REPO_DIR, "docker", "crontab").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+altorank-cron\s+(\S+)$/);
    if (!m) throw new Error(`docker/crontab: cannot read line ${JSON.stringify(line)}`);
    out.set(m[2], m[1]);
  }
  return out;
}

/** The hosted app's own Worker, in front of its container. */
const HOSTED_DIR = path.join(REPO_DIR, "cloudflare");
/** The experiment that runs the app inside a Worker. */
const WORKERS_DIR = WEB_DIR;

function wranglerTriggers(dir: string): string[] {
  // JSONC: drop whole-line comments, then parse.
  const text = read(dir, "wrangler.jsonc")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const json = JSON.parse(text) as { triggers: { crons: string[] } };
  return json.triggers.crons;
}

function workerRoutes(file = path.join(WEB_DIR, "cloudflare", "worker.mjs")): Map<string, string> {
  const block = read(file).match(/const CRON_ROUTES = \{([\s\S]*?)\};/);
  if (!block) throw new Error(`${file}: CRON_ROUTES not found`);
  const out = new Map<string, string>();
  for (const m of block[1].matchAll(/"([^"]+)":\s*"([^"]+)"/g)) out.set(jobOf(m[2]), m[1]);
  return out;
}

/** Jobs whose self-host schedule is deliberately more frequent than vercel.json's. */
const MORE_FREQUENT_OFF_VERCEL = new Set(["publish", "analyze", "generate"]);

describe("cron schedules", () => {
  it("finds the cron routes", () => {
    expect(cronRoutes()).toContain("publish");
    expect(cronRoutes().length).toBeGreaterThanOrEqual(12);
  });

  it("vercel.json schedules every cron route", () => {
    expect([...vercelSchedules().keys()].sort()).toEqual(cronRoutes());
  });

  it("docker/crontab schedules every cron route", () => {
    expect([...crontabSchedules().keys()].sort()).toEqual(cronRoutes());
  });

  it("cloudflare/worker.mjs maps every cron route", () => {
    expect([...workerRoutes().keys()].sort()).toEqual(cronRoutes());
  });

  it("wrangler.jsonc triggers exactly the expressions worker.mjs maps", () => {
    const triggers = wranglerTriggers(WORKERS_DIR);
    expect(new Set(triggers).size).toBe(triggers.length);
    expect([...triggers].sort()).toEqual([...workerRoutes().values()].sort());
  });

  it("the hosted app on Cloudflare runs every job at the time vercel.json gives", () => {
    const routes = workerRoutes(path.join(HOSTED_DIR, "worker.mjs"));
    expect(Object.fromEntries(routes)).toEqual(Object.fromEntries(vercelSchedules()));
    const triggers = wranglerTriggers(HOSTED_DIR);
    expect(new Set(triggers).size).toBe(triggers.length);
    // One more is no job: the alarm. It keeps out of their minutes (LOOK in worker.mjs).
    const [, look, from, to, step] = read(HOSTED_DIR, "worker.mjs").match(/^const LOOK = "((\d+)-(\d+)\/(\d+) \* \* \* \*)";$/m)!;
    expect([...triggers].sort()).toEqual([...routes.values(), look].sort());
    const minutes = [...routes.values()].map((schedule) => Number(schedule.split(" ")[0]));
    expect(minutes.filter((m) => m >= Number(from) && m <= Number(to) && (m - Number(from)) % Number(step) === 0)).toEqual([]);
  });

  it("Docker and Cloudflare run each job on the same schedule", () => {
    const crontab = crontabSchedules();
    for (const [job, schedule] of workerRoutes()) expect([job, schedule]).toEqual([job, crontab.get(job)]);
  });

  it("only publish, analyze and generate differ from vercel.json", () => {
    const vercel = vercelSchedules();
    for (const [job, schedule] of crontabSchedules()) {
      if (MORE_FREQUENT_OFF_VERCEL.has(job)) continue;
      expect([job, schedule]).toEqual([job, vercel.get(job)]);
    }
  });

  it("self-host generate runs at the hours hosted gets from Vercel plus the GitHub workflow", () => {
    const hours = (expr: string) => expr.split(/\s+/)[1].split(",").map(Number);
    const workflow = read(REPO_DIR, ".github", "workflows", "generate-cron.yml").match(/cron:\s*"([^"]+)"/);
    if (!workflow) throw new Error("generate-cron.yml: no cron expression");
    const hosted = [...hours(vercelSchedules().get("generate")!), ...hours(workflow[1])].sort((a, b) => a - b);
    expect(hours(crontabSchedules().get("generate")!)).toEqual(hosted);
  });

  it("self-host publish runs more than once an hour", () => {
    expect(crontabSchedules().get("publish")).toMatch(/^\*\/(5|10|15|20|30) \* \* \* \*$/);
  });
});
