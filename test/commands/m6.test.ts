import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runApply } from "../../src/commands/apply.ts";
import { EditError, runMove, runRename, runReorder } from "../../src/commands/edit.ts";
import { runInit } from "../../src/commands/init.ts";
import { EXIT, runOutline } from "../../src/commands/outline.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { runShow } from "../../src/commands/show.ts";
import { formatPlan } from "../../src/core/plan/format.ts";
import { resolveConfig } from "../../src/core/project/config.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>, config: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "husk-m6-"));
  dirs.push(root);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  const cfg = resolveConfig(root, { layout: "single", ...config });
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const outline = () => read("husk/outline.husk");
  const editOutline = (f: (t: string) => string) => writeFileSync(join(root, "husk/outline.husk"), f(outline()));
  return { root, cfg, read, outline, editOutline };
}

const ops = async (cfg: ReturnType<typeof project>["cfg"]) => formatPlan((await runPlan(cfg)).plan).split("\n").slice(1).filter((l) => l.startsWith("  ")).map((l) => l.trim().replace(/ +/g, " "));

describe("apply --verify", () => {
  const files = {
    "src/shapes.ts": [
      "export class Shape {",
      "  area(): number {",
      "    return 0;",
      "  }",
      "}",
      "export class Label extends Shape {",
      "  size(): string {",
      '    return "big";',
      "  }",
      "}",
      "",
    ].join("\n"),
  };

  test("catches a type error husk's own checks cannot see (an accidental override in a subclass)", async () => {
    const p = project(files);
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("  area(): number {…}", "  size[was area](): number {…}"));
    const r = await runApply(p.cfg, { verify: "affected", force: true });
    expect(r.exitCode).toBe(EXIT.verifyFailed);
    const d = r.diagnostics.find((x) => x.code === "verify-failed")!;
    expect(d.message).toContain("src/shapes.ts:7:3: TS2416");
    expect(p.read("src/shapes.ts")).toBe(files["src/shapes.ts"]); // nothing written
    // without --verify the same plan applies (and would break the build)
    expect((await runApply(p.cfg, { force: true })).exitCode).toBe(EXIT.ok);
  });

  test("passes a clean refactor and checks the whole project with full", async () => {
    const p = project(files);
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("  area(): number {…}", "  surface[was area](): number {…}"));
    expect((await runApply(p.cfg, { verify: "full", force: true })).exitCode).toBe(EXIT.ok);
    expect(p.read("src/shapes.ts")).toContain("surface(): number");
  });
});

describe("residual references", () => {
  test("strings, mock paths and docs are reported, never edited", async () => {
    const p = project({
      "src/user.ts": "export function getUser(id: string) {\n  return id;\n}\n",
      "src/app.ts": 'import { getUser } from "./user";\nexport const token = "getUser";\nexport const u = getUser("1");\n',
      "src/app.test.ts": 'declare const vi: { mock(p: string): void };\nvi.mock("./user");\n',
      "docs/guide.md": "Use `getUser` from src/user.ts.\n",
      "package-lock.json": '{ "getUser": 1 }\n',
    });
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("function getUser(", "function fetchUser[was getUser](").replace("// @file src/user.ts", "// @file src/users.ts [was src/user.ts]"));
    const r = await runApply(p.cfg, { force: true });
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.diagnostics.filter((d) => d.code === "residual-reference").map((d) => `${d.file}:${d.line} ${d.message}`)).toEqual([
      "src/app.test.ts:2 vi.mock(\"./user\") refers to src/user.ts, which was renamed to src/users.ts; husk does not edit strings, so check it",
      'src/app.ts:2 the string "getUser" mentions getUser, which was renamed to fetchUser',
      "docs/guide.md:1 docs/guide.md mentions getUser, which was renamed to fetchUser",
      "docs/guide.md:1 docs/guide.md mentions src/user.ts, which was renamed to src/users.ts",
    ]);
    expect(p.read("src/app.ts")).toContain('"getUser"');
  });
});

