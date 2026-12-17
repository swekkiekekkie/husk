/** F13: refresh never discards an edit because the section went stale (06 §6.2, N0). */
import fc from "fast-check";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runOutline } from "../../src/commands/outline.ts";
import { resolveConfig } from "../../src/project/config.ts";
import { project, sub } from "./helpers.ts";

const A = "export const a = 1;\n";
const mine = sub("export const a", "/** Mine. */\nexport const a");
type P = ReturnType<typeof project>;

const causes: Array<[string, (p: P) => P["cfg"]]> = [
  ["its source changed", (p) => (p.write("a.ts", `${A}export const b = 2;\n`), p.cfg)],
  ["a render option changed", (p) => resolveConfig(p.root, { layout: "single", maxInitChars: 5 })],
  ["its source was renamed", (p) => (renameSync(join(p.root, "a.ts"), join(p.root, "c.ts")), p.cfg)],
  ["its source was deleted", (p) => (rmSync(join(p.root, "a.ts")), p.cfg)],
  ["its source was excluded", (p) => resolveConfig(p.root, { layout: "single", exclude: ["a.ts"] })],
];
/** Outlines written by 0.1.0 have no body hash. */
const asV1 = (t: string) => t.replace(/ #([0-9a-f]+)\.[0-9a-f]+$/gm, " #$1");

describe("F13", () => {
  test.each(causes)("an edited section is kept when %s", async (_name, cause) => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.edit(mine);
    const cfg = cause(p);
    for (let i = 0; i < 2; i++) {
      const r = await runOutline(cfg);
      expect(p.outline()).toContain("/** Mine. */");
      expect(r.exitCode).toBe(0);
      expect(r.diagnostics.map((d) => d.code)).toEqual(["section-conflict"]);
    }
  });

  test.each(causes)("an untouched section follows the code when %s", async (_name, cause) => {
    const p = project({ "a.ts": A });
    await p.refresh();
    const cfg = cause(p);
    const r = await runOutline(cfg);
    expect(r.kept).toEqual([]);
    expect(r.diagnostics).toEqual([]);
    expect((await runOutline(cfg, { check: true })).exitCode).toBe(0);
  });

  test.each(causes)("an edit in a v1 outline is kept when %s", async (_name, cause) => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.write("husk/outline.husk", mine(asV1(p.outline())));
    const cfg = cause(p);
    await runOutline(cfg);
    expect(p.outline()).toContain("/** Mine. */");
  });

  test("an untouched v1 outline is upgraded in place", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    const v2 = p.outline();
    p.write("husk/outline.husk", asV1(v2));
    expect((await p.refresh()).kept).toEqual([]);
    expect(p.outline()).toBe(v2);
  });

  test("CRLF checkouts of untouched outlines are not edits", async () => {
    const p = project({ "a.ts": "/** A. */\nexport const a = 1;\n" });
    await p.refresh();
    p.write("husk/outline.husk", p.outline().replace(/\n/g, "\r\n"));
    p.write("a.ts", A);
    expect((await p.refresh()).kept).toEqual([]);
  });

  test("deleting a conflicting section is the way out", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.edit(mine);
    p.write("a.ts", `${A}export const b = 2;\n`);
    await p.refresh();
    p.edit((t) => t.slice(0, t.indexOf("// @file")));
    const r = await p.refresh();
    expect(r.kept).toEqual([]);
    expect(p.outline()).toContain("export const b = 2;");
  });

  test("a move survives when its target section goes stale", async () => {
    const p = project({ "a.ts": A, "b.ts": "export const z = 1;\n" });
    await p.refresh();
    p.edit((t) => t.replace("export const a = 1;\n", "").replace("export const z = 1;", "export const z = 1;\nexport const a = 1;"));
    p.write("b.ts", "export const z = 1;\nexport const y = 2;\n");
    await p.refresh();
    expect(p.outline()).toContain("export const z = 1;\nexport const a = 1;");
    expect(p.outline().match(/export const a = 1;/g)).toHaveLength(1);
  });

  test("any inserted text survives any source change: property", async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,8}$/), fc.nat({ max: 3 }), fc.nat(), async (word, cause, at) => {
        const p = project({ "a.ts": "/** A. */\nexport const a = 1;\nexport function f() {\n  return a;\n}\n" });
        await p.refresh();
        const l = p.outline().trimEnd().split("\n");
        const first = l.findIndex((x) => x.startsWith("// @file")) + 1;
        l.splice(first + (at % (l.length - first + 1)), 0, `// note ${word}`);
        p.write("husk/outline.husk", `${l.join("\n")}\n`);
        await runOutline(causes[cause]![1](p));
        expect(p.outline()).toContain(`// note ${word}`);
      }),
      { numRuns: 150, seed: 1 },
    );
  });
});
