import { describe, expect, test } from "vitest";
import { parseOutline } from "../../src/core/outline/parse.ts";

const parse = (body: string, header = "// @file src/a.ts #00000000") => parseOutline("x.husk", `// banner\n\n${header}\n${body}\n`);
const codes = (r: ReturnType<typeof parse>) => r.diagnostics.map((d) => d.code);

describe("sections", () => {
  test("header fields", () => {
    const r = parseOutline("x.husk", "// @file src/b.ts [was src/a.ts] #abcd1234\n// @reexports * from ./x; { a } from ./y\nexport const a = 1;\n\n// @file src/new.ts\n");
    expect(r.diagnostics).toEqual([]);
    expect(r.sections.map((s) => [s.path, s.wasPath, s.hash, s.reexports])).toEqual([
      ["src/b.ts", "src/a.ts", "abcd1234", ["* from ./x", "{ a } from ./y"]],
      ["src/new.ts", undefined, null, []],
    ]);
  });

  test.each([
    ["code before the first header", "const x = 1;\n// @file a.ts #00000000\n", "outside-section"],
    ["malformed header", "// @file\n", "bad-section-header"],
    ["duplicate section", "// @file a.ts #1\n// @file a.ts #1\n", "duplicate-section"],
  ])("%s", (_n, text, code) => {
    expect(parseOutline("x.husk", text).diagnostics.map((d) => d.code)).toContain(code);
  });
});

describe("items", () => {
  test("kinds, names, exports, params, members", () => {
    const r = parse(
      [
        "/** doc */",
        "export function f(a: number, { b, c }: O): void {…}",
        "export const g = (x: string) => {…};",
        "const [p, q] = …;",
        "export default class {",
        "  static s = 1;",
        "  #priv = 2;",
        "  m(a: number): void;",
        "  m(a: string, b: number): void;",
        "}",
        "interface I { a: string; m(x: number): void; (y: string): void; [k: string]: unknown }",
        "enum E { A, 'b-c' = 2 }",
        "app.use(router);",
        "export default …;",
      ].join("\n"),
    );
    expect(r.diagnostics).toEqual([]);
    const items = r.sections[0]!.items;
    expect(items.map((i) => [i.kind, i.names, i.exported])).toEqual([
      ["function", ["f"], "named"],
      ["variable", ["g"], "named"],
      ["variable", ["p", "q"], "no"],
      ["class", ["default"], "default"],
      ["interface", ["I"], "no"],
      ["enum", ["E"], "no"],
      ["stmt", [], "no"],
      ["export-default", ["default"], "default"],
    ]);
    expect(items[0]!.doc).toBe("/** doc */");
    expect(items[0]!.params).toEqual([[{ name: "a" }, { name: "{ b, c }" }]]);
    expect(items[1]!.params).toEqual([[{ name: "x" }]]);
    expect(items[3]!.members.map((m) => [m.kind, m.name, m.static, m.params.map((p) => p.map((x) => x.name))])).toEqual([
      ["property", "s", true, []],
      ["property", "#priv", false, []],
      ["method", "m", false, [["a"], ["a", "b"]]],
    ]);
    expect(items[4]!.members.map((m) => [m.kind, m.name])).toEqual([
      ["property", "a"],
      ["method", "m"],
      ["call-signature", ""],
      ["index-signature", ""],
    ]);
    expect(items[5]!.members.map((m) => m.name)).toEqual(["A", "'b-c'"]);
  });

  test("overload group", () => {
    const r = parse("export function f(a: string): string;\nexport function f(a: number, b: number): number;");
    expect(r.sections[0]!.items).toHaveLength(1);
    expect(r.sections[0]!.items[0]!.params.map((p) => p.map((x) => x.name))).toEqual([["a"], ["a", "b"]]);
  });
});

describe("[was] attachment", () => {
  test("declaration, destructured variable, member, param; text has markers removed", () => {
    const r = parse(
      [
        "export function fetchUser[was getUser](userId[was id]: string): void {…}",
        "export const { a[was x], b } = …;",
        "class C { load[was fetch](): void {…} }",
        "enum E { Red[was R] }",
      ].join("\n"),
    );
    expect(r.diagnostics).toEqual([]);
    const [f, v, c, e] = r.sections[0]!.items;
    expect(f!.was).toEqual({ fetchUser: "getUser" });
    expect(f!.params[0]![0]).toEqual({ name: "userId", was: "id" });
    expect(f!.text).toBe("export function fetchUser(userId: string): void {…}");
    expect(v!.was).toEqual({ a: "x" });
    expect(c!.members[0]!.was).toBe("fetch");
    expect(e!.members[0]!.was).toBe("R");
  });

  test("misplaced marker", () => {
    expect(codes(parse("const a = b[was c];"))).toContain("was-misplaced");
  });

  test("overloads disagreeing about the old name", () => {
    expect(codes(parse("function f[was a](): void;\nfunction f[was b](x: number): void;"))).toContain("was-mismatch");
  });
});

describe("diagnostics point into the .husk file", () => {
  test("syntax error line/col", () => {
    const r = parse("export const a = 1;\nexport function (: void {…}");
    const d = r.diagnostics.find((x) => x.code === "syntax")!;
    expect(d.file).toBe("x.husk");
    expect(d.line).toBe(5); // banner, blank, header, line 1, line 2
  });

  test("imports are ignored with a warning; re-exports in the body are errors", () => {
    const r = parse('import { x } from "./x";\nexport { y } from "./y";\nexport const a = 1;');
    expect(r.diagnostics.map((d) => [d.code, d.severity, d.line])).toEqual([
      ["import-ignored", "warning", 4],
      ["reexport-in-body", "error", 5],
    ]);
    expect(r.sections[0]!.items.map((i) => i.names)).toEqual([["a"]]);
  });
});
