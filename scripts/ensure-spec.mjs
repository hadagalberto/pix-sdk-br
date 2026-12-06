#!/usr/bin/env node
/**
 * `pretest` hook: makes `git clone && npm ci && npm test` work.
 *
 * spec/openapi.yaml is gitignored (see scripts/fetch-spec.mjs). Several test
 * suites read it. If the file is missing, or does not match the SHA-256 pinned
 * in spec/spec.lock.json, this script runs `npm run spec:fetch` once. If that
 * fails (for example offline), it prints one instruction and exits 1, so the
 * suite never runs half-blind.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = resolve(repoRoot, "spec", "openapi.yaml");
const lockPath = resolve(repoRoot, "spec", "spec.lock.json");

function specIsCurrent() {
  try {
    const expected = JSON.parse(readFileSync(lockPath, "utf8")).sha256.toLowerCase();
    const actual = createHash("sha256").update(readFileSync(specPath)).digest("hex");
    return actual === expected;
  } catch {
    return false;
  }
}

if (!specIsCurrent()) {
  console.log("spec/openapi.yaml is missing or stale; fetching the pinned spec...");
  const result = spawnSync(process.execPath, [resolve(repoRoot, "scripts", "fetch-spec.mjs")], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 25_000,
    maxBuffer: 64 * 1024,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0 || !specIsCurrent()) {
    console.error(
      "error: spec/openapi.yaml could not be fetched. Run `npm run spec:fetch` once you are online, then `npm test` again.",
    );
    process.exit(1);
  }
}
