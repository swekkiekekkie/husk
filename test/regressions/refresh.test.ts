/** F13: refresh never discards an edit because the section went stale (06 §6.2, N0). */
import fc from "fast-check";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runOutline } from "../../src/commands/outline.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { bodyHash } from "../../src/core/outline/print.ts";
import { resolveConfig } from "../../src/core/project/config.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { errorCodes, lines, project, sub } from "./helpers.ts";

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

describe("F14: a move out of a section left out of the outline", () => {
  test("survives a refresh, and the section stays out until the move is applied", async () => {
    const p = project({ "a.ts": lines("export const x = 1;", "export const y = 2;"), "b.ts": lines("export const b = 1;") });
    await p.refresh();
    p.edit((t) => t.replace(/\/\/ @file a\.ts[^\n]*\n(?:[^\n]+\n)*/, "").replace("export const b = 1;", "export const b = 1;\nexport const x = 1;"));
    const planned = (await runPlan(p.cfg)).plan.ops.map((o) => o.op);
    expect(planned).toEqual(["move"]);
    await p.refresh();
    expect(p.outline()).not.toContain("// @file a.ts");
    expect((await runPlan(p.cfg)).plan.ops.map((o) => o.op)).toEqual(planned);
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export const y = 2;"));
    expect(p.outline()).toContain("// @file a.ts");
  });
});

describe("F17, F20: the refresh after apply", () => {
  const files = { "a.ts": lines("export function f() {}", "export const z = 1;") };
  const rename = sub("function f(", "function g[was f](");

  test("comes after postApply, so a formatter doesn't leave the outlines stale", async () => {
    const p = project(files, { hooks: { postApply: "printf 'export const formatted = 1;\\n' >> a.ts" } });
    await p.refresh();
    p.edit(rename);
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toContain("formatted");
    expect((await runOutline(p.cfg, { check: true })).stale).toEqual([]);
  });

  test("runs no postOutline hook", async () => {
    const p = project(files, { hooks: { postOutline: "echo ran >> outline-hook.txt" } });
    await p.refresh();
    rmSync(join(p.root, "outline-hook.txt"), { force: true });
    p.edit(rename);
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(() => p.read("outline-hook.txt")).toThrow();
  });
});

describe("N3 gate: refresh never changes an edited section (06 §6.2, A7)", () => {
  const sources = {
    "a.ts": "/** A. */\nexport const a = 1;\nexport function f(x: number) {\n  return x;\n}\n",
    "b.ts": 'import { a } from "./a";\nexport class B {\n  m() {\n    return a;\n  }\n  n = 2;\n}\n',
    "c.ts": "export interface C {\n  c: string;\n}\nexport type D = C;\n",
  };
  const paths = Object.keys(sources);
  /** Ways to edit a section's lines; some leave it unparseable, which refresh must survive too. */
  const edits: Array<(body: string[], w: string, at: number) => void> = [
    (b, w, at) => b.splice(at % (b.length + 1), 0, `// note ${w}`),
    (b, w, at) => b.splice(at % (b.length + 1), 0, `/** ${w} */`),
    (b, _w, at) => b.length > 0 && b.splice(at % b.length, 1),
    (b, _w, at) => b.length > 0 && b.splice(at % b.length, 0, b[at % b.length]!),
    (b, w, at) => b.length > 0 && (b[at % b.length] = b[at % b.length]!.replace(/\b([a-z])\b/, `${w}[was $1]`)),
  ];
  /** Things that happen to the project between the edit and the refresh. */
  const changes: Array<(p: P, file: string, w: string) => P["cfg"] | void> = [
    (p, file, w) => p.write(file, `${p.read(file)}export const ${w}_x = 1;\n`),
    (p, file) => rmSync(join(p.root, file)),
    (p, file) => renameSync(join(p.root, file), join(p.root, `moved-${file}`)),
    (p) => resolveConfig(p.root, { layout: "single", maxInitChars: 3 }),
    (p, file) => resolveConfig(p.root, { layout: "single", exclude: [file] }),
    () => undefined,
  ];

  test("property", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ file: fc.nat(), edit: fc.nat(), at: fc.nat(), word: fc.stringMatching(/^[a-z]{1,6}$/) }), { minLength: 1, maxLength: 3 }),
        fc.array(fc.record({ file: fc.nat(), change: fc.nat(), word: fc.stringMatching(/^[a-z]{1,6}$/) }), { maxLength: 3 }),
        async (sectionEdits, projectChanges) => {
          const p = project({ ...sources });
          await p.refresh();
          // Edit sections in place.
          let text = p.outline();
          for (const e of sectionEdits) {
            const path = paths[e.file % paths.length]!;
            const parsed = parseOutline("o", text);
            const i = parsed.sections.findIndex((s) => s.path === path);
            if (i < 0) continue;
            const raw = parsed.raw[i]!;
            const [header, ...body] = raw.split("\n");
            edits[e.edit % edits.length]!(body, e.word, e.at);
            text = text.replace(raw, [header, ...body].join("\n"));
          }
          p.write("husk/outline.husk", text);
          const parsed = parseOutline("o", text);
          const edited = parsed.raw.filter((raw, i) => parsed.sections[i]!.bodyHash !== bodyHash(raw));
          // Change the project, then refresh twice.
          let cfg = p.cfg;
          for (const c of projectChanges) {
            const file = paths[c.file % paths.length]!;
            if (!existsSync(join(p.root, file))) continue;
            cfg = changes[c.change % changes.length]!(p, file, c.word) ?? cfg;
          }
          for (let i = 0; i < 2; i++) {
            await runOutline(cfg);
            const now = parseOutline("o", p.outline());
            const kept = new Set(now.raw);
            for (const raw of edited) expect(kept.has(raw) || p.outline() === text, `edited section lost or changed:\n${raw}`).toBe(true);
          }
        },
      ),
      { numRuns: 120, seed: 3 },
    );
  });
});
