/** F7, F9, F10: what husk may write (06 §10, N0). */
import fc from "fast-check";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runInit } from "../../src/commands/init.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { errorCodes, project, sub } from "./helpers.ts";

const A = "export const a = 1;\n";
const moveTo = (path: string) => (t: string) => `${t.replace("export const a = 1;", "")}\n// @file ${path}\nexport const a = 1;\n`;

describe("F9: paths written in outlines", () => {
  test.each([
    "../outside.ts", "src/../../outside.ts", "<absolute>/outside.ts", "C:/outside.ts",
    ".git/x.ts", "sub/.git/x.ts", ".GIT/x.ts", "node_modules/p/x.ts", "husk/x.ts",
    "./b.ts", "src//b.ts", "src\\b.ts", "README.md",
    'x";boom();".ts', "x';boom();'.ts", "x`.ts",
  ])("a new file at %s", async (written) => {
    const p = project({ "a.ts": A });
    // An absolute path, but one inside this test's sandbox.
    const path = written.replace("<absolute>", p.top);
    await p.refresh();
    p.edit(moveTo(path));
    const before = p.everything();
    // A path no backend reads is refused while the outline is read (N4).
    expect(errorCodes(await p.apply())).toEqual([written.endsWith(".ts") ? "unsafe-path" : "no-backend"]);
    expect(p.everything()).toEqual(before);
  });

  test.each(["../x.ts", "../x.anything", ".git/x.ts", 'x";boom();".ts'])("a file rename to %s", async (path) => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.edit(sub("// @file a.ts", `// @file ${path} [was a.ts]`));
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual([path.endsWith(".ts") ? "unsafe-path" : "no-backend"]);
    expect(p.everything()).toEqual(before);
  });

  test("an excluded file can't be claimed as a new one", async () => {
    const p = project({ "a.ts": A, "gen.ts": "export const g = 1;\n" }, { exclude: ["gen.ts"] });
    await p.refresh();
    p.edit(moveTo("gen.ts"));
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(p.everything()).toEqual(before);
  });

  test.each([
    ["a directory link leaving the project", "../elsewhere", "lnk/new.ts"],
    ["a directory link into .git", ".git", "lnk/new.ts"],
    ["a dangling link", "../elsewhere/missing", "lnk/new.ts"],
  ])("%s", async (_name, linkTo, target) => {
    const p = project({ "a.ts": A, "../elsewhere/keep": "", ".git/keep": "", lnk: { linkTo } });
    await p.refresh();
    p.edit(moveTo(target));
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(p.everything()).toEqual(before);
    expect(existsSync(join(p.root, ".git/new.ts"))).toBe(false);
  });

  test("no safe-looking path escapes: property", async () => {
    const part = fc.constantFrom("..", ".", ".git", "src", "lnk", "node_modules", "x");
    await fc.assert(
      fc.asyncProperty(fc.array(part, { minLength: 1, maxLength: 4 }), async (parts) => {
        const p = project({ "a.ts": A, "../elsewhere/keep": "", lnk: { linkTo: "../elsewhere" } });
        await p.refresh();
        p.edit(moveTo(`${parts.join("/")}/n.ts`));
        const outside = () => Object.fromEntries(Object.entries(p.everything()).filter(([k]) => !k.startsWith("project/")));
        const before = outside();
        await p.apply();
        expect(outside()).toEqual(before);
        expect(existsSync(join(p.root, ".git"))).toBe(false);
      }),
      { numRuns: 120, seed: 1 },
    );
  });

  test("ordinary and framework-style paths still work", async () => {
    for (const path of ["src/new.ts", "app/[id]/page.tsx", "app/(group)/x.ts", "routes/$id.ts", "lib/@scope/x.ts", "src/a..b.ts", "src/café.ts"]) {
      const p = project({ "a.ts": A });
      await p.refresh();
      p.edit(moveTo(path));
      expect(errorCodes(await p.apply()), path).toEqual([]);
      expect(p.read(path), path).toBe(A);
    }
  });

  test("new files follow include patterns written with ./", async () => {
    const p = project({ "src/a.ts": A }, { include: ["./src/**/*.ts"] });
    await p.refresh();
    p.edit(moveTo("src/deep/new.ts"));
    expect(errorCodes(await runPlan(p.cfg).then((r) => r.plan))).toEqual([]);
  });
});

describe("F9: outline files and init", () => {
  test("husk outline doesn't follow a section path out of its directory", async () => {
    const p = project({ "a.ts": A, "husk/evil.husk": "// @file ../../escaped.ts\n" }, { layout: "per-file" });
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.refresh())).toEqual(["unsafe-path"]);
    expect(p.everything({ outlines: true })).toEqual(before);
  });

  test.each([
    ["the outline directory is a link out of the project", { husk: { linkTo: "../elsewhere" } }, {}],
    ["an outline file is a link out of the project", { "husk/outline.husk": { linkTo: "../../elsewhere/victim" } }, {}],
    ["an outline file is a link to a source file", { "husk/outline.husk": { linkTo: "../a.ts" } }, {}],
    ["outlineDir leaves the project", {}, { outlineDir: "../elsewhere" }],
    ["outlineDir is in .git", { ".git/keep": "" }, { outlineDir: ".git/husk" }],
  ])("%s", async (_name, files, config) => {
    const p = project({ "a.ts": A, "../elsewhere/victim": "// victim\n", ...files }, config);
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.refresh(true))).toEqual(["unsafe-path"]);
    expect(p.everything({ outlines: true })).toEqual(before);
  });

  test("init doesn't write through a planted link", async () => {
    const p = project({ "a.ts": A, "husk.config.json": { linkTo: "../planted" } });
    await expect(runInit(p.root, {})).rejects.toThrow();
    expect(existsSync(join(p.top, "planted"))).toBe(false);
  });

  test("init doesn't append to a .gitignore linked out of the project", async () => {
    const p = project({ "a.ts": A, "../victim": "keep\n", ".gitignore": { linkTo: "../victim" } });
    await expect(runInit(p.root, { mode: "ephemeral" })).rejects.toThrow();
    expect(readFileSync(join(p.top, "victim"), "utf8")).toBe("keep\n");
  });
});

