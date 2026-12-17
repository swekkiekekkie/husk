/**
 * Round-trip properties over real code (testing plan P1, P2, P8):
 * every outline husk renders must parse back without diagnostics, with the same items,
 * and printing the parsed model must reproduce the outline byte for byte.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";
import { printSection } from "../../src/core/outline/print.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { renderSource } from "../../src/backends/typescript/syntax/render.ts";
import { baseSection } from "../../src/core/project/base.ts";
import { defaultRenderOptions } from "../../src/backends/typescript/syntax/render.ts";
import { diff } from "../../src/core/diff/diff.ts";

const root = join(import.meta.dirname, "../..");

function walk(dir: string, filter: (p: string) => boolean, out: string[] = [], limit = Infinity): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (out.length >= limit) break;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, filter, out, limit);
    else if (filter(p)) out.push(p);
  }
  return out;
}

const isSource = (p: string) => /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/.test(p);
const corpus = [
  ...walk(join(root, "src"), isSource),
  ...walk(join(root, "test"), isSource),
  ...walk(join(root, "spikes"), isSource),
  // Third-party code: compiled JS, declaration files, and the TypeScript lib .d.ts files.
  ...walk(join(root, "node_modules/fast-check/lib"), isSource, [], 150),
  ...walk(join(root, "node_modules/typescript/lib"), (p) => /lib\.es20\d\d\.[a-z]+\.d\.ts$/.test(p), [], 40),
  ...walk(join(root, "node_modules/vitest/dist"), (p) => p.endsWith(".js"), [], 80),
  // Ambient declarations: `declare module`, namespaces, overloads, interfaces galore.
  ...walk(join(root, "node_modules/@types/node"), (p) => p.endsWith(".d.ts"), [], 80),
];

describe("round-trip over real code", () => {
  test("corpus is non-trivial", () => {
    expect(corpus.length).toBeGreaterThan(180);
  });

  test.each(corpus.map((p) => [relative(root, p), p]))("%s", (rel, abs) => {
    const text = readFileSync(abs, "utf8");
    const rendered = renderSource(rel, text, defaultRenderOptions);
    const printed = printSection(rendered);
    const parsed = parseOutline(rel, printed);

    // P8: our own output always parses
    expect(parsed.diagnostics).toEqual([]);
    const section = parsed.sections[0]!;
    expect(section.items).toHaveLength(rendered.items.length);
    // P2: printing the parsed model reproduces the outline exactly
    expect(printSection(section)).toBe(printed);
    // P1 (on real data): parse(print(parse(x))) has the same structure as parse(x)
    expect(parseOutline(rel, printSection(section)).sections[0]).toEqual(section);
    // base construction attaches a source origin to every item
    const base = baseSection(rel, text, defaultRenderOptions);
    expect(base.diagnostics).toEqual([]);
    for (const it of base.section.items) {
      expect(it.origin).toBeDefined();
      expect(it.origin!.end).toBeGreaterThan(it.origin!.start);
    }
    // P3 (on real data): an unedited outline yields an empty plan
    expect(diff([base.section], parseOutline("o.husk", base.section.printed).sections)).toEqual({ ops: [], diagnostics: [] });
  });
});
