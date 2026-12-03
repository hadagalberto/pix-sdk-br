/**
 * IMPROVEMENTS-2026-12 items 6 and 11: repository metadata that users read
 * before the code (install URLs, engines, CI matrix, README wording).
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

/** Tracked files plus new files that are not gitignored. */
function repoFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return output.split("\n").filter((line) => line.length > 0 && !line.startsWith("node_modules/"));
}

describe("repository URLs (item 6)", () => {
  // Built by concatenation so this file does not match its own search.
  const wrongOwner = ["hadagalberto", "junior"].join("-") + "/pix-sdk-br";

  it("no file points at the non-existent owner", () => {
    const offenders = repoFiles().filter((file) => {
      let text: string;
      try {
        text = readFileSync(join(ROOT, file), "utf8");
      } catch {
        return false; // deleted in the working tree but still in the index
      }
      return text.includes(wrongOwner);
    });
    expect(offenders).toEqual([]);
  });

  it("package.json points at github.com/hadagalberto/pix-sdk-br and builds on git install", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      repository: { url: string };
      bugs: { url: string };
      scripts: Record<string, string>;
    };
    expect(pkg.repository.url).toBe("git+https://github.com/hadagalberto/pix-sdk-br.git");
    expect(pkg.bugs.url).toBe("https://github.com/hadagalberto/pix-sdk-br/issues");
    // dist/ is gitignored; without `prepare` a git install has no dist/.
    expect(pkg.scripts["prepare"]).toBe("npm run build");
  });
});