describe("F10: files the engine reaches", () => {
  const rename = sub("function f(", "function g[was f](");

  test("a tsconfig include outside the root", async () => {
    const p = project({ "a.ts": "export function f() {}\n", "tsconfig.json": '{ "include": ["*.ts", "../user.ts"] }', "../user.ts": 'import { f } from "./project/a";\nf();\n' });
    await p.refresh();
    p.edit(rename);
    const before = p.everything();
    const r = await p.apply({ dryRun: true });
    expect(errorCodes(r)).toEqual(["unsafe-path"]);
    expect(r.diff).toBe(""); // the file's content isn't printed either
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(p.everything()).toEqual(before);
  });

  test("an installed dependency", async () => {
    const p = project({ "a.ts": "export function f() {}\n", "node_modules/p/index.ts": 'import { f } from "../../a";\nexport const p = f();\n', "b.ts": 'import { p } from "./node_modules/p/index";\nexport const b = p;\n' });
    await p.refresh();
    p.edit(rename);
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(p.everything()).toEqual(before);
  });

  test("an excluded importer inside the project is guarded: refused, or updated with --allow-guarded (N2)", async () => {
    const p = project({ "a.ts": "export function f() {}\n", "a.test.ts": 'import { f } from "./a";\nf();\n', "tsconfig.json": '{ "include": ["*.ts"] }' }, { exclude: ["*.test.ts"] });
    await p.refresh();
    p.edit(rename);
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["excluded-file"]);
    expect(p.everything()).toEqual(before);
    const r = await p.apply({ allowGuarded: true });
    expect(errorCodes(r)).toEqual([]);
    expect(r.diagnostics.map((d) => d.code)).toContain("excluded-file");
    expect(p.read("a.test.ts")).toContain("g();");
  });

  test("--allow-guarded never allows writing into the outline directory", async () => {
    const p = project({ "a.ts": "export function f() {}\n", "husk/b.ts": 'import { f } from "../a";\nf();\n', "tsconfig.json": '{ "include": ["**/*.ts"] }' });
    await p.refresh();
    p.edit(rename);
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.apply({ allowGuarded: true }))).toContain("unsafe-path");
    expect(p.everything({ outlines: true })).toEqual(before);
  });
});

describe("F7: bytes", () => {
  const latin1 = Buffer.from("// caf\xe9\nexport function f() {}\n", "latin1");

  test("a file that isn't UTF-8 has no outline, only the reason (N3)", async () => {
    const p = project({ "a.ts": latin1 });
    const r = await p.refresh();
    expect(r.diagnostics.map((d) => d.code)).toEqual(["unreadable-file"]);
    expect(p.outline()).toMatch(/\/\/ @file a\.ts #\S+\n\/\/ @unreadable it is not valid UTF-8\n/);
  });

  test.each([
    ["write into it", sub("// @unreadable it is not valid UTF-8", "// @unreadable it is not valid UTF-8\nexport function f() {}")],
    ["rename the file", sub("// @file a.ts", "// @file c.ts [was a.ts]")],
    ["remove the reason", sub("// @unreadable it is not valid UTF-8", "")],
  ])("a file that isn't UTF-8 can't be edited in the outline: %s", async (_name, edit) => {
    const p = project({ "a.ts": latin1 });
    await p.refresh();
    p.edit(edit);
    expect(errorCodes(await p.apply())).toEqual(["unreadable-file"]);
    expect(p.bytes("a.ts").equals(latin1)).toBe(true);
    expect(existsSync(join(p.root, "c.ts"))).toBe(false);
  });

  test("an importer that isn't UTF-8", async () => {
    const importer = Buffer.from('// caf\xe9\nimport { f } from "./a";\nf();\n', "latin1");
    const p = project({ "a.ts": "export function f() {}\n", "b.ts": importer });
    await p.refresh();
    p.edit(sub("function f(", "function g[was f]("));
    expect(errorCodes(await p.apply())).toEqual(["not-utf8"]);
    expect(p.bytes("b.ts").equals(importer)).toBe(true);
    expect(p.read("a.ts")).toContain("function f(");
  });

  test("it doesn't block edits elsewhere", async () => {
    const p = project({ "a.ts": latin1, "b.ts": A });
    await p.refresh();
    p.edit(sub("const a =", "const b[was a] ="));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.bytes("a.ts").equals(latin1)).toBe(true);
  });

  test("an outline that isn't UTF-8 is refused, not decoded lossily", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.write("husk/outline.husk", Buffer.from(p.outline().replace("export const a", "/** caf\xe9 */\nexport const a"), "latin1"));
    await expect(p.apply()).rejects.toThrow("not valid UTF-8");
    expect(p.read("a.ts")).toBe(A);
    expect(errorCodes(await p.refresh(true))).toEqual([]); // husk reset is the way out
  });

  test("a BOM and non-ASCII UTF-8 survive", async () => {
    const p = project({ "a.ts": "\uFEFF// café 🐚\nexport function f() {}\n" });
    await p.refresh();
    p.edit(sub("function f(", "function g[was f]("));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe("\uFEFF// café 🐚\nexport function g() {}\n");
  });
});
