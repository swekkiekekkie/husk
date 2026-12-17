import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { diff } from "../../src/core/diff/diff.ts";
import type { Section } from "../../src/backend-api/model.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { printOutlineFile } from "../../src/core/outline/print.ts";
import { defaultRenderOptions } from "../../src/backends/typescript/syntax/render.ts";
import { formatOp } from "../../src/core/plan/format.ts";
import { baseSection } from "../../src/core/project/base.ts";

function setup(files: Record<string, string>) {
  const base: Section[] = Object.entries(files).map(([p, t]) => baseSection(p, t, defaultRenderOptions).section);
  const outline = printOutlineFile(base);
  return {
    base,
    outline,
    plan(edit: (outline: string) => string) {
      const parsed = parseOutline("o.husk", edit(outline));
      const p = diff(base, parsed.sections);
      return {
        ops: p.ops.map(formatOp).map((s) => s.replace(/ +/g, " ")),
        errors: [...parsed.diagnostics, ...p.diagnostics].filter((d) => d.severity === "error").map((d) => d.code),
        diagnostics: [...parsed.diagnostics, ...p.diagnostics],
      };
    },
  };
}

/** Replace exactly one occurrence (fails loudly if the needle is absent or ambiguous). */
function sub(needle: string, replacement: string) {
  return (text: string) => {
    const i = text.indexOf(needle);
    if (i < 0 || text.indexOf(needle, i + 1) >= 0) throw new Error(`needle must occur exactly once: ${needle}`);
    return text.slice(0, i) + replacement + text.slice(i + needle.length);
  };
}
const chain =
  (...fs: Array<(t: string) => string>) =>
  (t: string) =>
    fs.reduce((acc, f) => f(acc), t);

const user = {
  "src/user.ts": [
    "/** Get a user. */",
    "export function getUser(id: string): User {",
    "  return load(id);",
    "}",
    "export function listUsers(page: number, size: number): User[] {",
    "  return [];",
    "}",
    "function load(id: string): User {",
    "  return db[id];",
    "}",
    "",
  ].join("\n"),
  "src/util.ts": "export const VERSION = 1;\n",
};

