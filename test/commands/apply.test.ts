import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runApply } from "../../src/commands/apply.ts";
import { EXIT, runOutline } from "../../src/commands/outline.ts";
import { resolveConfig } from "../../src/core/project/config.ts";

const dirs: string[] = [];
afterEach(() => {
  delete process.env.HUSK_FAULT_AFTER_WRITES;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

const files = {
  "src/user.ts": "export function getUser(id: string) {\n  return id;\n}\n",
  "src/a.ts": 'import { getUser } from "./user";\nexport const a = getUser("a");\n',
  "src/b.ts": 'import { getUser } from "./user";\nexport const b = getUser("b");\n',
};

async function project(opts: { git?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "husk-apply-"));
  dirs.push(root);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  if (opts.git) {
    writeFileSync(join(root, ".gitignore"), "husk/\n");
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "init");
  }
  const cfg = resolveConfig(root, { layout: "single" });
  await runOutline(cfg);
  const outline = join(root, "husk/outline.husk");
  const edit = (f: (t: string) => string) => writeFileSync(outline, f(readFileSync(outline, "utf8")));
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const snapshot = () => Object.fromEntries(Object.keys(files).map((p) => [p, existsSync(join(root, p)) ? read(p) : null]));
  return { root, cfg, edit, read, snapshot };
}

const renameGetUser = (t: string) => t.replace("function getUser(", "function fetchUser[was getUser](");

describe("husk apply", () => {
  test("--dry-run prints a diff and writes nothing", async () => {
    const p = await project();
    p.edit(renameGetUser);
    const before = p.snapshot();
    const r = await runApply(p.cfg, { dryRun: true });
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.diff).toContain('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-import { getUser } from "./user";\n-export const a = getUser("a");\n+import { fetchUser } from "./user";\n+export const a = fetchUser("a");\n');
    expect(r.applied).toEqual(["rename  src/user.ts:getUser → fetchUser (5 references)"]);
    expect(p.snapshot()).toEqual(before);
    expect(p.read("husk/outline.husk")).toContain("[was getUser]"); // the edit is still pending
  });

  test("applies, regenerates outlines, and a second apply is a no-op", async () => {
    const p = await project();
    p.edit(renameGetUser);
    const r = await runApply(p.cfg);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.written).toEqual(["src/a.ts", "src/b.ts", "src/user.ts"]);
    expect(p.read("src/a.ts")).toBe('import { fetchUser } from "./user";\nexport const a = fetchUser("a");\n');
    expect(p.read("husk/outline.husk")).not.toContain("[was");
    const again = await runApply(p.cfg);
    expect(again.plan.ops).toEqual([]);
    expect(again.written).toEqual([]);
  });

  test("plan errors stop apply before anything is written", async () => {
    const p = await project();
    p.edit((t) => t.replace("getUser(id: string)", "getUser(id: number)"));
    const before = p.snapshot();
    const r = await runApply(p.cfg);
    expect(r.exitCode).toBe(EXIT.planErrors);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["unsupported-edit"]);
    expect(p.snapshot()).toEqual(before);
  });

  test("refuses to touch files with uncommitted changes; --force overrides", async () => {
    const p = await project({ git: true });
    writeFileSync(join(p.root, "src/b.ts"), `${files["src/b.ts"]}// wip\n`);
    // Re-outline so b.ts is not stale; the local change is in git's working tree only.
    await runOutline(p.cfg, { force: true });
    p.edit(renameGetUser);
    const r = await runApply(p.cfg);
    expect(r.exitCode).toBe(EXIT.planErrors);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["dirty-tree"]);
    expect(r.diagnostics[0]!.message).toContain("src/b.ts");
    expect(p.read("src/user.ts")).toBe(files["src/user.ts"]);
    expect((await runApply(p.cfg, { force: true })).exitCode).toBe(EXIT.ok);
    expect(p.read("src/user.ts")).toContain("fetchUser");
  });

  test("atomicity: a write failure part-way leaves every file untouched and no temp files", async () => {
    const p = await project();
    p.edit(renameGetUser);
    const before = p.snapshot();
    process.env.HUSK_FAULT_AFTER_WRITES = "2";
    const r = await runApply(p.cfg);
    expect(r.exitCode).toBe(EXIT.planErrors);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["write-failed"]);
    expect(p.snapshot()).toEqual(before);
    expect(readdirSync(join(p.root, "src")).sort()).toEqual(["a.ts", "b.ts", "user.ts"]);
  });

  test("file renames use git mv, so history follows the file", async () => {
    const p = await project({ git: true });
    p.edit((t) => t.replace("// @file src/user.ts", "// @file src/users.ts [was src/user.ts]"));
    const r = await runApply(p.cfg);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.renamed).toEqual([{ from: "src/user.ts", to: "src/users.ts" }]);
    expect(git(p.root, "status", "--porcelain").stdout).toContain("R  src/user.ts -> src/users.ts");
    expect(p.read("src/a.ts")).toContain('from "./users"');
  });
});

