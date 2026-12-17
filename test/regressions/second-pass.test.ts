/** Holes an adversarial review found in the first version of the N0 fixes, by finding. */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runInit } from "../../src/commands/init.ts";
import { runMove, runRename } from "../../src/commands/edit.ts";
import { runOutline } from "../../src/commands/outline.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { chain, errorCodes, lines, project, sub } from "./helpers.ts";

const A = "export const a = 1;\n";
const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

describe("F1, F2: namesakes that the apply itself creates", () => {
  const files = { "a.ts": lines("export const Status = 1;", "export const other = 1;"), "b.ts": lines('import { Status } from "./a";', "/** type doc */", "export type Status = typeof Status;") };
  const cut = sub("export const Status = 1;", "");

  test.each([
    ["above, with a doc", sub("/** type doc */", "/** value doc */\nexport const Status = 1;\n/** type doc */")],
    ["above", sub("/** type doc */", "export const Status = 1;\n/** type doc */")],
    ["below, un-exported", sub("export type Status = typeof Status;", "export type Status = typeof Status;\nconst Status = 1;")],
  ])("a moved declaration pasted %s (N1)", async (_name, paste) => {
    const p = project(files);
    await p.refresh();
    p.edit(chain(cut, paste));
    const { report, intended, actual } = await p.applyAndReoutline({ verify: "full" });
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });

  test("a move beside its namesake with nothing else still works", async () => {
    const p = project(files);
    await p.refresh();
    p.edit(chain(cut, sub("export type Status = typeof Status;", "export type Status = typeof Status;\nexport const Status = 1;")));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("b.ts")).toContain("/** type doc */\nexport type Status = typeof Status;");
    expect(p.read("b.ts")).toContain("export const Status = 1;");
  });

  test("a rename onto the name of a quoted module (N1)", async () => {
    const p = project({ "a.ts": lines("export const app = 1;", "/** old */", 'declare module "express" {}') });
    await p.refresh();
    p.edit(chain(sub("const app", "const express[was app]"), sub("/** old */", "/** new */")));
    const { report, intended, actual } = await p.applyAndReoutline();
    expect(errorCodes(report)).toEqual([]);
    expect(actual).toEqual(intended);
  });

  test("an import that merely contains the name doesn't hide a clash", async () => {
    const p = project({ "a.ts": lines("export const ab = 1;", "export const a = 2;"), "b.ts": lines('import { ab } from "./a";', "const a = 3;", "export const z = ab + a;") });
    await p.refresh();
    p.edit(chain(sub("export const a = 2;", ""), sub("export const z", "export const a = 2;\nexport const z")));
    expect(errorCodes(await p.apply())).toContain("move-name-conflict");
  });
});

