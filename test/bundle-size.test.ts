/**
 * IMPROVEMENTS-2026-12 item 9: `pix-sdk-br/brcode` must bundle for the
 * browser without the HTTP client. Before the fix, importing only the BR Code
 * builder pulled in undici (461 KB minified) and failed on `node:buffer`
 * with `platform: "browser"`.
 *
 * The import specifier is aliased to the source entry that tsup builds as
 * `dist/brcode.*`; the package.json `exports` mapping itself is checked by
 * `attw --pack` and `publint --strict` in the CI `package-checks` job.
 */

import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

describe("pix-sdk-br/brcode bundle", () => {
  it("bundles for the browser, minified under 8 KB, with no undici and no node: imports", async () => {
    const result = await build({
      stdin: {
        contents: [
          'import { createStaticBrCode, createDynamicBrCode } from "pix-sdk-br/brcode";',
          "globalThis.out = [createStaticBrCode, createDynamicBrCode];",
        ].join("\n"),
        resolveDir: ROOT,
        sourcefile: "consumer.js",
        loader: "js",
      },
      alias: { "pix-sdk-br/brcode": join(ROOT, "src/brcode.ts") },
      bundle: true,
      minify: true,
      platform: "browser",
      format: "esm",
      write: false,
      metafile: true,
      logLevel: "silent",
    });

    expect(result.errors).toEqual([]);
    const output = result.outputFiles[0];
    expect(output).toBeDefined();
    const size = output?.contents.byteLength ?? Number.POSITIVE_INFINITY;
    expect(size).toBeLessThan(8 * 1024);

    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.filter((input) => input.includes("node_modules/undici"))).toEqual([]);
    expect(inputs.filter((input) => input.startsWith("node:"))).toEqual([]);
    expect(inputs.some((input) => input.endsWith("src/payload/brcode.ts"))).toBe(true);
  });
});
