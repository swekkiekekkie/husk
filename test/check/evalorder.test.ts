import { describe, expect, test } from "vitest";
import { analyzeModule, checkEvalOrder, tdzViolations, type ModuleSnapshot } from "../../src/check/evalorder.ts";
import type { SafetyOptions } from "../../src/core/project/config.ts";

const cls = (t: string) => Object.fromEntries(analyzeModule("a.ts", t).items.map((i) => [i.key.startsWith("stmt:") ? "stmt" : i.key, i.cls]));
const tdz = (t: string) => tdzViolations(analyzeModule("a.ts", t)).map((v) => `${v.item}<-${v.dep}${v.via ? ` via ${v.via}` : ""}`);

describe("classification", () => {
  test.each([
    ["function f() { g(); }", { f: "inert" }],
    ["interface I {}\ntype T = I;\ndeclare const d: number;", { I: "inert", T: "inert", d: "inert" }],
    ["const a = 1, b = [1, { c: 2 }];", { a: "lazy" }],
    ["const h = () => sideEffect();", { h: "lazy" }],
    ["const r = make();", { r: "effectful" }],
    ["const t = tag`x`;", { t: "effectful" }],
    ["let n = 0;\nn++;", { n: "lazy", stmt: "effectful" }],
    ["class A extends B {}", { A: "lazy" }],
    ["class A { static x = init(); }", { A: "effectful" }],
    ["@dec class A {}", { A: "effectful" }],
    ["enum E { A, B = 2 }", { E: "lazy" }],
    ["const v = (() => run())();", { v: "effectful" }],
  ])("%s", (src, expected) => {
    expect(cls(src)).toEqual(expected);
  });
});

describe("R1 (TDZ) violations", () => {
  test.each([
    ["const b = a + 1;\nconst a = 1;", ["b<-a"]],
    ["const a = 1;\nconst b = a + 1;", []],
    ["const x = f();\nfunction f() { return y; }\nconst y = 2;", ["x<-y via f()"]],
    ["const x = f();\nfunction f() { return g(); }\nfunction g() { return y; }\nconst y = 2;", ["x<-y via f() → g()"]],
    ["export const h = () => later;\nconst later = 1;", []],
    ["class B extends A {}\nclass A {}", ["B<-A"]],
    ["const s = new S();\nclass S { v = cfg.x; }\nconst cfg = { x: 1 };", ["s<-S", "s<-cfg via new S()"]],
    ["app.use(router);\nconst router = make();", ["stmt:app.use(router);#0<-router"]],
    ["enum E { A = K }\nconst K = 1;", ["E<-K"]],
    ["const o = { k: v };\nvar v = 1;", ["o<-v"]],
    ["const t: T = 1;\ntype T = number;", []],
    ["const x = f();\nfunction f() { return 1; }", []],
    ["const o = { later };\nconst later = 1;", ["o<-later"]],
    ["const p = obj.later;\nconst later = 1;", []],
  ])("%s", (src, expected) => {
    expect(tdz(src)).toEqual(expected);
  });
});

function snap(files: Record<string, string>): ModuleSnapshot {
  const map = new Map(Object.entries(files));
  return {
    files: map,
    resolve: (from, spec) => {
      const base = from.split("/").slice(0, -1).join("/");
      const p = `${base ? `${base}/` : ""}${spec.replace(/^\.\//, "")}.ts`;
      return map.has(p) ? p : undefined;
    },
  };
}
const opts: SafetyOptions = { effectOrder: "warn", crossModule: "warn" };
const run = (b: Record<string, string>, a: Record<string, string>, o = opts) => {
  const changed = new Set([...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]));
  return checkEvalOrder(snap(b), snap(a), changed, o).map((d) => `${d.severity} ${d.code}`);
};

describe("rules on before/after", () => {
  test("R1 only reports violations the change introduces", () => {
    expect(run({ "a.ts": "const a = 1;\nconst b = a;" }, { "a.ts": "const b = a;\nconst a = 1;" })).toEqual(["error eval-tdz"]);
    // a pre-existing violation is not blamed on an unrelated change
    expect(run({ "a.ts": "const b = a;\nconst a = 1;\nexport const z = 1;" }, { "a.ts": "const b = a;\nconst a = 1;\nexport const z = 2;" })).toEqual([]);
  });

  test("R2: swapping two effectful items warns; swapping lazy ones does not", () => {
    expect(run({ "a.ts": "const a = log(1);\nconst b = log(2);" }, { "a.ts": "const b = log(2);\nconst a = log(1);" })).toEqual(["warning eval-effect-order"]);
    expect(run({ "a.ts": "const a = 1;\nconst b = 2;" }, { "a.ts": "const b = 2;\nconst a = 1;" })).toEqual([]);
    expect(run({ "a.ts": "const a = log(1);\nconst b = log(2);" }, { "a.ts": "const b = log(2);\nconst a = log(1);" }, { ...opts, effectOrder: "off" })).toEqual([]);
    expect(run({ "a.ts": "const a = log(1);\nconst b = log(2);" }, { "a.ts": "const b = log(2);\nconst a = log(1);" }, { ...opts, effectOrder: "error" })).toEqual(["error eval-effect-order"]);
  });

  test("R3: a new import cycle warns; an existing one does not", () => {
    const before = { "a.ts": 'import { b } from "./b";\nexport const a = 1;', "b.ts": "export const b = 2;" };
    expect(run(before, { ...before, "b.ts": 'import { a } from "./a";\nexport const b = a;' })).toEqual(["warning import-cycle"]);
    const cyc = { "a.ts": 'import { b } from "./b";\nexport const a = 1;', "b.ts": 'import { a } from "./a";\nexport const b = 2;' };
    expect(run(cyc, { ...cyc, "b.ts": 'import { a } from "./a";\nexport const b = 3;' })).toEqual([]);
    // type-only imports do not form runtime cycles
    expect(run(before, { ...before, "b.ts": 'import type { a } from "./a";\nexport const b = 2;' })).toEqual([]);
  });

  test("R4: moving an effectful declaration to another module warns", () => {
    expect(run({ "a.ts": "export const reg = register();", "b.ts": "export const x = 1;" }, { "a.ts": "", "b.ts": "export const x = 1;\nexport const reg = register();" })).toEqual(["warning eval-side-effect-moved"]);
    expect(run({ "a.ts": "export const k = 1;", "b.ts": "export const x = 1;" }, { "a.ts": "", "b.ts": "export const x = 1;\nexport const k = 1;" })).toEqual([]);
  });
});