describe("F2: a note must not skip the checks", () => {
  test("a @param rename in the second of two interfaces renames that parameter only (N1)", async () => {
    const p = project({ "a.ts": lines("export interface A { f(p: string): void }", "export const z = 1;", "export interface A {", "  /** @param p value */", "  f(p: string, o: number): void;", "}") });
    await p.refresh();
    p.edit(sub("@param p", "@param q"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(lines("export interface A { f(p: string): void }", "export const z = 1;", "export interface A {", "  /** @param q value */", "  f(q: string, o: number): void;", "}"));
  });

  test("a @param rename doesn't swallow the other edits", async () => {
    const p = project({ "a.ts": lines("export interface A {", "  /** @param p value */", "  f(p: string): void;", "  h: number;", "}") });
    await p.refresh();
    p.edit(chain(sub("@param p", "@param q"), sub("h: number", "h: string")));
    expect(errorCodes(await p.apply())).toEqual(["unsupported-edit"]);
  });
});

describe("F2: no needless refusals", () => {
  test("a member of the only namesake that has it", async () => {
    const p = project({ "a.ts": lines("export interface Options {", "  size: number;", "}", "export const Options = { x: 1 };") });
    await p.refresh();
    expect((await runRename(p.cfg, "a.ts#Options.size", "width")).exitCode).toBe(0);
    expect(p.outline()).toContain("width[was size]");
  });

  test.each([
    ["add", "", "/** D. */\n"],
    ["remove", "/** D. */\n", ""],
  ])("%s a doc on the first of two declare global blocks", async (_name, before, after) => {
    const block = (v: string) => `declare global {\n  var ${v}: number;\n}\n`;
    const p = project({ "a.ts": `export {};\n${before}${block("x")}${block("y")}` });
    await p.refresh();
    p.edit((t) => (before ? t.replace(before, "") : t.replace("declare global", `${after}declare global`)));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe(`export {};\n${after}${block("x")}${block("y")}`);
  });

  test.each([
    // Exporting only the type compiled, and failed to load: the import is not type-only.
    ["const and type of one name", lines("const Role = { A: 1 };", "type Role = { A: number };", "export function f(r: Role) {", "  return r;", "}", "export const z = Role;"), "export function f(r: Role) {…}"],
    ["an instantiation expression", lines("const box = <T,>(v: T) => v;", "type box = 1;", "export function f() {", "  return box<string>;", "}"), "export function f() {…}"],
  ])("moved code gets every declaration of the name it uses exported: %s", async (_name, source, moved) => {
    const p = project({ "a.ts": source, "b.ts": A });
    await p.refresh();
    p.edit(chain(sub(moved, ""), sub("export const a = 1;", `export const a = 1;\n${moved}`)));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("a.ts").match(/^export (const|type) /gm)!.length).toBeGreaterThanOrEqual(2);
    expect(p.read("a.ts")).toMatch(/^export const (Role|box)/m);
  });

  test("a typeof use does", async () => {
    const p = project({ "a.ts": lines('export type Role = "a";', "const Role = 1;", "export const keep = Role;", "export function f(r: typeof Role) {", "  return r;", "}"), "b.ts": A });
    await p.refresh();
    p.edit(chain(sub("export function f(r: typeof Role) {…}", ""), sub("export const a = 1;", "export const a = 1;\nexport function f(r: typeof Role) {…}")));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
    expect(p.read("a.ts")).toContain("\nexport const Role = 1;");
  });
});

describe("F9", () => {
  const code = "// dep\n";
  test.each([
    ["linked into a dependency, dir is the root", { husk: { linkTo: "." }, "outline.husk": { linkTo: "node_modules/dep/index.js" } }, {}],
    ["linked to a hook, dir is the root", { husk: { linkTo: "." }, "outline.husk": { linkTo: ".githooks/pre-commit" }, ".githooks/pre-commit": code }, {}],
    ["linked within the outline directory", { "husk/notes.txt": code, "husk/outline.husk": { linkTo: "notes.txt" } }, {}],
    ["outlineDir is the root", { "other.husk": code }, { outlineDir: "." }],
    ["outlineDir is a dependency", { "node_modules/dep/keep.husk": code }, { outlineDir: "node_modules/dep" }],
    ["the directory links to a dependency", { husk: { linkTo: "node_modules/dep" }, "node_modules/dep/keep.husk": code }, {}],
    ["a directory inside is a link", { "husk/real/keep": "", "husk/src.ts.husk": "", "husk/sub": { linkTo: "real" }, "sub/x.ts": A }, { layout: "per-file" }],
  ])("outline: %s", async (_name, files, config) => {
    const p = project({ "a.ts": A, "node_modules/dep/index.js": code, ...files }, config);
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.refresh(true))).toEqual(["unsafe-path"]);
    expect(p.everything({ outlines: true })).toEqual(before);
  });

  test("init doesn't append to a linked .gitignore inside the project either", async () => {
    const p = project({ "a.ts": A, "node_modules/dep/index.js": code, ".gitignore": { linkTo: "node_modules/dep/index.js" } });
    await expect(runInit(p.root, { mode: "ephemeral" })).rejects.toThrow();
    expect(p.read("node_modules/dep/index.js")).toBe(code);
  });

  test("init doesn't install a hook through a linked directory", async () => {
    const p = project({ "a.ts": A, "../hooks/keep": "", ".git/hooks": { linkTo: "../../hooks" } });
    await runInit(p.root, { hook: true });
    expect(existsSync(join(p.top, "hooks/pre-commit"))).toBe(false);
  });

  test.each(["postApply", "postOutline"])("a path with shell syntax doesn't reach the %s command line", async (hook) => {
    const p = project({ "a.ts": A }, { layout: "per-file", hooks: { [hook]: 'echo "{files}"' } });
    await p.refresh();
    const file = "husk/a.ts.husk";
    p.write(file, sub("// @file a.ts", "// @file b$(touch${IFS}INJECTED).ts [was a.ts]")(p.read(file)));
    const applied = await p.apply();
    // apply's own refresh runs no hooks (F20): postOutline runs on the next `husk outline`.
    if (hook === "postOutline") rmSync(join(p.root, "husk"), { recursive: true });
    const r = hook === "postOutline" ? await p.refresh(true) : applied;
    expect(existsSync(join(p.root, "INJECTED"))).toBe(false);
    expect(r.diagnostics.map((d) => d.code)).toContain("hook-failed");
  });

  test("nor does a name that is already in the repository", async () => {
    const p = project({ "b$(touch${IFS}INJECTED).ts": "export function f() {}\n" }, { hooks: { postApply: 'echo "{files}"' } });
    await p.refresh();
    p.edit(sub("function f(", "function g[was f]("));
    await p.apply();
    expect(existsSync(join(p.root, "INJECTED"))).toBe(false);
  });

  test("nor a pending header on a plain husk outline", async () => {
    const p = project({ "a.ts": A }, { layout: "packed", hooks: { postOutline: 'echo "{files}"' } });
    p.write("husk/x.husk", "// @file src/d$(touch${IFS}INJECTED)/new.ts\n");
    await p.refresh();
    expect(existsSync(join(p.root, "INJECTED"))).toBe(false);
  });

  test("two new files that differ only in case", async () => {
    const p = project({ "a.ts": `${A}export const b = 2;\n` });
    await p.refresh();
    p.edit((t) => `${t.replace("export const a = 1;\nexport const b = 2;", "")}\n// @file New.ts\nexport const a = 1;\n\n// @file new.ts\nexport const b = 2;\n`);
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
  });

  test.each([
    ["exclude with ./", { exclude: ["./src/gen/**"] }, "src/gen/x.ts", "src/gen/y.ts"],
    ["an exclude the scanner doesn't apply at depth", { include: ["src/*.ts"], exclude: ["*.test.ts"] }, "src/x.test.ts", "src/y.test.ts"],
  ])("a file the scanner finds can still be renamed: %s", async (_name, config, from, to) => {
    const p = project({ [from]: A }, config);
    await p.refresh();
    if (!p.outline().includes(from)) return; // this Node's glob does exclude it
    p.edit(sub(`// @file ${from}`, `// @file ${to} [was ${from}]`));
    expect(errorCodes(await runPlan(p.cfg).then((r) => r.plan))).toEqual([]);
  });
});

