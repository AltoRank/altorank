// Deploys the hosted app to Cloudflare.
//
//   node cloudflare/deploy.mjs [--try] [any flag of `wrangler deploy`]
//
// --try deploys a second app, "altorank-app-try", on a workers.dev address: no
// domain, no schedules, and none of the live app's secrets. Its links and
// emails still point at NEXT_PUBLIC_APP_URL. Its container costs money: delete
// both afterwards, as docs/deploy-cloudflare.md says.
//
// The image is built from this checkout, so uncommitted changes would go live in
// a version that is in no commit. A deploy refuses them; --try does not.
//
// Visitors stay with the version before until the new one answers, so nobody
// would notice one that never does. A deploy waits for it and fails without it.
//
// The NEXT_PUBLIC_* values are compiled into the image, and a Wrangler
// configuration cannot read them from the environment. This writes a copy of
// wrangler.jsonc that has them, the commit and the domain, and deploys that copy.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Its container scheduling is a public beta, so a newer Wrangler is a change to test. */
const WRANGLER = "wrangler@4.177.0";

/** Without these the image would be built for no database or a wrong address. */
export const REQUIRED = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_APP_URL"];

/** Each switches something on. The app works without them and nothing in it says so. */
export const OPTIONAL = [
  "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN",
  "NEXT_PUBLIC_POSTHOG_HOST",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_STRIPE_EMBEDDED_CHECKOUT",
];

/** The configuration without its whole-line comments. */
export function readConfig(text) {
  return JSON.parse(
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
}

/**
 * For `--try`: a Worker of its own. Under the live app's name it would reach
 * every visitor at once, and an empty list of schedules stops all the jobs.
 */
export function forTrial(config) {
  const { secrets: _needed, ...rest } = config;
  return {
    ...rest,
    name: `${config.name}-try`,
    containers: config.containers.map((container) => ({ ...container, name: `${container.name}-try` })),
    workers_dev: true,
    routes: [],
    triggers: { crons: [] },
  };
}

export function withBuildValues(config, env, commit) {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());
  if (missing.length) throw new Error(`Set ${missing.join(", ")} first: they are compiled into the image.`);
  const domain = config.routes?.[0]?.pattern;
  if (domain && env.NEXT_PUBLIC_APP_URL.trim() !== `https://${domain}`) {
    throw new Error(`NEXT_PUBLIC_APP_URL has to be https://${domain}, the domain in wrangler.jsonc.`);
  }
  const values = Object.fromEntries(
    Object.entries(env).filter(([name, value]) => name.startsWith("NEXT_PUBLIC_") && value?.trim()),
  );
  const out = structuredClone(config);
  out.containers[0].images.base.build_vars = values;
  // The mails of the alarm name it (worker.mjs), and so do social preview images.
  if (domain) out.vars = { ...out.vars, VERCEL_PROJECT_PRODUCTION_URL: domain };
  // The Shopify script's address changes with it (app/shopify/route.ts).
  if (commit) out.vars = { ...out.vars, VERCEL_GIT_COMMIT_SHA: commit };
  return out;
}

/** What git answers, or nothing where there is no git. */
function git(...args) {
  try {
    return execFileSync("git", args, { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
  } catch {
    return "";
  }
}

/**
 * Whether visitors get this commit within five minutes. The page of the Shopify
 * app names its commit (app/shopify/route.ts); null where that is not set up.
 */
async function isAnswering(domain, commit) {
  const end = Date.now() + 5 * 60_000;
  while (Date.now() < end) {
    try {
      const page = await fetch(`https://${domain}/shopify`, { signal: AbortSignal.timeout(30_000) }).then((res) => res.text());
      if (page.includes(`/shopify/app.js?v=${commit.slice(0, 12)}"`)) return true;
      if (page.includes("is not configured")) return null;
    } catch {
      // Not reachable: the domain may have been attached a moment ago.
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  return false;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const trial = process.argv.includes("--try");
  const flags = process.argv.slice(2).filter((flag) => flag !== "--try");
  const written = readConfig(readFileSync(path.join(here, "wrangler.jsonc"), "utf8"));
  const file = path.join(here, "wrangler.deploy.json");
  const commit = process.env.WORKERS_CI_COMMIT_SHA || git("rev-parse", "HEAD");
  const branches = git("branch", "--remotes", "--contains", commit || "HEAD", "--format=%(refname:short)").split("\n");
  try {
    // Cloudflare's own builds start from a commit, and installing may touch a file.
    const changed = trial || process.env.WORKERS_CI_COMMIT_SHA ? "" : git("status", "--porcelain");
    if (changed) throw new Error(`Commit these first, or put them aside: the image is built from this checkout.\n${changed}`);
    writeFileSync(file, JSON.stringify(withBuildValues(trial ? forTrial(written) : written, process.env, commit), null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (commit) {
    const note = branches.includes("origin/main") ? "" : ", which is not in origin/main as this checkout knows it";
    console.log(`${trial ? "Trying" : "Deploying"} commit ${commit.slice(0, 8)}${note}`);
  }
  const off = OPTIONAL.filter((name) => !process.env[name]?.trim());
  if (off.length) console.log(`Not set, so what they switch on stays off: ${off.join(", ")}`);
  const run = spawnSync("npx", ["--yes", WRANGLER, "deploy", "--config", file, ...flags], {
    stdio: "inherit",
  });
  const domain = written.routes?.[0]?.pattern;
  if (run.status !== 0 || trial || flags.includes("--dry-run") || !commit || !domain) process.exit(run.status ?? 1);
  console.log(`Waiting until https://${domain} answers with this commit ...`);
  const answers = await isAnswering(domain, commit);
  if (answers) {
    console.log("It does.");
  } else if (answers === null) {
    console.log("This script cannot see that without the Shopify app. Look for `container: version ... answers` in the log.");
  } else {
    console.error(
      "It has not in five minutes. Visitors get the version before for as long as its container runs, and nothing after that. " +
        "Deploy the last commit that worked, then look for the reason in the log.",
    );
    process.exit(1);
  }
}