describe("no edits", () => {
  test("P3: an unedited outline gives an empty plan", () => {
    const s = setup(user);
    expect(s.plan((t) => t)).toEqual({ ops: [], errors: [], diagnostics: [] });
  });

  test("a section left out of the outline means: untouched", () => {
    const s = setup(user);
    const r = s.plan((t) => t.slice(0, t.indexOf("// @file src/util.ts")));
    expect(r.ops).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  test("whitespace and formatting changes are not edits", () => {
    const s = setup(user);
    const r = s.plan(sub("export function getUser(id: string): User {…}", "export function getUser(\n  id: string,\n): User { … }"));
    expect(r).toMatchObject({ ops: [], errors: [] });
  });
});

describe("renames", () => {
  test("top-level rename with [was]", () => {
    const s = setup(user);
    expect(s.plan(sub("function getUser(", "function fetchUser[was getUser](")).ops).toEqual(["rename src/user.ts:getUser → fetchUser"]);
  });

  test("a rename without [was] is a create plus a delete, both refused", () => {
    const s = setup(user);
    const r = s.plan(sub("function getUser(", "function fetchUser("));
    expect(r.errors).toEqual(["create-unsupported", "delete-unsupported"]);
    expect(r.diagnostics.find((d) => d.code === "create-unsupported")!.fix).toBe("if this is a rename, write `fetchUser[was oldName]`; otherwise remove it from the outline");
  });

  test("swap and chain via [was]", () => {
    const s = setup({ "a.ts": "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n" });
    expect(s.plan(chain(sub("const a =", "const b[was a] ="), sub("const b =", "const a[was b] ="))).ops).toEqual(["rename a.ts:a → b", "rename a.ts:b → a"]);
    const r = s.plan(chain(sub("const a =", "const b[was a] ="), sub("const b =", "const c[was b] ="), sub("export const c = 3;\n", "")));
    expect(r.ops).toEqual(["rename a.ts:a → b", "rename a.ts:b → c"]);
    expect(r.errors).toEqual(["delete-unsupported"]); // the old `c` vanished
  });

  test("renaming a declaration renames its mentions in other outline text", () => {
    const s = setup({ "a.ts": "export class Service {}\nexport default Service;\nexport const s: Service = new Service();\n" });
    const r = s.plan(chain(sub("class Service", "class UserService[was Service]"), sub("default Service;", "default UserService;"), sub("const s: Service = new Service()", "const s: UserService = new UserService()")));
    expect(r).toMatchObject({ ops: ["rename a.ts:Service → UserService"], errors: [] });
  });

  test("one of several names in a variable statement", () => {
    const s = setup({ "a.ts": "export const a = 1, b = 2;\n" });
    expect(s.plan(sub("b = 2", "c[was b] = 2")).ops).toEqual(["rename a.ts:b → c"]);
  });

  test("errors: was mismatch, duplicate claim, unknown was", () => {
    const s = setup(user);
    expect(s.plan(sub("function getUser(", "function fetchUser[was nope](")).errors).toContain("unknown-was");
    expect(s.plan(chain(sub("function getUser(", "function a[was getUser]("), sub("function listUsers(", "function b[was getUser]("))).errors).toContain("duplicate-claim");
  });
});

describe("parameters", () => {
  test("positional rename, [was] optional", () => {
    const s = setup(user);
    expect(s.plan(sub("getUser(id: string)", "getUser(userId: string)")).ops).toEqual(["rename-param src/user.ts:getUser(id) → userId"]);
    expect(s.plan(sub("getUser(id: string)", "getUser(userId[was id]: string)")).ops).toEqual(["rename-param src/user.ts:getUser(id) → userId"]);
  });

  test("a wrong [was] on a parameter is refused", () => {
    const s = setup(user);
    expect(s.plan(sub("getUser(id: string)", "getUser(userId[was x]: string)")).errors).toEqual(["was-mismatch"]);
  });

  test("adding, removing or reordering parameters is refused", () => {
    const s = setup(user);
    expect(s.plan(sub("listUsers(page: number, size: number)", "listUsers(page: number)")).errors).toEqual(["signature-change-unsupported"]);
  });

  test("per overload signature", () => {
    const s = setup({ "a.ts": "export function f(a: string): void;\nexport function f(a: number, b: number): void;\nexport function f(a: any, b?: any) {}\n" });
    expect(s.plan(sub("f(a: number, b: number)", "f(x: number, b: number)")).ops).toEqual(["rename-param a.ts:f(a) → x (signature 2)"]);
  });

  test("arrow-function constants and constructors", () => {
    const s = setup({ "a.ts": "export const h = (req: Req) => {\n  go(req);\n};\nexport class C {\n  constructor(db: Db) {\n    this.db = db;\n  }\n}\n" });
    expect(s.plan(chain(sub("(req: Req)", "(request: Req)"), sub("constructor(db: Db)", "constructor(database: Db)"))).ops).toEqual([
      "rename-param a.ts:h(req) → request",
      "rename-param a.ts:C#constructor(db) → database",
    ]);
  });
});

describe("moves and reorders", () => {
  test("cut and paste to the end of another file: a move, no reorder", () => {
    const s = setup(user);
    const r = s.plan(chain(sub("function load(id: string): User {…}\n", ""), sub("export const VERSION = 1;", "export const VERSION = 1;\nfunction load(id: string): User {…}")));
    expect(r).toMatchObject({ ops: ["move src/user.ts:load → src/util.ts"], errors: [] });
  });

  test("pasting at the start of the target adds a reorder", () => {
    const s = setup(user);
    const r = s.plan(chain(sub("function load(id: string): User {…}\n", ""), sub("export const VERSION = 1;", "function load(id: string): User {…}\nexport const VERSION = 1;")));
    expect(r.ops).toEqual(["move src/user.ts:load → src/util.ts", "reorder src/util.ts [load, VERSION]"]);
  });

  test("move to a new file", () => {
    const s = setup(user);
    const r = s.plan((t) => `${sub("function load(id: string): User {…}\n", "")(t)}\n// @file src/db/load.ts\nfunction load(id: string): User {…}\n`);
    expect(r).toMatchObject({ ops: ["move src/user.ts:load → src/db/load.ts"], errors: [] });
  });

  test("move + rename + export in one edit", () => {
    const s = setup(user);
    const r = s.plan((t) => `${sub("function load(id: string): User {…}\n", "")(t)}\n// @file src/db/load.ts\nexport function loadUser[was load](id: string): User {…}\n`);
    expect(r.ops).toEqual(["rename src/user.ts:load → loadUser", "move src/user.ts:load → src/db/load.ts", "export src/user.ts:load no → named"]);
  });

  test("reorder within a file", () => {
    const s = setup(user);
    const r = s.plan(chain(sub("export function listUsers(page: number, size: number): User[] {…}\n", ""), sub("/** Get a user. */", "export function listUsers(page: number, size: number): User[] {…}\n/** Get a user. */")));
    expect(r.ops).toEqual(["reorder src/user.ts [listUsers, getUser, load]"]);
  });

  test("same name in two files: moving one needs no qualifier, unless both move", () => {
    const files = { "a.ts": "export function foo() {}\n", "b.ts": "export function foo() {}\n", "c.ts": "export const x = 1;\n" };
    const s = setup(files);
    const one = s.plan(chain((t) => t.replace(/(\/\/ @file a\.ts #[0-9a-f.]+\n)export function foo\(\) \{\}\n/, "$1"), sub("export const x = 1;", "export const x = 1;\nexport function foo() {}")));
    expect(one).toMatchObject({ ops: ["move a.ts:foo → c.ts"], errors: [] });

    const both = s.plan((t) => t.replace(/export function foo\(\) \{\}\n/g, "").replace("export const x = 1;", "export const x = 1;\nexport function foo() {}\nexport function bar[was b.ts:foo]() {}"));
    expect(both.errors).toEqual([]);
    expect(both.ops).toEqual(["rename b.ts:foo → bar", "move a.ts:foo → c.ts", "move b.ts:foo → c.ts"]);

    const ambiguous = s.plan((t) => t.replace(/export function foo\(\) \{\}\n/g, "").replace("export const x = 1;", "export const x = 1;\nexport function foo() {}\nexport function foo2() {}"));
    expect(ambiguous.errors).toContain("ambiguous-move");
    expect(ambiguous.diagnostics.find((d) => d.code === "ambiguous-move")!.fix).toBe("write `foo[was <path>:foo]` to say which one moves here, e.g. `foo[was a.ts:foo]`");
  });
});

describe("files", () => {
  test("rename a file, and move into the renamed file", () => {
    const s = setup(user);
    const r = s.plan(chain(sub("// @file src/util.ts", "// @file src/shared/util.ts [was src/util.ts]"), sub("function load(id: string): User {…}\n", ""), sub("export const VERSION = 1;", "export const VERSION = 1;\nfunction load(id: string): User {…}")));
    expect(r.ops).toEqual(["file src/util.ts → src/shared/util.ts", "move src/user.ts:load → src/shared/util.ts"]);
  });

  test("stale, unknown and conflicting sections", () => {
    const s = setup(user);
    const stale = (t: string) => t.replace(/(\/\/ @file src\/util\.ts #)[0-9a-f]+/, "$100000000");
    // Out of date but untouched: it holds no edits, so the plan leaves it out.
    expect(s.plan(stale)).toMatchObject({ errors: [], ops: [] });
    // Out of date and edited: refused.
    expect(s.plan((t) => stale(t).replace(/(\/\/ @file src\/util\.ts #00000000\.)[0-9a-f]+/, "$1ffffffff")).errors).toEqual(["stale-section"]);
    expect(s.plan(sub("// @file src/util.ts", "// @file src/user.ts [was src/util.ts]")).errors).toContain("duplicate-section");
    expect(s.plan((t) => `${t}\n// @file src/util.ts\n`).errors).toContain("duplicate-section");
    expect(s.plan((t) => t.replace(/\/\/ @file src\/util\.ts #[0-9a-f.]+/, "// @file src/util.ts")).errors).toEqual(["new-file-exists"]);
  });

  test("re-exports are read-only", () => {
    const s = setup({ "index.ts": 'export * from "./a";\nexport const x = 1;\n' });
    expect(s.plan(sub("// @reexports * from ./a", "// @reexports * from ./b")).errors).toEqual(["reexports-edited"]);
  });
});

describe("docs and exports", () => {
  test("edit, add and remove docs", () => {
    const s = setup(user);
    expect(s.plan(sub("/** Get a user. */", "/** Fetch a user by id. */")).ops).toEqual(["doc src/user.ts:getUser"]);
    expect(s.plan(sub("/** Get a user. */\n", "")).ops).toEqual(["doc src/user.ts:getUser (removed)"]);
    expect(s.plan(sub("function load(", "/** Internal. */\nfunction load(")).ops).toEqual(["doc src/user.ts:load"]);
  });

  test("export toggles", () => {
    const s = setup(user);
    expect(s.plan(sub("export function listUsers", "function listUsers")).ops).toEqual(["export src/user.ts:listUsers named → no"]);
    expect(s.plan(sub("export function listUsers", "export default function listUsers")).ops).toEqual(["export src/user.ts:listUsers named → default"]);
  });
});

describe("unsupported edits", () => {
  test("type change, with the original text in the fix", () => {
    const s = setup(user);
    const r = s.plan(sub("getUser(id: string): User", "getUser(id: number): User"));
    expect(r.errors).toEqual(["unsupported-edit"]);
    const d = r.diagnostics[0]!;
    expect(d.message).toContain("`string` became `number`");
    expect(d.fix).toBe("restore the original text: export function getUser(id: string): User {…}");
    expect(d.line).toBe(5);
  });

  test("filling in an elided body or initializer", () => {
    const s = setup(user);
    expect(s.plan(sub("getUser(id: string): User {…}", "getUser(id: string): User { return x; }")).errors).toEqual(["unsupported-edit"]);
  });

  test("changing a declaration's kind", () => {
    const s = setup(user);
    expect(s.plan(sub("export const VERSION = 1;", "export function VERSION() {}")).errors).toEqual(["unsupported-edit"]);
  });

  test("statements are pinned", () => {
    const s = setup({ "a.ts": "export const a = 1;\napp.use(a);\n" });
    expect(s.plan(sub("app.use(a);", "app.use(a, b);")).errors).toEqual(["stmt-edited"]);
    expect(s.plan(sub("app.use(a);\n", "")).errors).toEqual(["stmt-edited"]);
    expect(s.plan(sub("app.use(a);", "app.use(a);\nfoo();")).errors).toEqual(["stmt-edited"]);
    // renaming a declaration the statement mentions is fine
    expect(s.plan(chain(sub("const a =", "const b[was a] ="), sub("app.use(a)", "app.use(b)")))).toMatchObject({ ops: ["rename a.ts:a → b"], errors: [] });
  });
});

describe("members", () => {
  const cls = {
    "a.ts": [
      "export class Repo {",
      "  /** Find. */",
      "  find(id: string): Row {",
      "    return this.rows[id];",
      "  }",
      "  static create(): Repo {",
      "    return new Repo();",
      "  }",
      "  get size(): number {",
      "    return 0;",
      "  }",
      "  set size(v: number) {}",
      "}",
      "export interface Row {",
      "  id: string;",
      "  name: string;",
      "}",
      "export enum Color { Red, Green }",
      "",
    ].join("\n"),
  };

  test("rename methods, static members, interface properties and enum members", () => {
    const s = setup(cls);
    const r = s.plan(chain(sub("  find(", "  findById[was find]("), sub("static create(", "static make[was create]("), sub("  name: string;", "  title[was name]: string;"), sub("Red,", "Crimson[was Red],")));
    expect(r.errors).toEqual([]);
    expect(r.ops).toEqual(["rename a.ts:Repo#find → findById", "rename a.ts:Repo.create → make", "rename a.ts:Row#name → title", "rename a.ts:Color#Red → Crimson"]);
  });

  test("accessor pairs rename together", () => {
    const s = setup(cls);
    expect(s.plan(chain(sub("get size(", "get count[was size]("), sub("set size(", "set count[was size](v: number) {}\n  //"))).ops).toEqual(["rename a.ts:Repo#size → count"]);
    expect(s.plan(sub("get size(", "get count[was size](")).errors).toEqual(["inconsistent-intent"]);
  });

  test("member reorder, member doc, member param rename", () => {
    const s = setup(cls);
    const r = s.plan(chain(sub("  id: string;\n  name: string;", "  name: string;\n  id: string;"), sub("/** Find. */", "/** Find one row. */"), sub("find(id: string)", "find(key: string)")));
    expect(r.errors).toEqual([]);
    expect(r.ops).toEqual(["rename-param a.ts:Repo#find(id) → key", "reorder a.ts:Row [name, id]", "doc a.ts:Repo#find"]);
  });

  test("members cannot be added, removed or changed", () => {
    const s = setup(cls);
    expect(s.plan(sub("  name: string;", "  name: string;\n  age: number;")).errors).toEqual(["create-unsupported"]);
    expect(s.plan(sub("  name: string;\n", "")).errors).toEqual(["delete-unsupported"]);
    expect(s.plan(sub("  name: string;", "  name: number;")).errors).toEqual(["unsupported-edit"]);
  });
});

describe("properties", () => {
  const names = ["alpha", "beta", "gamma", "delta", "eps", "zeta", "eta", "theta"];
  const files = {
    "a.ts": names.slice(0, 4).map((n) => `export function ${n}(x: number): number {\n  return x;\n}\n`).join(""),
    "b.ts": names.slice(4).map((n) => `export function ${n}(x: number): number {\n  return x;\n}\n`).join(""),
  };
  const s = setup(files);

  test("P4: random renamings (incl. swaps and chains) yield exactly those renames", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(names), fc.shuffledSubarray(names), (from, perm) => {
        // rename each `from[i]` to a target drawn from a permutation, which creates swaps and chains
        const targets = perm.slice(0, from.length);
        const pairs = from.map((f, i) => [f, targets[i] ?? `${f}2`] as const).filter(([f, t]) => f !== t);
        const finalNames = new Set(names.map((n) => pairs.find(([f]) => f === n)?.[1] ?? n));
        fc.pre(finalNames.size === names.length); // final names must be unique per declaration set
        const r = s.plan((t) => t.replace(/function (\w+)\(/g, (m, n: string) => {
          const p = pairs.find(([f]) => f === n);
          return p ? `function ${p[1]}[was ${n}](` : m;
        }));
        expect(r.errors).toEqual([]);
        expect([...r.ops].sort()).toEqual(pairs.map(([f, t]) => `rename ${names.indexOf(f) < 4 ? "a.ts" : "b.ts"}:${f} → ${t}`).sort());
      }),
      { numRuns: 200 },
    );
  });

  test("P5: random redistribution yields exactly the corresponding moves", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(names, { minLength: 8, maxLength: 8 }), fc.integer({ min: 0, max: 8 }), (order, cut) => {
        const body = (n: string) => `export function ${n}(x: number): number {…}`;
        const r = s.plan((t) => {
          const headers = [...t.matchAll(/\/\/ @file \S+ #[0-9a-f.]+/g)].map((m) => m[0]);
          return `${headers[0]}\n${order.slice(0, cut).map(body).join("\n")}\n\n${headers[1]}\n${order.slice(cut).map(body).join("\n")}\n`;
        });
        expect(r.errors).toEqual([]);
        const expected = order.flatMap((n, i) => {
          const from = names.indexOf(n) < 4 ? "a.ts" : "b.ts";
          const to = i < cut ? "a.ts" : "b.ts";
          return from === to ? [] : [`move ${from}:${n} → ${to}`];
        });
        expect(r.ops.filter((o) => o.startsWith("move")).sort()).toEqual(expected.sort());
      }),
      { numRuns: 200 },
    );
  });

  test("P6: removing any declaration is refused, never planned as a deletion", () => {
    fc.assert(
      fc.property(fc.constantFrom(...names), (n) => {
        const r = s.plan((t) => t.replace(new RegExp(`export function ${n}\\(x: number\\): number \\{…\\}\\n?`), ""));
        expect(r.errors).toEqual(["delete-unsupported"]);
      }),
    );
  });
});

describe("docs modulo renames (regression)", () => {
  const src = { "a.ts": "/** Returns the count. See {@link count}. */\nexport function count(): number {\n  return 1;\n}\n" };
  test("a renamed reference in {@link} is not a doc edit", () => {
    const s = setup(src);
    expect(s.plan(chain(sub("function count(", "function total[was count]("), sub("{@link count}", "{@link total}"))).ops).toEqual(["rename a.ts:count → total"]);
  });
  test("a prose edit that uses the new name IS a doc edit", () => {
    const s = setup(src);
    expect(s.plan(chain(sub("function count(", "function total[was count]("), sub("Returns the count.", "Returns the total."))).ops).toEqual(["rename a.ts:count → total", "doc a.ts:count"]);
  });
});

describe("telling declarations of one name apart (06 §5.3)", () => {
  const twins = { "a.ts": "export interface K {}\nexport const z = 1;\nexport interface K {}\n" };
  const nodes = (files: Record<string, string>, edit: (o: string) => string) => {
    const base: Section[] = Object.entries(files).map(([p, t]) => baseSection(p, t, defaultRenderOptions).section);
    const parsed = parseOutline("o.husk", edit(printOutlineFile(base)));
    return diff(base, parsed.sections).ops.map((o) => ("nodes" in o ? o.nodes : "node" in o ? [o.node] : []).map((n) => n.replace(/^.*:/, "")).join(","));
  };

  test("a [was] that can't tell which one is refused, and the fix says how to count", () => {
    const r = setup(twins).plan(sub("export interface K {}\nexport const z", "export interface J[was K] {}\nexport const z"));
    expect(r.errors[0]).toEqual("ambiguous-was");
    expect(r.diagnostics.find((d) => d.code === "ambiguous-was")?.fix).toContain("[was a.ts:K~1]");
  });

  test("~2 means the second declaration of the name in the file", () => {
    expect(nodes(twins, sub("export const z = 1;\nexport interface K {}", "export const z = 1;\nexport interface J[was a.ts:K~2] {}"))).toEqual(["2"]);
    expect(nodes(twins, sub("export interface K {}\nexport const z", "export interface J[was K~1] {}\nexport const z"))).toEqual(["0"]);
  });

  test("a count beyond the declarations is unknown", () => {
    expect(setup(twins).plan(sub("export interface K {}\nexport const z", "export interface J[was K~3] {}\nexport const z")).errors[0]).toEqual("unknown-was");
  });

  test("a kind tells them apart (rule 1), and so does the text (rule 2)", () => {
    const pair = { "a.ts": 'export type Color = "r";\nexport const Color = { v: 1 };\n' };
    expect(nodes(pair, sub("export const Color", "/** D. */\nexport const Color"))).toEqual(["1"]);
    const two = { "a.ts": "export interface K { a: 1 }\nexport interface K { b: 1 }\n" };
    expect(nodes(two, chain(sub("export interface K { a: 1 }\n", ""), sub("export interface K { b: 1 }", "export interface K { b: 1 }\nexport interface K { a: 1 }")))).toEqual(["1,0"]);
  });

  test("lookalikes keep their relative order (rule 3): a doc swap is two doc edits, not a reorder", () => {
    const r = setup({ "a.ts": "/** One. */\nexport interface K {}\nexport const z = 1;\n/** Two. */\nexport interface K {}\n" }).plan(
      chain(sub("/** One. */", "/** 1 */"), sub("/** Two. */", "/** One. */"), sub("/** 1 */", "/** Two. */")),
    );
    expect(r.errors).toEqual([]);
    expect(r.ops).toEqual(["doc a.ts:K", "doc a.ts:K"]);
  });
});
