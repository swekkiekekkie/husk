/** F1: a reorder is a permutation of the code, or it is refused (06 N0). */
import fc from "fast-check";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { chain, errorCodes, lines, project, sub } from "./helpers.ts";

describe("F1: reordering around repeated names", () => {
  test("a type and a const of one name both survive", async () => {
    const p = project({ "a.ts": lines('export type Color = "r";', "export const other = 1;", "export const Color = { v: 1 };", "export function z() {}") });
    await p.refresh();
    p.edit(chain(sub("export function z() {}", ""), sub("export type Color", "export function z() {}\nexport type Color")));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export function z() {}", 'export type Color = "r";', "export const other = 1;", "export const Color = { v: 1 };"));
  });

  test("adjacent declarations of one name", async () => {
    const p = project({ "a.ts": lines("export const Color = { v: 1 };", 'export type Color = "r";', "export function z() {}") });
    await p.refresh();
    p.edit(chain(sub("export function z() {}", ""), sub("export const Color", "export function z() {}\nexport const Color")));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export function z() {}", "export const Color = { v: 1 };", 'export type Color = "r";'));
  });

  test("non-adjacent overloads of an interface member", async () => {
    const p = project({ "a.ts": lines("export interface S {", "  get(a: string): string;", "  x: number;", "  get(a: number): number;", "  y: number;", "}") });
    await p.refresh();
    p.edit(chain(sub("  y: number;\n", ""), sub("  get(a: string)", "  y: number;\n  get(a: string)")));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export interface S {", "  y: number;", "  get(a: string): string;", "  x: number;", "  get(a: number): number;", "}"));
  });

  test("two static blocks", async () => {
    const p = project({ "a.ts": lines("function one() {}", "function two() {}", "export class K {", "  static { one(); }", "  m() {}", "  static { two(); }", "  n() {}", "}") });
    await p.refresh();
    p.edit(chain(sub("  n() {}\n", ""), sub("  m() {}", "  n() {}\n  m() {}")));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toContain("  static { one(); }\n  n() {}\n  m() {}\n  static { two(); }");
  });

  test("changing the relative order of declarations with one name (N1)", async () => {
    const p = project({ "a.ts": lines('export type Color = "r";', "export const Color = { v: 1 };") });
    await p.refresh();
    p.edit(chain(sub('export type Color = "r";\n', ""), sub("export const Color = { v: 1 };", 'export const Color = { v: 1 };\nexport type Color = "r";')));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export const Color = { v: 1 };", 'export type Color = "r";'));
  });

  test("two members that look the same keep their places, so swapped docs are doc edits (06 §5.3 rule 3)", async () => {
    const p = project({ "a.ts": lines("export interface S {", "  /** One. */", "  on(): void;", "  x: 1;", "  /** Two. */", "  on(): void;", "}") });
    await p.refresh();
    p.edit(chain(sub("/** One. */", "/** 1 */"), sub("/** Two. */", "/** One. */"), sub("/** 1 */", "/** Two. */")));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export interface S {", "  /** Two. */", "  on(): void;", "  x: 1;", "  /** One. */", "  on(): void;", "}"));
  });

  test("reading a value before its declaration is still caught when a type has the same name", async () => {
    const p = project({ "a.ts": lines("export const X = { v: 1 };", 'export type X = "x";', "export const use = X.v;") });
    await p.refresh();
    p.edit(chain(sub("export const use = X.v;", ""), sub("export const X", "export const use = X.v;\nexport const X")));
    expect(errorCodes(await p.apply())).toEqual(["eval-tdz"]);
  });
});

describe("F1: a reorder that would break the code is refused, and nothing is written", () => {
  test.each([
    ["enum members", lines("export enum E {", "  Red,", "  Green,", "}"), sub("  Red,\n  Green,", "  Green,\n  Red,")],
    ["enum members with values", lines("export enum E {", "  Red = 1,", "  Green = 2,", "}"), sub("  Red = 1,\n  Green = 2,", "  Green = 2,\n  Red = 1,")],
    [
      "a line comment that would swallow the next statement",
      "export const a = 1; export const b = 2; // c\nexport const d = 3;\n",
      chain(sub("export const a = 1;\n", ""), sub("export const b = 2;", "export const b = 2;\nexport const a = 1;")),
    ],
    [
      "statements that would fuse without a semicolon",
      lines("const a = String", ";[1].forEach(x => x)", "const z = 1"),
      chain(sub("const z = 1", ""), sub("const a", "const z = 1\nconst a")),
    ],
  ])("%s", async (_name, source, edit) => {
    const p = project({ "a.ts": source });
    await p.refresh();
    p.edit(edit);
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["cannot-reorder"]);
    expect(p.everything()).toEqual(before);
  });
});

describe("F1: property", () => {
  test("moving any declaration among repeated names keeps every statement exactly once", async () => {
    const decl = [
      (n: string) => `export type ${n} = "${n}";`,
      (n: string) => `export const ${n} = 1;`,
      (n: string) => `export interface ${n} { x: 1 }`,
      (n: string) => `export function ${n}() {}`,
      (n: string) => `namespace ${n} {}`,
    ];
    const statement = fc.tuple(fc.integer({ min: 0, max: decl.length - 1 }), fc.constantFrom("A", "B", "C")).map(([k, n]) => decl[k]!(n));
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(statement, { minLength: 2, maxLength: 7 }), fc.nat(), fc.nat(), async (stmts, i, j) => {
        const from = i % stmts.length;
        const moved = [...stmts];
        moved.splice(j % stmts.length, 0, ...moved.splice(from, 1));
        fc.pre(moved.join() !== stmts.join());
        const p = project({ "a.ts": lines(...stmts) });
        await p.refresh();
        p.write("husk/outline.husk", `${p.outline().split("\n").slice(0, 3).join("\n")}\n${lines(...moved)}`);
        const r = await p.apply();
        const parsed = (t: string) => ts.createSourceFile("a.ts", t, ts.ScriptTarget.Latest, true).statements.map((s) => s.getText());
        // Either exactly the requested order, or a refusal that left the file alone.
        expect(parsed(p.read("a.ts"))).toEqual(r.exitCode === 0 ? moved : stmts);
      }),
      { numRuns: 300, seed: 1 },
    );
    // Since N1 most of these cases apply instead of being refused at plan time as duplicate
    // names, and each apply builds a TypeScript program: about 200 ms each.
  }, 180_000);
});
