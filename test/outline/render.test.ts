import { describe, expect, test } from "vitest";
import { printSection } from "../../src/core/outline/print.ts";
import { renderSource } from "../../src/backends/typescript/syntax/render.ts";
import type { RenderOptions } from "../../src/backend-api/syntax.ts";

/** Outline body (no header line) of a snippet. */
function outline(src: string, path = "src/a.ts", opts?: Partial<RenderOptions>): string {
  const r = renderSource(path, src, { maxInitChars: 60, maxStmtChars: 80, ...opts });
  return printSection(r).split("\n").slice(1).join("\n");
}

describe("functions", () => {
  test("body elided, signature byte-identical, doc kept", () => {
    expect(outline("/** Doc. */\nexport async function f<T>(a: T,  b?: number): Promise<T> {\n  return a;\n}\n")).toBe(
      "/** Doc. */\nexport async function f<T>(a: T,  b?: number): Promise<T> {…}",
    );
  });

  test("empty body stays empty", () => {
    expect(outline("function noop() {}")).toBe("function noop() {}");
  });

  test("overloads: signatures shown, implementation hidden", () => {
    const src = "export function f(a: string): string;\n/** num */\nexport function f(a: number): number;\nexport function f(a: any) { return a; }\n";
    expect(outline(src)).toBe("export function f(a: string): string;\n/** num */\nexport function f(a: number): number;");
  });

  test("non-JSDoc comments are not docs", () => {
    expect(outline("// a line comment\n/* block */\nfunction f() {}")).toBe("function f() {}");
  });
});

describe("variables", () => {
  test.each([
    ["short literal kept", "export const a = { x: 1 };", "export const a = { x: 1 };"],
    ["long object elided", `export const a = { ${"x: 1, ".repeat(12)} };`, "export const a = {…};"],
    ["multi-line array elided", "const a = [\n  1,\n  2,\n];", "const a = […];"],
    ["arrow keeps params", "export const h = async (req: Req, res: Res): Promise<void> => {\n  res.end();\n};", "export const h = async (req: Req, res: Res): Promise<void> => {…};"],
    ["short arrow with block body", "const f = (a: number) => { return a; };", "const f = (a: number) => {…};"],
    ["long expression-bodied arrow", `const f = (a: number) => ${"a + ".repeat(20)}a;`, "const f = (a: number) => …;"],
    ["call chain", "export const S = z.object({ id: z.string(), name: z.string().min(1), email: z.string() }).strict();", "export const S = z.object(…).strict();"],
    ["as const keeps the assertion", `export const C = { ${"a: 1, ".repeat(15)} } as const;`, "export const C = {…} as const;"],
    ["type annotation kept", `export const m: Map<string, number> = new Map(${"[".repeat(1)}${"['a', 1], ".repeat(10)}]);`, "export const m: Map<string, number> = new Map(…);"],
    ["multiple declarators", "let a = 1, b = 2;", "let a = 1, b = 2;"],
  ])("%s", (_name, src, expected) => {
    expect(outline(src)).toBe(expected);
  });

  test("maxInitChars threshold is inclusive", () => {
    const init = `"${"x".repeat(58)}"`; // 60 chars
    expect(init.length).toBe(60);
    expect(outline(`const a = ${init};`)).toBe(`const a = ${init};`);
    expect(outline(`const a = ${init.slice(0, -1)}x";`)).toBe("const a = …;");
  });
});

describe("classes", () => {
  test("members: bodies elided, overload implementation hidden, initializers by shape", () => {
    const src = [
      "/** A service. */",
      "export class S<T> extends Base implements I {",
      "  static n = 0;",
      `  private big = { ${"a: 1, ".repeat(15)} };`,
      "  constructor(private db: Db) {",
      "    super();",
      "  }",
      "  /** List. */",
      "  list(): T[];",
      "  list(n: number): T[];",
      "  list(n?: number): T[] {",
      "    return [];",
      "  }",
      "  get count(): number { return 1; }",
      "  static {",
      "    S.n = 1;",
      "  }",
      "}",
    ].join("\n");
    expect(outline(src)).toBe(
      [
        "/** A service. */",
        "export class S<T> extends Base implements I {",
        "  static n = 0;",
        "  private big = {…};",
        "  constructor(private db: Db) {…}",
        "  /** List. */",
        "  list(): T[];",
        "  list(n: number): T[];",
        "  get count(): number {…}",
        "  static {…}",
        "}",
      ].join("\n"),
    );
  });
});

