/** F15 and 06 §6.1: every difference in an edited outline is an op, formatting, or an error. */
import { describe, expect, test } from "vitest";
import { runPlan } from "../../src/commands/plan.ts";
import { errorCodes, lines, project, sub } from "./helpers.ts";

const plan = async (files: Record<string, string>, edit: (t: string) => string) => {
  const p = project(files);
  await p.refresh();
  p.edit(edit);
  const r = await runPlan(p.cfg);
  return { codes: errorCodes(r.plan), ops: r.plan.ops.map((o) => o.op) };
};

describe("F15: edits that 0.2.0 didn't notice are refused now", () => {
  test.each([
    ["text after ${…} in a template that contains //", lines("export const u = `${1}://x`;"), sub("://x", "://y")],
    ["inside a regular expression with //", lines("export const r = /[//]x/;"), sub("/[//]x/", "/[//]y/")],
    ["a comment inside an interface", lines("export interface I {", "  a: 1; // one", "}"), sub("// one", "// two")],
    ["a comment in a signature", lines("export function f(/* in */ a: number) {", "  return a;", "}"), sub("/* in */", "/* out */")],
  ])("%s", async (_name, source, edit) => {
    expect((await plan({ "a.ts": source }, edit)).codes).toEqual(["unsupported-edit"]);
  });
});

describe("F15: doc edits that 0.2.0 didn't notice are applied now", () => {
  test("indentation inside a doc comment", async () => {
    const source = lines("/**", " * Example:", " *   f(1)", " */", "export function f(a: number) {", "  return a;", "}");
    const p = project({ "a.ts": source });
    await p.refresh();
    p.edit(sub(" *   f(1)", " *       f(1)"));
    const { report, intended, actual } = await p.applyAndReoutline();
    expect(errorCodes(report)).toEqual([]);
    expect(report.plan.ops.map((o) => o.op)).toEqual(["doc"]);
    expect(p.read("a.ts")).toContain(" *       f(1)\n");
    expect(actual).toEqual(intended);
  });

  test("a doc moved deeper keeps its own indentation", async () => {
    const source = lines("export class K {", "  /**", "   * One", "   *   two", "   */", "  m() {}", "}");
    const p = project({ "a.ts": source });
    await p.refresh();
    p.edit(sub("   *   two", "   *     two"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export class K {", "  /**", "   * One", "   *     two", "   */", "  m() {}", "}"));
  });
});

describe("formatting is still formatting", () => {
  test.each([
    ["whitespace", lines("export function f(a: number, b: number): number {", "  return a;", "}"), sub("(a: number, b: number)", "(a:number,  b: number)")],
    ["a trailing comma", lines("export function f(a: number, b: number): number {", "  return a;", "}"), sub("b: number)", "b: number,)")],
    ["trailing whitespace in a doc", lines("/** Doc. */", "export const x = 1;"), sub("/** Doc. */", "/** Doc. */   ")],
    ["a template with ${…}", lines("export const u = `a${1}b`;"), sub("`a${1}b`", "`a${ 1 }b`")],
  ])("%s", async (_name, source, edit) => {
    expect(await plan({ "a.ts": source }, edit)).toEqual({ codes: [], ops: [] });
  });
});

describe("comments travel with their member, as arrange moves them", () => {
  const src = lines("export interface I {", "  a: 1;", "  // about b", "  b: 2; // b's line", "}");

  test("a member moved with its comments", async () => {
    const p = project({ "a.ts": src });
    await p.refresh();
    p.edit((t) => t.replace("  // about b\n  b: 2; // b's line\n", "").replace("  a: 1;", "  // about b\n  b: 2; // b's line\n  a: 1;"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export interface I {", "  // about b", "  b: 2; // b's line", "  a: 1;", "}"));
  });

  test("a member moved without them is refused, not reported as a husk bug", async () => {
    const p = project({ "a.ts": src });
    await p.refresh();
    p.edit((t) => t.replace("  b: 2; // b's line\n", "").replace("  a: 1;", "  b: 2; // b's line\n  a: 1;"));
    expect(errorCodes(await p.apply())).toEqual(["unsupported-edit"]);
  });
});

describe("F16: paths with spaces and brackets", () => {
  test("are quoted in headers, and their sections can be edited and renamed", async () => {
    const p = project({ "my file.ts": lines("export function f() {}"), "use.ts": lines('import { f } from "./my file";', "export const u = f;") });
    const r = await p.refresh();
    expect(r.exitCode).toBe(0);
    expect(p.outline()).toMatch(/^\/\/ @file "my file\.ts" #/m);
    p.edit((t) => t.replace(/\/\/ @file "my file\.ts"/, '// @file "your [file].ts" [was "my file.ts"]').replace("function f(", "function g[was f]("));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("your [file].ts")).toBe(lines("export function g() {}"));
    expect(p.read("use.ts")).toContain('"./your [file]"');
    expect(p.outline()).toMatch(/^\/\/ @file "your \[file\]\.ts" #/m);
  });
});

describe("F21: a line of code that reads as husk's own", () => {
  test("makes that file unreadable, not the whole project", async () => {
    const p = project({ "a.ts": lines("/**", "// @file evil.ts", " */", "export const a = 1;"), "b.ts": lines("export const b = 1;") });
    const r = await p.refresh();
    expect(r.exitCode).toBe(0);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["unreadable-file"]);
    expect(p.outline()).toContain("// @unreadable a line of its code would read as husk's own: // @file evil.ts");
    expect(p.outline()).not.toMatch(/^\/\/ @file evil\.ts/m);
    p.edit(sub("export const b = 1;", "export const c[was b] = 1;"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("b.ts")).toBe(lines("export const c = 1;"));
  });
});

test("`// @wiring` is read like `// @reexports` (06 §4)", async () => {
  const p = project({ "a.ts": lines('export { x } from "./b";', "export const a = 1;"), "b.ts": lines("export const x = 1;") });
  await p.refresh();
  p.edit((t) => t.replace("// @reexports ", "// @wiring "));
  const r = await runPlan(p.cfg);
  expect(errorCodes(r.plan)).toEqual([]);
  expect(r.plan.ops).toEqual([]);
});

test("a comment written between declarations is refused, not dropped by the next refresh (06 §6.1)", async () => {
  const r = await plan({ "a.ts": lines("export const a = 1;", "export const b = 2;") }, sub("export const b", "// a note\nexport const b"));
  expect(r.codes).toEqual(["unsupported-edit"]);
});
