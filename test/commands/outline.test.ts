import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { EXIT, runOutline } from "../../src/commands/outline.ts";
import { resolveConfig } from "../../src/core/project/config.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>, config: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "husk-test-"));
  dirs.push(root);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  writeFileSync(join(root, "husk.config.json"), JSON.stringify(config));
  const cfg = resolveConfig(root, config);
  return {
    root,
    cfg,
    read: (p: string) => readFileSync(join(root, p), "utf8"),
    write: (p: string, t: string) => {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), t);
    },
    rm: (p: string) => rmSync(join(root, p)),
    exists: (p: string) => existsSync(join(root, p)),
  };
}

const sources = {
  "src/user/service.ts": "/** Get. */\nexport function getUser(id: string) {\n  return id;\n}\n",
  "src/user/types.ts": "export interface User { id: string }\n",
  "src/index.ts": 'export * from "./user/service";\n',
  "node_modules/x/index.js": "module.exports = 1;\n",
};

describe("husk outline", () => {
  test("writes outlines, then is idempotent and --check passes", async () => {
    const p = project(sources, { layout: "per-dir" });
    const r1 = await runOutline(p.cfg);
    expect(r1.exitCode).toBe(EXIT.ok);
    expect(r1.written).toEqual(["src.dir.husk", "src/user.dir.husk"]);
    expect(p.read("husk/src/user.dir.husk")).toContain("// @file src/user/service.ts #");
    expect(p.read("husk/src/user.dir.husk")).toContain("/** Get. */\nexport function getUser(id: string) {…}");
    expect(p.read("husk/src.dir.husk")).toContain("// @reexports * from ./user/service");

    const r2 = await runOutline(p.cfg);
    expect(r2.written).toEqual([]);
    expect(r2.unchanged).toHaveLength(2);
    expect((await runOutline(p.cfg, { check: true })).exitCode).toBe(EXIT.ok);
  });

  test("--check reports outlines made stale by source edits, additions and deletions", async () => {
    const p = project(sources, { layout: "per-file" });
    await runOutline(p.cfg);
    p.write("src/user/types.ts", "export interface User { id: string; name: string }\n");
    p.write("src/new.ts", "export const n = 1;\n");
    p.rm("src/index.ts");
    const r = await runOutline(p.cfg, { check: true });
    expect(r.exitCode).toBe(EXIT.stale);
    expect(r.stale).toEqual(["src/index.ts.husk", "src/new.ts.husk", "src/user/types.ts.husk"]);
    // --check never writes
    expect(p.exists("husk/src/new.ts.husk")).toBe(false);
  });

  test("keeps sections with unapplied edits verbatim; --force overwrites them", async () => {
    const p = project(sources, { layout: "per-dir" });
    await runOutline(p.cfg);
    const f = "husk/src/user.dir.husk";
    p.write(f, p.read(f).replace("function getUser(", "function fetchUser[was getUser]("));
    const r = await runOutline(p.cfg);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.kept).toEqual(["husk/src/user.dir.husk: src/user/service.ts"]);
    expect(p.read(f)).toContain("fetchUser[was getUser]");

    const forced = await runOutline(p.cfg, { force: true });
    expect(forced.exitCode).toBe(EXIT.ok);
    expect(forced.kept).toEqual([]);
    expect(p.read(f)).not.toContain("[was");
  });

  test("refreshes a stale section while another section keeps its pending edit", async () => {
    const p = project(sources, { layout: "single" });
    await runOutline(p.cfg);
    const f = "husk/outline.husk";
    p.write(f, p.read(f).replace("/** Get. */", "/** Fetch. */"));
    p.write("src/user/types.ts", "export interface User { id: string; name: string }\n");
    const r = await runOutline(p.cfg);
    expect(r.kept).toEqual(["husk/outline.husk: src/user/service.ts"]);
    const text = p.read(f);
    expect(text).toContain("/** Fetch. */");
    expect(text).toContain("export interface User { id: string; name: string }");
  });

  test("an unreadable outline blocks regeneration (husk cannot tell which edits to keep)", async () => {
    const p = project(sources, { layout: "single" });
    await runOutline(p.cfg);
    p.write("husk/outline.husk", p.read("husk/outline.husk").replace("{…}", "{…"));
    const r = await runOutline(p.cfg);
    expect(r.exitCode).toBe(EXIT.planErrors);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["syntax", "outline-unreadable"]);
  });

  test.each([
    // 06 §6.1: edited means the body hash doesn't match, nothing subtler. It plans to no ops.
    ["a whitespace-only change is an edit (it plans to nothing)", (t: string) => t.replace("{…}", "{ … }"), true],
    ["a doc edit is an edit", (t: string) => t.replace("/** Get. */", "/** Fetch. */"), true],
    ["moving a declaration between sections is an edit", (t: string) => t.replace("export interface User { id: string }\n", "").replace("// @file src/user/service.ts", "export interface User { id: string }\n// @file src/user/service.ts"), true],
    ["a new file section is an edit", (t: string) => `${t}\n// @file src/user/repo.ts\n`, true],
  ])("pending-edit detection: %s", async (_n, edit, kept) => {
    const p = project(sources, { layout: "single" });
    await runOutline(p.cfg);
    const edited = edit(p.read("husk/outline.husk"));
    p.write("husk/outline.husk", edited);
    const r = await runOutline(p.cfg);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.kept.length > 0).toBe(kept);
    if (kept) expect(p.read("husk/outline.husk")).toContain(edited.includes("Fetch") ? "/** Fetch. */" : edited.includes("{ … }") ? "{ … }" : "// @file src/user");
  });

  test("a stale section that was edited is kept and reported (0.1.0 discarded the edit)", async () => {
    const p = project(sources, { layout: "single" });
    await runOutline(p.cfg);
    p.write("husk/outline.husk", p.read("husk/outline.husk").replace("/** Get. */", "/** Edited. */"));
    p.write("src/user/service.ts", `${sources["src/user/service.ts"]}export const extra = 1;\n`);
    const r = await runOutline(p.cfg);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["section-conflict"]);
    expect(p.read("husk/outline.husk")).toContain("/** Edited. */");
  });

  test("removes outline files that are no longer produced", async () => {
    const p = project(sources, { layout: "per-file" });
    await runOutline(p.cfg);
    p.rm("src/index.ts");
    const r = await runOutline(p.cfg);
    expect(r.removed).toEqual(["src/index.ts.husk"]);
    expect(p.exists("husk/src/index.ts.husk")).toBe(false);
  });

  test("ephemeral mode defaults to .husk/", async () => {
    const p = project(sources, { mode: "ephemeral", layout: "single" });
    await runOutline(p.cfg);
    expect(p.exists(".husk/outline.husk")).toBe(true);
  });
});