describe("F11: git", () => {
  const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" }).stdout;
  async function repo() {
    const p = project({ "src/a.ts": A, ".gitignore": "husk/\n" });
    git(p.root, "init", "-q");
    git(p.root, "add", "-A");
    git(p.root, "commit", "-qm", "init");
    await p.refresh();
    p.edit(sub("// @file src/a.ts", "// @file src/b.ts [was src/a.ts]"));
    return p;
  }
  /** A git whose `mv` runs `script`. */
  function fakeGit(top: string, script: string) {
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const bin = join(top, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ "$1" = mv ]; then ${script.replace(/GIT/g, real)}; fi\nexec ${real} "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}${delimiter}${PATH}`;
  }

  test("a git mv that moves the file and then fails is still a rename", async () => {
    const p = await repo();
    fakeGit(p.top, 'shift; [ "$1" = -- ] && shift; mv "$1" "$2"; exit 1');
    const r = await p.apply();
    expect(existsSync(join(p.root, "src/b.ts"))).toBe(r.exitCode === 0);
    expect(existsSync(join(p.root, "src/a.ts"))).toBe(r.exitCode !== 0);
    expect(r.exitCode).toBe(0);
  });

  test("a new path that is still in the index is refused", async () => {
    const p = await repo();
    p.write("src/b.ts", "export const staged = 1;\n");
    git(p.root, "add", "src/b.ts");
    spawnSync("rm", [join(p.root, "src/b.ts")]);
    const index = git(p.root, "ls-files", "-s");
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(git(p.root, "ls-files", "-s")).toBe(index);
  });
});

