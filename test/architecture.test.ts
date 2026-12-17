/**
 * The import direction of 06 §12: the contract imports nothing, and the core knows no language.
 * Core reaches backends only through the registry they register with.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, test } from "vitest";

const SRC = join(import.meta.dirname, "../src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** Every module a file imports, statically or dynamically: relative ones as paths under src/. */
function imports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
  return specs.map((s) => (s.startsWith(".") ? relative(SRC, resolve(dirname(file), s)) : s));
}

const under = (dir: string) => files(join(SRC, dir)).map((f) => ({ file: relative(SRC, f), imports: imports(f) }));

describe("import direction (06 §12)", () => {
  test("backend-api imports nothing but itself", () => {
    for (const { file, imports: is } of under("backend-api")) {
      expect(is.filter((i) => !i.startsWith("backend-api/")), file).toEqual([]);
    }
  });

  test("core imports only core, the contract and Node, never a language", () => {
    for (const { file, imports: is } of under("core")) {
      expect(is.filter((i) => !i.startsWith("core/") && !i.startsWith("backend-api/") && !i.startsWith("node:")), file).toEqual([]);
    }
  });

  test("the check sees the imports it must (a test of the test)", () => {
    expect(under("core").find((f) => f.file === "core/outline/parse.ts")?.imports).toContain("core/project/registry.ts");
    expect(under("backends").some((f) => f.imports.includes("typescript"))).toBe(true);
  });
});
