import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { EXIT, runOutline } from "../../src/commands/outline.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { resolveConfig } from "../../src/core/project/config.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "husk-plan-"));
  dirs.push(root);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  const cfg = resolveConfig(root, { layout: "single" });
  const outline = join(root, "husk/outline.husk");
  return { cfg, read: () => readFileSync(outline, "utf8"), write: (t: string) => writeFileSync(outline, t) };
}

const files = { "src/a.ts": "export function foo(x: number) {\n  return x;\n}\n", "src/b.ts": "export const y = 1;\n" };

test("no outlines yet", async () => {
  const p = project(files);
  const r = await runPlan(p.cfg);
  expect(r.exitCode).toBe(EXIT.planErrors);
  expect(r.plan.diagnostics.map((d) => d.code)).toEqual(["no-outlines"]);
});

test("plan of an edited outline", async () => {
  const p = project(files);
  await runOutline(p.cfg);
  p.write(p.read().replace("export function foo(x: number) {…}\n", "").replace("export const y = 1;", "export const y = 1;\nexport function bar[was foo](value: number) {…}"));
  const r = await runPlan(p.cfg);
  expect(r.exitCode).toBe(EXIT.ok);
  // Ops name their subject by node id (06 §5.2): the source file, its hash, the item's index.
  const node = (r.plan.ops[0] as { node: string }).node;
  expect(node).toMatch(/^src\/a\.ts#[0-9a-f]{8}:0$/);
  expect(r.plan.ops).toEqual([
    { op: "rename", node, binding: 0, file: "src/a.ts", name: "foo", to: "bar" },
    { op: "renameParam", node, file: "src/a.ts", owner: "foo", signature: 0, index: 0, name: "x", to: "value" },
    { op: "move", node, file: "src/a.ts", name: "foo", to: "src/b.ts" },
  ]);
});

test("outline syntax errors are reported with outline locations, and no diff is attempted", async () => {
  const p = project(files);
  await runOutline(p.cfg);
  p.write(p.read().replace("export const y = 1;", "export const y = ;;("));
  const r = await runPlan(p.cfg);
  expect(r.exitCode).toBe(EXIT.planErrors);
  expect(r.plan.ops).toEqual([]);
  expect(new Set(r.plan.diagnostics.map((d) => d.code))).toEqual(new Set(["syntax"]));
  expect(r.plan.diagnostics[0]!.file).toBe("husk/outline.husk");
});

test("an edit made stale by a later source change is refused", async () => {
  const p = project(files);
  await runOutline(p.cfg);
  p.write(p.read().replace("function foo(", "function bar[was foo]("));
  writeFileSync(join(p.cfg.root, "src/a.ts"), `${files["src/a.ts"]}export const z = 2;\n`);
  const r = await runPlan(p.cfg);
  expect(r.plan.diagnostics.map((d) => d.code)).toEqual(["stale-section"]);
});
