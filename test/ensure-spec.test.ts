/**
 * IMPROVEMENTS-2026-12 item 12: `npm test` on a fresh clone fetched nothing
 * and failed 12 files with ENOENT on spec/openapi.yaml. The `pretest` hook
 * scripts/ensure-spec.mjs now fetches the pinned spec first, or fails with one
 * clear instruction. These cases run the real script in a temporary copy of
 * the layout, with a stub fetch-spec.mjs, so no network is used.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const SPEC_TEXT = "openapi: 3.0.0\n";
const SPEC_SHA = createHash("sha256").update(SPEC_TEXT).digest("hex");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Temp repo layout; the stub fetcher writes `fetchWrites` (or fails if null). */
function layout(options: { spec: string | null; fetchWrites: string | null }): string {
  const scratch = join(ROOT, ".scratch");
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "pix-ensure-spec-"));
  dirs.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "spec"));
  copyFileSync(join(ROOT, "scripts/ensure-spec.mjs"), join(dir, "scripts/ensure-spec.mjs"));
  writeFileSync(join(dir, "spec/spec.lock.json"), JSON.stringify({ sha256: SPEC_SHA }));
  if (options.spec !== null) writeFileSync(join(dir, "spec/openapi.yaml"), options.spec);
  const stub =
    options.fetchWrites === null
      ? 'import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("../fetched.marker", import.meta.url), "");\nprocess.exit(1);\n'
      : `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("../fetched.marker", import.meta.url), "");\nwriteFileSync(new URL("../spec/openapi.yaml", import.meta.url), ${JSON.stringify(options.fetchWrites)});\n`;
  writeFileSync(join(dir, "scripts/fetch-spec.mjs"), stub);
  return dir;
}

function run(dir: string) {
  return spawnSync(process.execPath, [join(dir, "scripts/ensure-spec.mjs")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 64 * 1024,
  });
}

describe("scripts/ensure-spec.mjs (pretest)", () => {
  it("does nothing when the pinned spec is present", () => {
    const dir = layout({ spec: SPEC_TEXT, fetchWrites: null });
    const result = run(dir);
    expect(result.status).toBe(0);
    expect(existsSync(join(dir, "fetched.marker"))).toBe(false);
  });

  it("fetches when the spec is missing", () => {
    const dir = layout({ spec: null, fetchWrites: SPEC_TEXT });
    const result = run(dir);
    expect(result.status).toBe(0);
    expect(existsSync(join(dir, "fetched.marker"))).toBe(true);
    expect(readFileSync(join(dir, "spec/openapi.yaml"), "utf8")).toBe(SPEC_TEXT);
  });

  it("fetches when the local spec does not match the pinned checksum", () => {
    const dir = layout({ spec: "tampered\n", fetchWrites: SPEC_TEXT });
    expect(run(dir).status).toBe(0);
    expect(existsSync(join(dir, "fetched.marker"))).toBe(true);
  });

  it("exits 1 with one instruction when the fetch fails (offline)", () => {
    const dir = layout({ spec: null, fetchWrites: null });
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Run `npm run spec:fetch` once you are online");
  });
});
