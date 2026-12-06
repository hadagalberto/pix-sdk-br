/**
 * IMPROVEMENTS-2026-12 items 6 and 11: repository metadata that users read
 * before the code (install URLs, engines, CI matrix, README wording).
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "..");

/** Tracked files plus new files that are not gitignored. */
function repoFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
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

describe("runtime support and docs (item 11)", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    engines: { node: string };
    devDependencies: Record<string, string>;
  };

  it("engines.node is >=22 (Node 20 reached end-of-life in April 2026)", () => {
    expect(pkg.engines.node).toBe(">=22");
    expect(pkg.devDependencies["@types/node"]).toMatch(/^\^22\./);
  });

  it("the CI verify matrix covers Node 22, 24 and 26, audits dependencies, and never publishes", () => {
    const text = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const workflow = parse(text) as {
      on: Record<string, unknown>;
      jobs: Record<
        string,
        {
          strategy?: { matrix?: { node?: number[]; os?: string[] } };
          steps?: { run?: string }[];
        }
      >;
    };
    expect(workflow.on).toEqual({ push: null, pull_request: null, workflow_dispatch: null });
    const verify = workflow.jobs["verify"];
    expect(verify?.strategy?.matrix?.node).toEqual([22, 24, 26]);
    expect(verify?.strategy?.matrix?.os).toEqual(["ubuntu-latest", "windows-latest"]);
    const runs = (verify?.steps ?? []).map((step) => step.run ?? "");
    expect(runs).toContain("npm audit --audit-level=high");
    expect(text).not.toMatch(/npm publish|gh release|git tag/);
  });

  it.each(["README.md", "README.pt-BR.md"])(
    "%s has no milestone wording or test counts",
    (file) => {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text).not.toMatch(/milestone/i);
      expect(text).not.toMatch(/\b\d{3,}\+ (tests|testes)\b/);
    },
  );

  it.each(["README.md", "README.pt-BR.md"])(
    "%s says the pinned spec is a release candidate",
    (file) => {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text).toContain("2.11.0-rc1");
      expect(text).toMatch(/release candidate/);
      expect(text).toContain('"specVersion": "2.10.0"');
    },
  );
});
