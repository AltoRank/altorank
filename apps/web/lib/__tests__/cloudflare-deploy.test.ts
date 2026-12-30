/**
 * `node cloudflare/deploy.mjs` as a person runs it: in a checkout, with a
 * stand-in for `npx` that writes down what it was asked to deploy.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO = path.join(__dirname, "../../../..");
const VALUES = {
  NEXT_PUBLIC_SUPABASE_URL: "https://db.example",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_APP_URL: "https://app.altorank.co",
};

let folder: string;
let asked: string;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@shop.example", "-c", "commit.gpgsign=false", ...args], {
    cwd: folder,
    encoding: "utf8",
  });

function deploy(flags: string[] = [], env: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, ["cloudflare/deploy.mjs", ...flags], {
    cwd: folder,
    encoding: "utf8",
    env: { PATH: `${path.join(folder, ".git", "bin")}${path.delimiter}${process.env.PATH}`, ...VALUES, ...env } as unknown as NodeJS.ProcessEnv,
  });
  const args = existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : null;
  const config = args && JSON.parse(readFileSync(args[args.indexOf("--config") + 1], "utf8"));
  return { code: run.status, said: run.stdout + run.stderr, args, config };
}

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "deploy-"));
  mkdirSync(path.join(folder, "cloudflare"));
  for (const file of [".gitignore", "cloudflare/deploy.mjs", "cloudflare/wrangler.jsonc"]) {
    copyFileSync(path.join(REPO, file), path.join(folder, file));
  }
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "first");
  // Under .git, where git does not take it for a change.
  asked = path.join(folder, ".git", "asked");
  mkdirSync(path.join(folder, ".git", "bin"));
  const npx = path.join(folder, ".git", "bin", "npx");
  writeFileSync(npx, `#!/bin/sh\nprintf '%s\\n' "$@" > '${asked}'\n`);
  chmodSync(npx, 0o755);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("node cloudflare/deploy.mjs", () => {
  it("deploys the commit it stands on, with the flags it was given", () => {
    const { code, args, config } = deploy(["--dry-run"]);
    expect(code).toBe(0);
    expect(args).toContain("--dry-run");
    expect(config.name).toBe("altorank-app");
    expect(config.vars.VERCEL_GIT_COMMIT_SHA).toBe(git("rev-parse", "HEAD").trim());
  });

  it("says which commit goes live, and when that one is not in main", () => {
    const commit = git("rev-parse", "HEAD").slice(0, 8);
    expect(deploy().said).toContain(`Deploying commit ${commit}, which is not in origin/main`);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(deploy().said).toMatch(new RegExp(`Deploying commit ${commit}$`, "m"));
  });

  it("refuses changes that are in no commit, and names them", () => {
    writeFileSync(path.join(folder, "half-done.ts"), "");
    const { code, said, args } = deploy();
    expect(code).toBe(1);
    expect(said).toContain("half-done.ts");
    expect(args).toBeNull();
  });

  it("builds from them on a trial, and in a build that Cloudflare started from a commit", () => {
    writeFileSync(path.join(folder, "half-done.ts"), "");
    expect(deploy(["--try"]).config.name).toBe("altorank-app-try");
    expect(deploy([], { WORKERS_CI_COMMIT_SHA: "abc123" }).config.vars.VERCEL_GIT_COMMIT_SHA).toBe("abc123");
  });

  it("does not take the file with the keys for a change, and the image build does not see it", () => {
    writeFileSync(path.join(folder, "settings.json"), "{}");
    expect(deploy(["--secrets-file", "settings.json"]).code).toBe(0);
    expect(readFileSync(path.join(REPO, ".dockerignore"), "utf8").split("\n")).toContain("settings.json");
  });

  it("says which build values are missing, and only those", () => {
    const { said } = deploy([], { NEXT_PUBLIC_POSTHOG_HOST: "https://eu.example" });
    expect(said).toContain("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN");
    expect(said).not.toContain("NEXT_PUBLIC_POSTHOG_HOST");
  });
});
