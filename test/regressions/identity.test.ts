/** N1: ops reach their subject by node identity, through every phase, and carry every binding. */
import { describe, expect, test } from "vitest";
import { chain, errorCodes, lines, project, sub } from "./helpers.ts";

describe("F3: a moved statement takes all its names along", () => {
  test("importers of a later binding are rewired too", async () => {
    const p = project({
      "a.ts": lines("export const one = 1, two = 2;", "export const keep = 0;"),
      "b.ts": lines("export const b = 0;"),
      "c.ts": lines('import { two } from "./a";', "export const c = two;"),
      "d.ts": lines('import * as a from "./a";', "export const d = a.two;"),
    });
    await p.refresh();
    p.edit(chain(sub("export const one = 1, two = 2;\n", ""), sub("export const b = 0;", "export const b = 0;\nexport const one = 1, two = 2;")));
    const { report, intended, actual } = await p.applyAndReoutline({ verify: "full" });
    expect(errorCodes(report)).toEqual([]);
    expect([actual["a.ts"], actual["b.ts"]]).toEqual([intended["a.ts"], intended["b.ts"]]);
    expect(p.read("c.ts")).toBe(lines('import { two } from "./b";', "export const c = two;"));
    expect(p.read("d.ts")).toContain('import { two } from "./b";');
  });

  test("a barrel that re-exports everything keeps exporting every name", async () => {
    const p = project({
      "a.ts": lines("export const one = 1, two = 2;", "export const keep = 0;"),
      "b.ts": lines("export const b = 0;"),
      "index.ts": lines('export * from "./a";'),
      "use.ts": lines('import { one, two } from "./index";', "export const u = one + two;"),
    });
    await p.refresh();
    p.edit(chain(sub("export const one = 1, two = 2;\n", ""), sub("export const b = 0;", "export const b = 0;\nexport const one = 1, two = 2;")));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("index.ts")).toContain("one");
    expect(p.read("index.ts")).toContain("two");
  });
});

describe("one declaration through every phase", () => {
  test("file rename, renames, a move in, an export change, a reorder and docs, in one plan", async () => {
    const p = project({
      "a.ts": lines("export function foo(x: number) {", "  return x;", "}", "export class K {", "  b() {}", "  a(n: number) {}", "}", "export const tail = 1;"),
      "b.ts": lines('import { foo } from "./a";', "export const q = () => foo(1);", "export const r = 2;"),
    });
    await p.refresh();
    p.edit(
      chain(
        sub("// @file a.ts", "// @file c.ts [was a.ts]"),
        sub("export function foo(x: number)", "/** Bar. */\nfunction bar[was foo](y[was x]: number)"),
        sub("  b() {}\n  a(n: number) {}", "  /** A. */\n  a(m: number) {}\n  bee[was b]() {}"),
        sub("export const q = () => foo(1);\n", ""),
        sub("export const tail = 1;", "export const q = () => bar(1);\nexport const tail = 1;"),
      ),
    );
    const { report, intended, actual } = await p.applyAndReoutline({ verify: "full" });
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });

  test("a doc on a declaration that a move puts above its namesake", async () => {
    const p = project({ "a.ts": lines('declare module "x" {}', "export const z = 1;"), "b.ts": lines("export function x() {}", "export const y = 1;") });
    await p.refresh();
    p.edit(chain(sub("export function x() {}\n", ""), sub('declare module "x" {}', '/** Moved. */\nexport function x() {}\n/** Stayed. */\ndeclare module "x" {}')));
    const { report, intended, actual } = await p.applyAndReoutline();
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });

  test("moving a declaration next to its namesake merges them, so it is refused", async () => {
    const p = project({ "a.ts": lines("export interface K { a: 1 }", "export const z = 1;"), "b.ts": lines("export interface K { b: 1 }") });
    await p.refresh();
    p.edit(chain(sub("export interface K { b: 1 }\n", ""), sub("export const z = 1;", "export const z = 1;\nexport interface K { b: 1 }")));
    expect(errorCodes(await p.apply())).toEqual(["move-name-conflict"]);
  });
});

describe("found while writing N1: moving code into the file it imports from", () => {
  const files = (imp: string, use: string) => ({
    "a.ts": lines("export function foo(x: number) {", "  return x;", "}", "export const tail = 1;"),
    "b.ts": lines(imp, `export const q = () => ${use}(1);`, "export const r = 2;"),
  });
  const move = (use: string) => chain(sub(`export const q = () => ${use}(1);\n`, ""), sub("export const tail = 1;", `export const q = () => ${use}(1);\nexport const tail = 1;`));

  test("works, and the import goes (0.2.0 refused it as a name conflict)", async () => {
    const p = project(files('import { foo } from "./a";', "foo"));
    await p.refresh();
    p.edit(chain(move("foo"), sub("export function foo(x: number)", "export function bar[was foo](x: number)")));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export function bar(x: number) {", "  return x;", "}", "export const q = () => bar(1);", "export const tail = 1;"));
    expect(p.read("b.ts")).toBe(lines("export const r = 2;"));
  });

  test.each([
    ["an alias", 'import { foo as f } from "./a";', "f"],
    ["a namespace import", 'import * as a from "./a";', "a.foo"],
  ])("through %s, it is refused", async (_name, imp, use) => {
    const p = project(files(imp, use));
    await p.refresh();
    p.edit(move(use));
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["move-self-import"]);
    expect(p.everything()).toEqual(before);
  });
});