describe("pinnedFiles", () => {
  const files = { "app/page.tsx": "export default function Page() {\n  return null;\n}\nexport const meta = 1;\n", "app/other.ts": "export const x = 1;\n" };
  test("pinned files cannot be renamed and their default export cannot move out", async () => {
    const p = project(files, { pinnedFiles: ["app/**/page.tsx"] });
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("// @file app/page.tsx", "// @file app/home.tsx [was app/page.tsx]"));
    expect((await runPlan(p.cfg)).plan.diagnostics.map((d) => d.code)).toEqual(["pinned-file"]);
    await runOutline(p.cfg, { force: true });
    p.editOutline((t) => t.replace("export default function Page() {…}\n", "").replace("export const x = 1;", "export const x = 1;\nexport default function Page() {…}"));
    const r = await runPlan(p.cfg);
    expect(r.exitCode).toBe(EXIT.planErrors);
    expect(r.plan.diagnostics[0]!.message).toBe("Page is the default export of app/page.tsx, which is pinned (pinnedFiles); it cannot move out");
    // moving a non-default export out is fine
    await runOutline(p.cfg, { force: true });
    p.editOutline((t) => t.replace("export const meta = 1;\n", "").replace("export const x = 1;", "export const x = 1;\nexport const meta = 1;"));
    expect((await runPlan(p.cfg)).exitCode).toBe(EXIT.ok);
  });
});

describe("rename / mv / reorder (outline edits)", () => {
  const files = {
    "src/a.ts": [
      "/** Get. */",
      "export function getUser(id: string) {",
      "  return id;",
      "}",
      "export const A = 1;",
      "export const B = 2;",
      "export class Box {",
      "  private _v = 0;",
      "  get value(): number {",
      "    return this._v;",
      "  }",
      "  set value(n: number) {",
      "    this._v = n;",
      "  }",
      "  open(): void {}",
      "}",
      "",
    ].join("\n"),
    "src/b.ts": "export const C = 3;\nexport const D = 4;\n",
  };

  test("rename writes a [was] marker; renaming again keeps the original old name", async () => {
    const p = project(files);
    await runRename(p.cfg, "src/a.ts#getUser", "fetchUser");
    expect(p.outline()).toContain("export function fetchUser[was getUser](id: string) {…}");
    await runRename(p.cfg, "src/a.ts#fetchUser", "loadUser");
    expect(p.outline()).toContain("export function loadUser[was getUser](id: string) {…}");
    expect(await ops(p.cfg)).toEqual(["rename src/a.ts:getUser → loadUser"]);
  });

  test("rename an overloaded function renames every overload signature (corpus finding)", async () => {
    const p = project({ "src/o.ts": "export function f(a: string): string;\nexport function f(a: number): number;\nexport function f(a: any) {\n  return a;\n}\n" });
    await runRename(p.cfg, "src/o.ts#f", "g");
    expect(p.outline()).toContain("export function g[was f](a: string): string;\nexport function g(a: number): number;");
    expect(await ops(p.cfg)).toEqual(["rename src/o.ts:f → g"]);
  });

  test("augmentations can't be renamed (corpus finding)", async () => {
    const p = project({ "src/g.ts": "export {};\ndeclare global {\n  var x: number;\n}\n" });
    await expect(runRename(p.cfg, "src/g.ts#global", "y")).rejects.toThrow("is a `declare global` / `declare module \"…\"` augmentation");
  });

  test("rename a member; getter and setter together", async () => {
    const p = project(files);
    await runRename(p.cfg, "src/a.ts#Box.value", "amount");
    await runRename(p.cfg, "src/a.ts#Box.open", "show");
    expect(await ops(p.cfg)).toEqual(["rename src/a.ts:Box#value → amount", "rename src/a.ts:Box#open → show"]);
  });

  test("mv several declarations, to an existing file after a given item, and to a new file", async () => {
    const p = project(files);
    await runMove(p.cfg, "src/a.ts#A,B", "src/b.ts", { after: "C" });
    expect(await ops(p.cfg)).toEqual(["move src/a.ts:A → src/b.ts", "move src/a.ts:B → src/b.ts", "reorder src/b.ts [C, A, B, D]"]);
    await runMove(p.cfg, "src/a.ts#getUser", "src/users.ts");
    expect(p.outline()).toMatch(/\/\/ @file src\/users\.ts\n\/\*\* Get\. \*\/\nexport function getUser\(id: string\) \{…\}\n/);
    expect(await ops(p.cfg)).toContain("move src/a.ts:getUser → src/users.ts");
    // and it applies
    expect((await runApply(p.cfg, { force: true })).exitCode).toBe(EXIT.ok);
    expect(p.read("src/b.ts")).toBe("export const C = 3;\nexport const A = 1;\nexport const B = 2;\nexport const D = 4;\n");
  });

  test("reorder before/after", async () => {
    const p = project(files);
    await runReorder(p.cfg, "src/a.ts", "Box", { before: "getUser" });
    expect(await ops(p.cfg)).toEqual(["reorder src/a.ts [Box, getUser, A, B]"]);
    await runReorder(p.cfg, "src/a.ts", "getUser", { after: "B" });
    expect(await ops(p.cfg)).toEqual(["reorder src/a.ts [Box, A, B, getUser]"]);
  });

  test("helpful errors", async () => {
    const p = project(files);
    await expect(runRename(p.cfg, "src/a.ts#nope", "x")).rejects.toThrow("src/a.ts has no top-level nope in the outline (it has: getUser, A, B, Box)");
    await expect(runRename(p.cfg, "src/a.ts#A", "1x")).rejects.toThrow('"1x" is not a valid identifier');
    await expect(runRename(p.cfg, "src/a.ts#Box.nope", "x")).rejects.toThrow("Box has no member nope (it has: _v, value, value, open)");
    await expect(runReorder(p.cfg, "src/a.ts", "A", {})).rejects.toBeInstanceOf(EditError);
    await expect(runMove(p.cfg, "src/zz.ts#A", "src/b.ts")).rejects.toThrow("no outline section for src/zz.ts");
  });
});

