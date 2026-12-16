/** Exercise the actual fetch CLI against a synthetic, loopback-only spec. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const exec = promisify(execFile);
const root = join(import.meta.dirname, "..");
const spec = "openapi: 3.0.0\n";
const sha256 = createHash("sha256").update(spec).digest("hex");

it.each([
  { name: "writes a matching fixture", body: spec, prior: undefined, succeeds: true },
  { name: "preserves a verified local copy", body: "altered", prior: spec, succeeds: true },
  {
    name: "rejects a mismatch without replacing a file",
    body: "altered",
    prior: "local",
    succeeds: false,
  },
  {
    name: "caps the response before writing",
    body: "x".repeat(4 * 1024 * 1024 + 1),
    prior: "local",
    succeeds: false,
  },
])("$name", async ({ body, prior, succeeds }) => {
  const scratch = join(root, ".scratch");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "fetch-spec-"));
  const server = createServer((_req, res) => {
    res.end(body);
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing loopback address");
    await mkdir(join(dir, "scripts"));
    await mkdir(join(dir, "spec"));
    const specPath = join(dir, "spec/openapi.yaml");
    await copyFile(join(root, "scripts/fetch-spec.mjs"), join(dir, "scripts/fetch-spec.mjs"));
    const source = `http://127.0.0.1:${String(address.port)}/synthetic.yaml`;
    await writeFile(
      join(dir, "spec/spec.lock.json"),
      JSON.stringify({
        source,
        sha256,
        specVersion: "synthetic-version",
        pinnedCommit: "synthetic-pin",
      }),
    );
    if (prior !== undefined) await writeFile(specPath, prior);
    const result = exec(process.execPath, ["scripts/fetch-spec.mjs"], {
      cwd: dir,
      timeout: 10_000,
      maxBuffer: 64 * 1024,
    });
    if (succeeds) {
      const { stdout } = await result;
      expect(stdout).toContain(sha256);
      expect(stdout).toContain("synthetic-version");
      expect(stdout).toContain("synthetic-pin");
      expect(await readFile(specPath, "utf8")).toBe(spec);
    } else {
      await expect(result).rejects.toThrow(/checksum mismatch|exceeds 4 MiB/);
      expect(await readFile(specPath, "utf8")).toBe(prior);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