describe("types are verbatim", () => {
  test.each([
    "export interface U {\n  id: string;\n  /** m */\n  m(a: number): void;\n}",
    "export type P = { a: number; b: number };",
    "export enum E { A, B = 'b' }",
    "declare const x: number;",
  ])("%s", (src) => {
    expect(outline(src)).toBe(src);
  });
});

describe("exports", () => {
  test("imports are dropped; re-exports go to the header", () => {
    const r = renderSource("src/a.ts", 'import x from "x";\nexport * from "./b";\nexport { a as b, type T } from "./c";\nexport * as ns from "./d";\nexport type { U } from "./e";\n');
    expect(r.items).toEqual([]);
    expect(r.reexports).toEqual(["* from ./b", "{ a as b, type T } from ./c", "* as ns from ./d", "type { U } from ./e"]);
    expect(printSection(r).split("\n")[1]).toBe("// @reexports * from ./b; { a as b, type T } from ./c; * as ns from ./d; type { U } from ./e");
  });

  test("a plain local export list is folded into export modifiers", () => {
    expect(outline("function f() {}\nconst a = 1, b = 2;\nexport { f, a, b };")).toBe("export function f() {}\nexport const a = 1, b = 2;");
  });

  test("aliased, type-only or partial export lists stay as pinned items", () => {
    expect(outline("function f() {}\nexport { f as g };")).toBe("function f() {}\nexport { f as g };");
    expect(outline("interface I {}\nexport type { I };")).toBe("interface I {}\nexport type { I };");
    expect(outline("const a = 1, b = 2;\nexport { a };")).toBe("const a = 1, b = 2;\nexport { a };");
  });

  test("export default forms", () => {
    expect(outline("export default function () { return 1; }")).toBe("export default function () {…}");
    expect(outline("class A {}\nexport default A;")).toBe("class A {}\nexport default A;");
    expect(outline(`export default { ${"a: 1, ".repeat(15)} };`)).toBe("export default {…};");
  });
});

describe("statements and namespaces", () => {
  test("short statements verbatim, blocks elided, long ones summarized", () => {
    expect(outline("app.use(router);")).toBe("app.use(router);");
    expect(outline("if (debug) {\n  log();\n}")).toBe("if (debug) {…}");
    expect(outline(`register(${"'x', ".repeat(30)});`)).toBe("register(…);");
    expect(outline(`for (const x of ${"items.concat(".repeat(8)}[]${")".repeat(8)}) {\n  run(x);\n}`)).toBe(
      "… /* for (const x of items.concat(items.concat(items.co… */;",
    );
  });

  test("namespaces and ambient modules have their bodies elided", () => {
    expect(outline("export namespace A.B {\n  export const x = 1;\n}")).toBe("export namespace A.B {…}");
    expect(outline('declare module "x" {\n  export const y: number;\n}')).toBe('declare module "x" {…}');
    expect(outline("declare global {\n  interface Window { a: 1 }\n}")).toBe("declare global {…}");
  });
});

describe("jsx", () => {
  test("components in .tsx and .jsx", () => {
    const src = "export function App({ title }: Props) {\n  return <div className=\"x\">{title}</div>;\n}\nexport const Small = () => <b>hi</b>;";
    expect(outline(src, "src/App.tsx")).toBe("export function App({ title }: Props) {…}\nexport const Small = () => <b>hi</b>;");
    expect(outline("export const C = (p) => {\n  return <p>{p.x}</p>;\n};", "src/c.jsx")).toBe("export const C = (p) => {…};");
  });
});

test("rendering is deterministic", () => {
  const src = "export const a = 1;\nexport function f() { return 2; }\nclass C { m() {} }";
  expect(renderSource("a.ts", src)).toEqual(renderSource("a.ts", src));
});