describe("show", () => {
  test("prints a declaration's source with its doc, or one member", async () => {
    const p = project({ "src/a.ts": "// header\n\n/** Doc. */\nexport function f(x: number) {\n  return x;\n}\nexport class K {\n  /** M. */\n  m(): void {}\n}\n" });
    expect(await runShow(p.cfg, "src/a.ts#f")).toBe("// src/a.ts:3\n/** Doc. */\nexport function f(x: number) {\n  return x;\n}\n");
    expect(await runShow(p.cfg, "src/a.ts#K.m")).toBe("// src/a.ts:8\n  /** M. */\n  m(): void {}\n");
  });
});

describe("init", () => {
  test("committed mode with a hook that never blocks when husk is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "husk-init-"));
    dirs.push(root);
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    spawnSync("git", ["init", "-q"], { cwd: root });
    const out = await runInit(root, { hook: true });
    expect(out).toEqual(["wrote husk.config.json", "installed .git/hooks/pre-commit (husk outline --check)", "outlines: 1 written to husk/"]);
    expect(JSON.parse(readFileSync(join(root, "husk.config.json"), "utf8"))).toEqual({ $schema: "./node_modules/husk-refactor/schema.json", mode: "committed" });
    const hook = join(root, ".git/hooks/pre-commit");
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    const r = spawnSync("sh", [hook], { cwd: root, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("husk is not installed; skipping the outline check");
    await expect(runInit(root, {})).rejects.toThrow("husk.config.json already exists");
  });

  test("ephemeral mode adds the outline dir to .gitignore and skips the hook", async () => {
    const root = mkdtempSync(join(tmpdir(), "husk-init-"));
    dirs.push(root);
    writeFileSync(join(root, ".gitignore"), "node_modules/");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    mkdirSync(join(root, ".git/hooks"), { recursive: true });
    const out = await runInit(root, { mode: "ephemeral", hook: true });
    expect(out[1]).toBe("added .husk/ to .gitignore");
    expect(out[2]).toContain("skipped the pre-commit hook");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("node_modules/\n.husk/\n");
    expect(existsSync(join(root, ".git/hooks/pre-commit"))).toBe(false);
  });
});

describe("cli", () => {
  const cli = join(import.meta.dirname, "../../src/cli/bin.ts");
  test("--verify=full is accepted; edit commands print the plan", () => {
    const p = project({ "src/a.ts": "export function f() {\n  return 1;\n}\n" });
    writeFileSync(join(p.root, "husk.config.json"), '{ "layout": "single" }');
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { cwd: p.root, encoding: "utf8" });
    const r = run("rename", "src/a.ts#f", "g");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("husk plan: 1 op, 0 errors, 0 warnings\n  rename       src/a.ts:f → g\n");
    expect(run("apply", "--verify=full", "--force").status).toBe(0);
    expect(run("rename", "src/a.ts#zzz", "q").stderr).toBe("error: src/a.ts has no top-level zzz in the outline (it has: g)\n");
    expect(run("show").status).toBe(EXIT.planErrors);
  });
});