describe("cli", () => {
  const cli = join(import.meta.dirname, "../../src/cli/bin.ts");
  test("apply --dry-run output", async () => {
    const p = await project();
    p.edit(renameGetUser);
    const r = spawnSync(process.execPath, [cli, "apply", "--dry-run"], { cwd: p.root, encoding: "utf8" });
    expect(r.status).toBe(EXIT.ok);
    expect(r.stdout).toContain("--- a/src/user.ts\n+++ b/src/user.ts\n@@ -1,3 +1,3 @@\n-export function getUser(id: string) {\n+export function fetchUser(id: string) {\n   return id;\n }\n");
    expect(r.stdout).toContain("would rename  src/user.ts:getUser → fetchUser (5 references)");
    const nothing = spawnSync(process.execPath, [cli, "apply"], { cwd: p.root, encoding: "utf8" });
    expect(nothing.stdout).toContain("applied: 3 file(s) written, 0 renamed; outlines regenerated");
    const again = spawnSync(process.execPath, [cli, "apply"], { cwd: p.root, encoding: "utf8" });
    expect(again.stdout).toBe("nothing to apply: the outlines match the code\n");
  });
});

describe("unified diff", () => {
  test("round-trips: applying the printed hunks to the old text gives the new text", async () => {
    const { unifiedDiff } = await import("../../src/core/util/unidiff.ts");
    const fc = (await import("fast-check")).default;
    const applyPatch = (before: string, patch: string): string => {
      const a = before.endsWith("\n") ? before.slice(0, -1).split("\n") : before === "" ? [] : before.split("\n");
      const out: string[] = [];
      let i = 0;
      for (const hunk of patch.split(/^@@ /m).slice(1)) {
        const m = /^-(\d+),(\d+)/.exec(hunk)!;
        const start = Number(m[2]) === 0 ? Number(m[1]) : Number(m[1]) - 1;
        while (i < start) out.push(a[i++]!);
        for (const line of hunk.split("\n").slice(1)) {
          if (line === "") continue;
          if (line[0] === " ") out.push(a[i++]!);
          else if (line[0] === "-") i++;
          else if (line[0] === "+") out.push(line.slice(1));
        }
      }
      while (i < a.length) out.push(a[i++]!);
      return out.length ? `${out.join("\n")}\n` : "";
    };
    const doc = fc.array(fc.constantFrom("a", "b", "c", "d", ""), { maxLength: 30 }).map((ls) => (ls.length ? `${ls.join("\n")}\n` : ""));
    fc.assert(
      fc.property(doc, doc, (x, y) => {
        if (x === y) return;
        expect(applyPatch(x, unifiedDiff("f", x, y))).toBe(y);
      }),
      { numRuns: 500 },
    );
  });
});