describe("layouts", () => {
  const many: Record<string, string> = {};
  for (let i = 0; i < 5; i++) many[`src/small/f${i}.ts`] = `export const v${i} = ${i};\n`;
  many["src/big.ts"] = Array.from({ length: 20 }, (_, i) => `export function f${i}() {}\n`).join("");

  test("packed: small files share a directory outline, split by limits; big files go solo", async () => {
    const p = project(many, { layout: "packed", packed: { maxSectionsPerFile: 3, soloAboveLines: 10 } });
    const r = await runOutline(p.cfg);
    expect(r.written).toEqual(["src/big.ts.husk", "src/small.1.dir.husk", "src/small.2.dir.husk"]);
    expect(p.read("husk/src/small.1.dir.husk").match(/\/\/ @file/g)).toHaveLength(3);
  });

  test("root-level files", async () => {
    const p = project({ "index.ts": "export const a = 1;\n" }, { layout: "per-dir" });
    expect((await runOutline(p.cfg)).written).toEqual(["_root.dir.husk"]);
  });
});

describe("cli", () => {
  const cli = join(import.meta.dirname, "../../src/cli/bin.ts");
  const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });

  test("exit codes and output", () => {
    const p = project(sources, { layout: "single" });
    expect(run(p.root, "outline", "--check").status).toBe(EXIT.stale);
    const r = run(p.root, "outline");
    expect(r.status).toBe(EXIT.ok);
    expect(r.stdout).toBe("outlines: 1 written, 0 removed, 0 unchanged\n");
    expect(run(p.root, "outline", "--check").stdout).toBe("outlines are up to date\n");
    p.write("husk/outline.husk", p.read("husk/outline.husk").replace("getUser(", "load[was getUser]("));
    const kept = run(p.root, "outline");
    expect(kept.status).toBe(EXIT.ok);
    expect(kept.stdout).toContain("kept 1 section(s) with unapplied edits");
    const plan = run(p.root, "plan");
    expect(plan.status).toBe(EXIT.ok);
    expect(plan.stdout).toBe("husk plan: 1 op, 0 errors, 0 warnings\n  rename       src/user/service.ts:getUser → load\n");
    expect(run(p.root, "reset").status).toBe(EXIT.ok);
    expect(run(p.root, "plan").stdout).toBe("husk plan: 0 ops, 0 errors, 0 warnings\n");
    expect(run(p.root, "bogus").status).toBe(EXIT.usage);
    expect(run(p.root, "outline", "--nope").status).toBe(EXIT.usage);
  });

  test("invalid config is a usage error", () => {
    const p = project(sources);
    writeFileSync(join(p.root, "husk.config.json"), '{ "layout": "spiral" }');
    const r = run(p.root, "outline");
    expect(r.status).toBe(EXIT.usage);
    expect(r.stderr).toContain('"layout" must be one of');
  });
});

test("render options are part of the section hash: changing them makes outlines stale, not 'edited'", async () => {
  const p = project(sources, { layout: "single" });
  await runOutline(p.cfg);
  const cfg2 = resolveConfig(p.root, { layout: "single", maxInitChars: 5 });
  const check = await runOutline(cfg2, { check: true });
  expect(check.exitCode).toBe(EXIT.stale);
  const r = await runOutline(cfg2);
  expect(r.exitCode).toBe(EXIT.ok);
  expect(r.written).toEqual(["outline.husk"]);
});

test("outlines under other names (e.g. pre-.dir.husk naming) are migrated, keeping pending edits", async () => {
  const p = project(sources, { layout: "per-dir" });
  await runOutline(p.cfg);
  const edited = p.read("husk/src/user.dir.husk").replace("function getUser(", "function load[was getUser](");
  p.rm("husk/src/user.dir.husk");
  p.write("husk/src/user.husk", edited);
  const r = await runOutline(p.cfg);
  expect(r.removed).toEqual(["src/user.husk"]);
  expect(r.kept).toEqual(["husk/src/user.husk: src/user/service.ts"]);
  expect(p.read("husk/src/user.dir.husk")).toContain("load[was getUser]");
});
