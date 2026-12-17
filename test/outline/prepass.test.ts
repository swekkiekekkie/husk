import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { lexerFor } from "../../src/backends/typescript/syntax/lexer.ts";
import { prepass } from "../../src/core/outline/prepass.ts";

const run = (text: string, path = "a.ts") => prepass(text, lexerFor(path));

describe("[was] markers", () => {
  test("on a declaration name and a parameter, offsets preserved", () => {
    const text = "function newName[was oldName](p[was q]: number): void {…}";
    const r = run(text);
    expect(r.markers.map((m) => m.old)).toEqual(["oldName", "q"]);
    expect(r.cleaned.length).toBe(text.length);
    // every non-marker character keeps its column
    expect(r.cleaned.indexOf("(")).toBe(text.indexOf("("));
    expect(r.cleaned).toBe("function newName             (p       : number): void { }");
  });

  test("qualified form and whitespace before the bracket", () => {
    const r = run("export const a [was src/util/x.ts:b] = 1;");
    expect(r.markers).toHaveLength(1);
    expect(r.markers[0]!.old).toBe("src/util/x.ts:b");
    expect(r.cleaned).toBe("export const a                       = 1;");
  });

  test("on class members, private names and keyword-named members", () => {
    const r = run("class A { #x[was #y] = 1; delete[was remove](): void; }");
    expect(r.markers.map((m) => m.old)).toEqual(["#y", "remove"]);
  });

  test.each([
    ["string", `const s = "a[was b]";`],
    ["template", "const s = `a[was b]`;"],
    ["template with substitution", "const s = `${x}a[was b]${y}`;"],
    ["line comment", "// foo[was bar]\nconst x = 1;"],
    ["block comment", "/* foo[was bar] */ const x = 1;"],
    ["jsdoc", "/** see foo[was bar] */\nconst x = 1;"],
    ["regex", "const r = /a[was b]/;"],
    ["indexed access type", "type T = Foo[was];"],
  ])("not a marker inside a %s", (_name, text) => {
    const r = run(text);
    expect(r.markers).toEqual([]);
    expect(r.cleaned).toBe(text.replace(/…/g, " "));
  });

  test("malformed marker is reported", () => {
    const r = run("function a[was](x) {}");
    expect(r.diagnostics.map((d) => d.code)).toEqual(["malformed-was"]);
  });
});

describe("… placeholders", () => {
  test.each([
    ["function f() {…}", "function f() { }"],
    ["const a = […];", "const a = [ ];"],
    ["const a = f(…);", "const a = f( );"],
    ["const a = …;", "const a = 0;"],
    ["const f = (x: number) => …;", "const f = (x: number) => 0;"],
    ["export default …;", "export default 0;"],
  ])("%s", (text, cleaned) => {
    const r = run(text);
    expect(r.cleaned).toBe(cleaned);
    expect(r.elisions).toHaveLength(1);
  });

  test("an ellipsis inside a string is left alone", () => {
    const r = run('const a = "wait…";');
    expect(r.elisions).toEqual([]);
    expect(r.cleaned).toBe('const a = "wait…";');
  });
});

test("P7: text without markers or placeholders passes through unchanged", () => {
  const identifier = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,6}$/);
  const snippet = fc.oneof(
    identifier.map((n) => `const ${n} = 1;`),
    fc.tuple(identifier, identifier).map(([a, b]) => `function ${a}(${b}: number) { return ${b}[0]; }`),
    fc.tuple(identifier, fc.string()).map(([a, s]) => `const ${a} = ${JSON.stringify(s.replace(/…/g, ""))};`),
    identifier.map((n) => `type ${n} = Foo["was"] | Bar[number];`),
    identifier.map((n) => `// ${n}[was x]`),
  );
  fc.assert(
    fc.property(fc.array(snippet, { maxLength: 8 }), (parts) => {
      const text = parts.join("\n");
      const r = run(text);
      expect(r.markers).toEqual([]);
      expect(r.cleaned).toBe(text);
    }),
  );
});