describe("hooks", () => {
  const files = { "src/a.ts": "/** Old doc. */\nexport function f() {\n  return 1;\n}\n", "src/b.ts": 'import { f } from "./a";\nexport const x = f();\n' };

  test("postApply runs after apply with the changed files; not on --dry-run", async () => {
    const p = project(files, { hooks: { postApply: ["echo {files} > hook-args.txt", 'printf "%s" "$HUSK_FILES" > hook-env.txt'] } });
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("/** Old doc. */", "/** New doc. */").replace("function f(", "function g[was f]("));
    await runApply(p.cfg, { dryRun: true });
    expect(existsSync(join(p.root, "hook-args.txt"))).toBe(false);
    const r = await runApply(p.cfg, { force: true });
    expect(r.exitCode).toBe(EXIT.ok);
    expect(p.read("hook-args.txt")).toBe("src/a.ts src/b.ts\n");
    expect(p.read("hook-env.txt")).toBe("src/a.ts\nsrc/b.ts");
  });

  test("a failing hook is a warning: the refactor itself was applied", async () => {
    const p = project(files, { hooks: { postApply: "exit 3" } });
    await runOutline(p.cfg);
    p.editOutline((t) => t.replace("function f(", "function g[was f]("));
    const r = await runApply(p.cfg, { force: true });
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.diagnostics.find((d) => d.code === "hook-failed")?.message).toContain("the postApply hook `exit 3` failed (exit code 3)");
    expect(p.read("src/a.ts")).toContain("function g(");
  });

  test("postOutline runs only when outline files changed", async () => {
    const p = project(files, { hooks: { postOutline: "echo run >> outline-hook.txt" } });
    await runOutline(p.cfg);
    await runOutline(p.cfg); // nothing changed
    expect(p.read("outline-hook.txt")).toBe("run\n");
    await runOutline(p.cfg, { check: true });
    expect(p.read("outline-hook.txt")).toBe("run\n");
  });

  test("configuration is validated", () => {
    expect(() => resolveConfig("/x", { hooks: { preApply: "x" } })).toThrow('unknown hook "hooks.preApply"');
    expect(() => resolveConfig("/x", { hooks: { postApply: 3 } })).toThrow('"hooks.postApply" must be a command string or an array of command strings');
  });
});

describe("release surface", () => {
  const root = join(import.meta.dirname, "../..");
  test("schema.json and the config loader agree on every option", () => {
    const schema = JSON.parse(readFileSync(join(root, "schema.json"), "utf8")) as { properties: Record<string, { properties?: Record<string, unknown> }> };
    for (const key of Object.keys(schema.properties)) expect(() => resolveConfig("/x", key === "$schema" ? { $schema: "x" } : {}), key).not.toThrow();
    // every top-level option the loader knows is in the schema, and vice versa
    const loaderKeys = readFileSync(join(root, "src/core/project/config.ts"), "utf8").match(/const known = new Set\(\[([^\]]+)\]/)![1]!.match(/"([^"]+)"/g)!.map((k) => k.slice(1, -1));
    expect(Object.keys(schema.properties).sort()).toEqual(loaderKeys.sort());
    expect(Object.keys(schema.properties.hooks!.properties!).sort()).toEqual(["postApply", "postOutline"]);
    expect(Object.keys(schema.properties.evalOrder!.properties!).sort()).toEqual(["crossModule", "effectOrder"]);
  });

  test("--version prints the package version", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    const r = spawnSync(process.execPath, [join(root, "src/cli/bin.ts"), "--version"], { encoding: "utf8" });
    expect(r.stdout).toBe(`${pkg.version}\n`);
  });
});