describe("members of one name are one symbol", () => {
  const overloads = lines("export interface S {", "  get(a: string): string;", "  x: number;", "  get(a: number): number;", "}");

  test("renaming only one of them is refused", async () => {
    const p = project({ "a.ts": overloads });
    await p.refresh();
    p.edit(sub("  get(a: string)", "  fetch[was get](a: string)"));
    expect(errorCodes(await p.apply())).toEqual(["inconsistent-intent"]);
  });

  test("renaming all of them works", async () => {
    const p = project({ "a.ts": overloads });
    await p.refresh();
    p.edit(chain(sub("  get(a: string)", "  fetch[was get](a: string)"), sub("  get(a: number)", "  fetch[was get](a: number)")));
    const { report, intended, actual } = await p.applyAndReoutline();
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });
});

describe("found while writing N1: names that are also keywords", () => {
  test.each([
    ["a method called delete", lines("export class K {", "  delete(id: string) {}", "}"), sub("  delete(id", "  remove[was delete](id")],
    ["a property called type", lines("export interface E {", "  type: string;", "}"), sub("  type: string", "  kind[was type]: string")],
    ["a parameter called of", lines("export function f(of: number) {", "  return of;", "}"), sub("f(of: number)", "f(count[was of]: number)")],
  ])("renaming %s (0.2.0 refused it as an unsupported edit)", async (_name, source, edit) => {
    const p = project({ "a.ts": source });
    await p.refresh();
    p.edit(edit);
    const { report, intended, actual } = await p.applyAndReoutline({ verify: "full" });
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });
});

test("moving a module augmentation is refused with a reason that fits", async () => {
  const p = project({ "a.ts": lines('declare module "./b" {', "  interface X { y: 1 }", "}", "export const z = 1;"), "b.ts": lines("export interface X { x: 1 }"), "c.ts": lines("export const c = 1;") });
  await p.refresh();
  p.edit(chain(sub('declare module "./b" {…}\n', ""), sub("export const c = 1;", 'export const c = 1;\ndeclare module "./b" {…}')));
  const r = await p.apply();
  expect(errorCodes(r)).toEqual(["cannot-move"]);
  expect(r.diagnostics[0]!.message).toContain("augmentation");
});

test("found while using husk on itself (N4): moving the first declaration below a file header, which the source still uses", async () => {
  const p = project({
    "id.ts": lines("/**", " * Header.", " */", "", "/** Doc. */", "export type Id = string;", "", "export function nid(): Id {", '  return "x";', "}"),
    "m.ts": lines('import type { Id } from "./id.ts";', "export interface M {", "  id: Id;", "}"),
    "tsconfig.json": '{ "compilerOptions": { "module": "nodenext", "moduleResolution": "nodenext", "allowImportingTsExtensions": true, "noEmit": true, "strict": true } }',
  });
  await p.refresh();
  p.edit((t) => t.replace("/** Doc. */\nexport type Id = string;\n", "").replace(/\/\/ @file m\.ts (#\S+)/, "// @file x/m2.ts [was m.ts] $1").replace("export interface M {", "/** Doc. */\nexport type Id = string;\nexport interface M {"));
  expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
  expect(p.read("id.ts")).toBe(lines("/**", " * Header.", " */", "", 'import type { Id } from "./x/m2.ts";', "", "export function nid(): Id {", '  return "x";', "}"));
  expect(p.read("x/m2.ts")).toBe(lines("/** Doc. */", "export type Id = string;", "", "export interface M {", "  id: Id;", "}"));
});

test("found while using husk on itself (N4): a new import in a file without imports follows the project's extension style", async () => {
  const p = project({
    "id.ts": lines("export type Id = string;", "export function nid(): Id {", '  return "x";', "}"),
    "m.ts": lines('import type { Id } from "./id.ts";', "export interface M {", "  id: Id;", "}"),
    "tsconfig.json": '{ "compilerOptions": { "module": "nodenext", "moduleResolution": "nodenext", "allowImportingTsExtensions": true, "noEmit": true, "strict": true } }',
  });
  await p.refresh();
  p.edit((t) => t.replace("export type Id = string;\n", "").replace("export interface M {", "export type Id = string;\nexport interface M {"));
  expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
  expect(p.read("id.ts")).toContain('import type { Id } from "./m.ts";');
});
