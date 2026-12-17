/** F2: an op either reaches the declaration that was edited, or it is refused (06 N0). */
import { describe, expect, test } from "vitest";
import { runMove, runRename, runReorder } from "../../src/commands/edit.ts";
import { chain, errorCodes, lines, project, sub } from "./helpers.ts";

const color = lines('export type Color = "r";', "export const Color = { v: 1 };");
const other = "export const a = 1;\n";

describe("F2: edits that 0.1.0 applied to a different declaration now reach the right one (N1)", () => {
  test.each([
    ["doc on the second", color, sub("export const Color", "/** Doc. */\nexport const Color")],
    ["export the second", lines('type Color = "r";', "const Color = { v: 1 };"), sub("const Color", "export const Color")],
    ["doc on a setter", lines("export class K {", "  get x(): number { return 1; }", "  set x(v: number) {}", "}"), sub("  set x", "  /** S. */\n  set x")],
    ["parameter of a construct signature", lines("export interface F {", "  (n: number): void;", "  new (n: number): F;", "}"), sub("new (n: number)", "new (m: number)")],
    ["member of the second container", lines("export interface K { a: 1 }", "export class K {", "  m() {}", "}"), sub("  m() {}", "  /** M. */\n  m() {}")],
    ["doc on a declare module that shares a name", lines('declare module "x" {}', "export function x() {}"), sub("declare module", "/** Doc. */\ndeclare module")],
    ["rename both declarations of a merged name", color, chain(sub("type Color", "type Hue[was Color]"), sub("const Color", "const Hue[was Color]"))],
    ["move both declarations of a merged name", color, chain(sub(color, ""), sub("export const a = 1;", `export const a = 1;\n${color}`))],
  ])("%s", async (_name, source, edit) => {
    const p = project({ "a.ts": source, "b.ts": other });
    await p.refresh();
    p.edit(edit);
    const { report, intended, actual } = await p.applyAndReoutline({ verify: "full" });
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });
});

describe("F2: TypeScript merges declarations of one name, so they change together or not at all", () => {
  test.each([
    ["rename the second", color, sub("const Color", "const Hue[was Color]"), "merged-declaration"],
    ["rename the first", color, sub("type Color", "type Hue[was a.ts:Color]"), "merged-declaration"],
    ["rename a later binding of a multi-name statement", lines('export type two = "r";', "export const one = 1, two = 2;"), sub("two = 2", "deux[was two] = 2"), "merged-declaration"],
    ["move the second", color, chain(sub("export const Color = { v: 1 };", ""), sub("export const a = 1;", "export const a = 1;\nexport const Color = { v: 1 };")), "move-merged-declaration"],
    ["move the first", color, chain(sub('export type Color = "r";\n', ""), sub("export const a = 1;", 'export const a = 1;\nexport type Color = "r";')), "move-merged-declaration"],
  ])("%s", async (_name, source, edit, code) => {
    const p = project({ "a.ts": source, "b.ts": other });
    await p.refresh();
    p.edit(edit);
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual([code]);
    expect(p.everything()).toEqual(before);
  });
});

describe("F2: what reaches the right declaration keeps working", () => {
  test("doc on the first of two", async () => {
    const p = project({ "a.ts": color });
    await p.refresh();
    p.edit(sub("export type Color", "/** Doc. */\nexport type Color"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(`/** Doc. */\n${color}`);
  });

  const twins = lines("namespace N {", "  export const a = 1;", "}", "namespace N {", "  export const b = 2;", "}");
  test.each([
    ["doc", (t: string) => t.replace("namespace N", "/** First. */\nnamespace N"), "/** First. */\nnamespace N {\n  export const a = 1;"],
    ["export", (t: string) => t.replace("namespace N", "export namespace N"), "export namespace N {\n  export const a = 1;"],
  ])("%s on the first of two that look the same in the outline", async (_name, edit, expected) => {
    const p = project({ "a.ts": twins });
    await p.refresh();
    p.edit(edit);
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toContain(expected);
  });

  test("doc on the first of two members that look the same", async () => {
    const p = project({ "a.ts": lines("export interface S {", "  on(): void;", "  x: 1;", "  on(): void;", "}") });
    await p.refresh();
    p.edit((t) => t.replace("  on(): void;", "  /** First. */\n  on(): void;"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toContain("{\n  /** First. */\n  on(): void;\n  x: 1;");
  });

  test("doc on a getter that has a setter", async () => {
    const p = project({ "a.ts": lines("export class K {", "  get x(): number { return 1; }", "  set x(v: number) {}", "}") });
    await p.refresh();
    p.edit(sub("  get x", "  /** G. */\n  get x"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toContain("  /** G. */\n  get x");
  });

  test("moved code that needs a shared name gets the value exported, not only the type", async () => {
    const p = project({ "a.ts": lines('type Color = "r";', "const Color = { v: 1 };", "export function read() {", "  return Color.v;", "}"), "b.ts": other });
    await p.refresh();
    p.edit(chain(sub("export function read() {…}", ""), sub("export const a = 1;", "export const a = 1;\nexport function read() {…}")));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("a.ts")).toContain("export const Color = { v: 1 };");
  });

  test("edit commands don't pick one of several silently", async () => {
    const p = project({ "a.ts": `${color}export const z = 1;\n`, "b.ts": other });
    await p.refresh();
    const before = p.outline();
    await expect(runRename(p.cfg, "a.ts#Color", "Hue")).rejects.toThrow("more than once");
    await expect(runMove(p.cfg, "a.ts#Color", "b.ts")).rejects.toThrow("more than once");
    await expect(runReorder(p.cfg, "a.ts", "z", { before: "Color" })).rejects.toThrow("more than once");
    expect(p.outline()).toBe(before);
  });
});
