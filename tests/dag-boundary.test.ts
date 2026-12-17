import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Automated architectural DAG enforcement test:
 * Statically verifies every top-level directory obeys the strict Linux-inspired
 * layering invariant (no upward imports, no cross-provider coupling, zero kernel -> userland leaks).
 */
const LAYER_RANK: Record<string, number> = {
  lib: 0,
  arch: 0,
  audit: 1,
  topology: 2,
  security: 2,
  mm: 2,
  fs: 3,
  drivers: 4,
  kernel: 5,
  init: 6,
  userland: 7,
};

const TOP_DIRS = Object.keys(LAYER_RANK);

async function collectTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectTsFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function extractRelativeImports(source: string): string[] {
  const specs: string[] = [];
  const regex = /(?:from|import)\s+["'](\.[^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    specs.push(match[1]!);
  }
  return specs;
}

describe("architecture: Strict Layered DAG & Isolation Boundary Enforcement", () => {
  it("enforces strictly acyclic downward-only imports across all 11 top-level directories", async () => {
    const repoRoot = process.cwd();
    const violations: string[] = [];

    for (const topDir of TOP_DIRS) {
      const files = await collectTsFiles(path.join(repoRoot, topDir));
      for (const file of files) {
        const content = await fs.readFile(file, "utf8");
        const relFile = path.relative(repoRoot, file);
        const imports = extractRelativeImports(content);

        for (const spec of imports) {
          const resolved = path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts"));
          const relTarget = path.relative(repoRoot, resolved);
          const targetTop = relTarget.split(path.sep)[0]!;

          if (!(targetTop in LAYER_RANK)) continue;

          // Rule 1: Strictly downward or same-layer (except lib/arch isolation & no upward edges)
          if (LAYER_RANK[targetTop]! > LAYER_RANK[topDir]!) {
            violations.push(
              `Upward import violation: ${relFile} (layer ${LAYER_RANK[topDir]}) -> ${relTarget} (layer ${LAYER_RANK[targetTop]})`
            );
          }

          // Rule 2: lib/ has zero dependency on arch/
          if (topDir === "lib" && targetTop !== "lib") {
            violations.push(`lib/ must be a pure leaf: ${relFile} -> ${relTarget}`);
          }

          // Rule 3: arch/models/ never imports arch/providers/
          if (
            relFile.startsWith(`arch${path.sep}models${path.sep}`) &&
            relTarget.startsWith(`arch${path.sep}providers${path.sep}`)
          ) {
            violations.push(`arch/models/ must not depend on providers: ${relFile} -> ${relTarget}`);
          }

          // Rule 4: arch/providers/<A>/ never imports arch/providers/<B>/
          if (
            relFile.startsWith(`arch${path.sep}providers${path.sep}`) &&
            relTarget.startsWith(`arch${path.sep}providers${path.sep}`)
          ) {
            const srcProv = relFile.split(path.sep)[2];
            const dstProv = relTarget.split(path.sep)[2];
            if (srcProv !== dstProv) {
              violations.push(
                `Cross-provider import in arch/providers/: ${relFile} -> ${relTarget}`
              );
            }
          }

          // Rule 5: kernel/..layer0..6 must never import userland/
          if (topDir !== "userland" && targetTop === "userland") {
            violations.push(`Kernel-to-userland leak: ${relFile} -> ${relTarget}`);
          }
        }
      }
    }

    assert.deepEqual(violations, []);
  });
});
