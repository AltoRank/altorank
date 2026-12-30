// Deploys the hosted app to Cloudflare.
//
//   node cloudflare/deploy.mjs [--try] [any flag of `wrangler deploy`]
//
// --try puts it on a workers.dev address and leaves the domain and the
// schedules alone, for a look before anybody is sent there. The app's own calls
// to itself still go to NEXT_PUBLIC_APP_URL.
//
// The NEXT_PUBLIC_* values are compiled into the image, and a Wrangler
// configuration cannot read them from the environment. This writes a copy of
// wrangler.jsonc that has them (and the commit), and deploys that copy.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Without these the image would be built for no database or a wrong address. */
const REQUIRED = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_APP_URL"];

/** The configuration without its whole-line comments. */
export function readConfig(text) {
  return JSON.parse(
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n"),
  );
}

/** For `--try`: no domain, no jobs, a workers.dev address. */
export function forTrial(config) {
  return { ...config, workers_dev: true, routes: [], triggers: { crons: [] } };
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
  // The Shopify script's address changes with it (app/shopify/route.ts).
  if (commit) out.vars = { ...out.vars, VERCEL_GIT_COMMIT_SHA: commit };
  return out;
}

function currentCommit() {
  if (process.env.WORKERS_CI_COMMIT_SHA) return process.env.WORKERS_CI_COMMIT_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = process.argv.slice(2).filter((flag) => flag !== "--try");
  const written = readConfig(readFileSync(path.join(here, "wrangler.jsonc"), "utf8"));
  const config = process.argv.includes("--try") ? forTrial(written) : written;
  const file = path.join(here, "wrangler.deploy.json");
  try {
    writeFileSync(file, JSON.stringify(withBuildValues(config, process.env, currentCommit()), null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const run = spawnSync("npx", ["--yes", "wrangler@4", "deploy", "--config", file, ...flags], {
    stdio: "inherit",
  });
  process.exit(run.status ?? 1);
}