describe("F13", () => {
  test.each([
    ["./ on an edited section", chain(sub("// @file src/a.ts", "// @file ./src/a.ts"), sub("export const a", "/** Mine. */\nexport const a")), "/** Mine. */", "packed"],
    ["./ on a new section", (t: string) => `${t.replace("export const a = 1;", "")}\n// @file ./src/new.ts\nexport const a = 1;\n`, "export const a = 1;", "packed"],
    ["// in a new section", (t: string) => `${t.replace("export const a = 1;", "")}\n// @file src//new.ts\nexport const a = 1;\n`, "export const a = 1;", "per-file"],
    ["an absolute new section", (t: string) => `${t.replace("export const a = 1;", "")}\n// @file /zz/new.ts\nexport const a = 1;\n`, "export const a = 1;", "per-file"],
  ])("a path that aliases an outline file: %s", async (_name, edit, text, layout) => {
    const p = project({ "src/a.ts": A }, { layout });
    await p.refresh();
    const file = layout === "packed" ? "husk/src.dir.husk" : "husk/src/a.ts.husk";
    p.write(file, edit(p.read(file)));
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.refresh())).toEqual(["unsafe-path"]);
    expect(p.everything({ outlines: true })).toEqual(before);
    expect(p.read(file)).toContain(text);
  });

  test("outlines of dot paths are read", async () => {
    const p = project({ ".storybook/main.ts": A }, { include: [".storybook/*.ts"], layout: "packed" });
    await p.refresh();
    p.write("husk/.storybook.dir.husk", p.read("husk/.storybook.dir.husk").replace("export const a", "/** Mine. */\nexport const a"));
    expect((await runPlan(p.cfg)).plan.ops).toHaveLength(1);
    p.write(".storybook/main.ts", `${A}export const b = 2;\n`);
    await p.refresh();
    expect(p.read("husk/.storybook.dir.husk")).toContain("/** Mine. */");
  });

  test("edit commands don't save an edit into a stale section", async () => {
    const p = project({ "a.ts": "export function load() {\n  return 1;\n}\n", "b.ts": A });
    await p.refresh();
    p.write("a.ts", "export function load() {\n  return 2;\n}\n");
    const before = p.outline();
    await expect(runRename(p.cfg, "a.ts#load", "fetchData")).rejects.toThrow("husk outline");
    await expect(runMove(p.cfg, "b.ts#a", "a.ts")).rejects.toThrow("husk outline");
    expect(p.outline()).toBe(before);
    expect((await p.refresh()).kept).toEqual([]);
    expect((await runRename(p.cfg, "a.ts#load", "fetchData")).exitCode).toBe(0);
  });

  test("a v1 section's conflict says husk cannot tell, and how to get out in bulk", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.write("husk/outline.husk", p.outline().replace(/ #([0-9a-f]+)\.[0-9a-f]+$/gm, " #$1"));
    p.write("a.ts", `${A}export const b = 2;\n`);
    const d = (await p.refresh()).diagnostics[0]!;
    expect(d.message).toContain("cannot tell");
    expect(d.fix).toContain("husk reset");
  });

  test("trim-on-save is not an edit", async () => {
    const p = project({ "a.ts": "export interface I {  \n  x: 1;\n}\n" });
    await p.refresh();
    p.edit((t) => t.replace(/[ \t]+$/gm, ""));
    p.write("a.ts", "export interface I {  \n  x: 2;\n}\n");
    expect((await p.refresh()).kept).toEqual([]);
  });

  test("a file rename done by hand meanwhile", async () => {
    const p = project({ "old.ts": A });
    await p.refresh();
    p.edit(sub("// @file old.ts", "// @file new.ts [was old.ts]"));
    p.write("new.ts", A);
    spawnSync("rm", [join(p.root, "old.ts")]);
    for (let i = 0; i < 2; i++) {
      const r = await p.refresh();
      expect(r.exitCode).toBe(0);
      expect(r.diagnostics.map((d) => d.code)).toEqual(["section-conflict"]);
    }
  });

  test("a new-file section whose file appeared meanwhile", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.edit((t) => `${t}\n// @file c.ts\n`);
    p.write("c.ts", A);
    expect((await p.refresh()).diagnostics.map((d) => d.code)).toEqual(["section-conflict"]);
  });

  test("outline files are replaced whole, not rewritten in place", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    const inode = lstatSync(join(p.root, "husk/outline.husk")).ino;
    p.write("a.ts", `${A}export const b = 2;\n`);
    await runOutline(p.cfg);
    expect(lstatSync(join(p.root, "husk/outline.husk")).ino).not.toBe(inode);
    expect(readFileSync(join(p.root, "husk/outline.husk"), "utf8")).toContain("export const b = 2;");
  });

  test("when outlines can't be regenerated after an apply, it says the code changed", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    p.edit(sub("const a =", "const b[was a] ="));
    chmodSync(join(p.root, "husk"), 0o555);
    try {
      const r = await p.apply();
      const d = r.diagnostics.find((x) => x.code === "outline-write-failed");
      expect(d?.message).toContain("code was changed");
      expect(p.read("a.ts")).toContain("const b =");
    } finally {
      chmodSync(join(p.root, "husk"), 0o755);
    }
  });
});
