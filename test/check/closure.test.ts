/** Outline closure in apply (06 §9.2): the bugs it must stop, and the derived changes it must allow. */
import { describe, expect, test } from "vitest";
import { checkClosure } from "../../src/core/checks/closure.ts";
import type { Section } from "../../src/backend-api/model.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { printOutlineFile } from "../../src/core/outline/print.ts";
import { defaultRenderOptions } from "../../src/backends/typescript/syntax/render.ts";
import type { Op } from "../../src/core/plan/plan.ts";
import { baseSection } from "../../src/core/project/base.ts";

const source = 'export type Color = "r";\nexport const Color = { v: 1 };\nexport function f(a: number) {\n  return a;\n}\n';
const outlineOf = (text: string): Section => baseSection("a.ts", text, defaultRenderOptions).section;

/** Edit the outline of `source`, pretend the apply produced `result`, and check closure. */
function closure(edit: (o: string) => string, result: string, opts: { ops?: Op[]; written?: Array<{ start: number; end: number; reason: string }> } = {}) {
  const base = [outlineOf(source)];
  const edited = parseOutline("o.husk", edit(printOutlineFile(base))).sections;
  return checkClosure({
    base,
    edited,
    ops: opts.ops ?? [],
    outline: () => outlineOf(result),
    changed: new Set(["a.ts"]),
    written: () => opts.written ?? [],
    autoExported: new Set(),
  }).map((d) => d.message);
}

const docOnConst = (o: string) => o.replace("export const Color", "/** Doc. */\nexport const Color");

describe("closure stops", () => {
  test("a doc written on the wrong declaration", () => {
    expect(closure(docOnConst, `/** Doc. */\n${source}`)).toEqual([expect.stringContaining("item 1 (Color): its doc would differ")]);
  });

  test("a lost declaration", () => {
    expect(closure((o) => o, source.replace('export type Color = "r";\n', ""))).toEqual([expect.stringContaining("instead of 3")]);
  });

  test("a duplicated declaration", () => {
    expect(closure((o) => o, `${source}export const Color = { v: 1 };\n`)).toEqual([expect.stringContaining("instead of 3")]);
  });

  test("an export changed on the other declaration", () => {
    expect(closure((o) => o.replace("export const Color", "const Color"), source.replace("export type", "type"))).toEqual([expect.stringContaining('exported as "no"')]);
  });

  test("code changed without a phase that explains it, even where a doc was written", () => {
    const result = source.replace("return a;", "return a;").replace("(a: number)", "(a: string)");
    expect(closure((o) => o, result, { written: [{ start: 0, end: result.length, reason: "doc" }] })).toEqual([expect.stringContaining("would read `string`")]);
  });
});

describe("closure allows", () => {
  test("the edit as written", () => {
    expect(closure(docOnConst, source.replace("export const Color", "/** Doc. */\nexport const Color"))).toEqual([]);
  });

  test("renames the plan declares, wherever the outline still uses the old name", () => {
    const ops: Op[] = [{ op: "renameParam", node: "a.ts#x:2", file: "a.ts", owner: "f", signature: 0, index: 0, name: "a", to: "b" }];
    expect(closure((o) => o.replace("f(a: number)", "f(b[was a]: number)"), source.replace("(a: number)", "(b: number)").replace("return a", "return b"), { ops })).toEqual([]);
  });

  test("a change inside a declaration that a rename or move wrote into", () => {
    const result = source.replace("export const Color = { v: 1 };", "export const Color = { v: one };");
    const at = result.indexOf("one");
    expect(closure((o) => o, result, { written: [{ start: at, end: at + 3, reason: "rename" }] })).toEqual([]);
  });
});

describe("conservation for docs (06 §9.3)", async () => {
  const { docEditProblem, docEdits } = await import("../../src/backends/typescript/syntax/docs.ts");
  const { parseSource } = await import("../../src/backends/typescript/syntax/ast.ts");
  const text = "const a = 1;\n/** Old. */\nexport function f() {}\n";
  const sf = parseSource("a.ts", text);
  const node = sf.statements[1]!;
  const docStart = text.indexOf("/**");

  test("husk's own doc edits pass: replace, remove, add", () => {
    for (const doc of ["/** New. */", null]) expect(docEditProblem(sf, node, docEdits(sf, node, doc))).toBeUndefined();
    const bare = parseSource("b.ts", "export function g() {}\n");
    expect(docEditProblem(bare, bare.statements[0]!, docEdits(bare, bare.statements[0]!, "/** Added. */"))).toBeUndefined();
  });

  test.each([
    ["text outside the doc", [{ start: 0, end: 5, text: "let" }], "outside the doc"],
    ["code where the doc goes", [{ start: docStart, end: docStart + 11, text: "/** D. */ f();" }], "single doc comment"],
    ["two doc comments", [{ start: docStart, end: docStart + 11, text: "/** A. */\n/** B. */" }], "single doc comment"],
  ])("refuses %s", (_name, edits, problem) => {
    expect(docEditProblem(sf, node, edits)).toContain(problem);
  });
});
