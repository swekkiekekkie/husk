/**
 * Fixture runner (testing plan §3 L3/L4).
 *
 * Each case under test/fixtures/<area>/<case>/ has:
 *   README.md          what the case pins down (required)
 *   before/            a small project
 *   edit.husk          the edited outline sections. Headers may omit `#hash` for existing files;
 *                      the runner fills it in. Sections not mentioned keep their generated text.
 *   expected/plan.txt  the expected `husk plan` output
 *   expected/after/    the expected tree after `husk apply`    ─┐ exactly one
 *   expected/errors.txt  the expected apply diagnostics          ─┘
 *   expected/report.txt  warnings and notes from a successful apply (written when there are any)
 *   case.json          optional: { "config": {…}, "todo": "reason", "acceptRisk": true,
 *                        "closureExempt": { "<path>": "why re-outlining legitimately differs" } }
 *
 * O4 runtime equivalence: when before/run.ts exists, the project is transpiled and run (node) before
 * and after; stdout, stderr and exit code must be identical (case.json "runtimeMayDiffer" opts out,
 * for cases that accept a behaviour-changing risk).
 *
 * Oracles on every successful case: O1 golden tree, O2 no new type errors, O3 closure
 * (re-outlining the result gives the edited outline minus markers), O5 idempotence (plan is
 * empty afterwards), O7 files outside the plan are byte-identical.
 *
 * HUSK_UPDATE=1 rewrites expected/ files. Review the resulting diff before committing.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, test } from "vitest";
import { runApply } from "../src/commands/apply.ts";
import { runOutline } from "../src/commands/outline.ts";
import { runPlan } from "../src/commands/plan.ts";
import { Workspace } from "../src/engine/workspace.ts";
import { addRename, firstDifference, type RenameMap } from "../src/core/diff/compare.ts";
import type { Section } from "../src/backend-api/model.ts";
import { normalizeWs } from "../src/core/util/text.ts";
import { parseOutline } from "../src/core/outline/parse.ts";
import { formatDiagnostic, formatPlan } from "../src/core/plan/format.ts";
import { resolveConfig, type HuskConfig } from "../src/core/project/config.ts";
import { scanSources } from "../src/core/project/scan.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");
const UPDATE = process.env.HUSK_UPDATE === "1";
const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function listCases(): string[] {
  if (!existsSync(FIXTURES)) return [];
  const out: string[] = [];
  for (const area of readdirSync(FIXTURES).sort()) {
    const dir = join(FIXTURES, area);
    if (!statSync(dir).isDirectory()) continue;
    for (const c of readdirSync(dir).sort()) if (existsSync(join(dir, c, "before"))) out.push(`${area}/${c}`);
  }
  return out;
}

/**
 * A tree as bytes: each string is latin1, one character per byte. Decoding as UTF-8 would make a
 * file and its corrupted copy compare equal (F7).
 */
function readTree(root: string, skip: (rel: string) => boolean = () => false): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const rel = relative(root, abs).replace(/\\/g, "/");
      if (skip(rel)) continue;
      if (statSync(abs).isDirectory()) walk(abs);
      else out.set(rel, readFileSync(abs, "latin1"));
    }
  };
  walk(root);
  return out;
}

const huskArtifact = (rel: string) => rel === "husk" || rel.startsWith("husk/") || rel === "husk.config.json" || rel === ".git" || rel.startsWith(".git/");

function writeTree(root: string, tree: Map<string, string>): void {
  rmSync(root, { recursive: true, force: true });
  for (const [rel, text] of tree) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text, "latin1");
  }
}

/** Type errors of a project as "code message" strings, positions and file names dropped. */
async function typeErrors(cfg: HuskConfig): Promise<string[]> {
  const ws = new Workspace({ root: cfg.root, tsconfig: cfg.tsconfig, sources: await scanSources(cfg) });
  const p = ws.program();
  const diags = [...p.getSyntacticDiagnostics(), ...p.getSemanticDiagnostics()].filter((d) => d.file && !d.file.fileName.includes("node_modules"));
  return diags.map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`).sort();
}

/** O4: transpile a tree to CommonJS and run its run.ts; returns what an observer would see. */
function runTree(tree: Map<string, string>): { status: number | null; stdout: string; stderr: string } {
  const out = mkdtempSync(join(tmpdir(), "husk-run-"));
  temps.push(out);
  writeFileSync(join(out, "package.json"), '{ "type": "commonjs" }\n');
  for (const [rel, text] of tree) {
    if (!/\.(ts|tsx|js|jsx|mts|cts)$/.test(rel) || rel.endsWith(".d.ts")) continue;
    const js = ts.transpileModule(Buffer.from(text, "latin1").toString("utf8"), {
      fileName: rel,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React },
    }).outputText;
    const target = join(out, rel.replace(/\.(ts|tsx|jsx|mts|cts)$/, ".js"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, js);
  }
  const r = spawnSync(process.execPath, [join(out, "run.js")], { cwd: out, encoding: "utf8", timeout: 10_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr.split(out).join("<dir>") };
}

/** Merge edited sections into the generated outline; fill in missing hashes. */
function mergeEdits(generated: string, edit: string): string {
  const gen = parseOutline("gen", generated);
  const hashOf = new Map(gen.sections.map((s) => [s.path, s.hash!]));
  const rawOf = new Map(gen.sections.map((s, i) => [s.path, gen.raw[i]!]));
  const filled = edit.replace(/^(\/\/ @file (\S+)(?: \[was (\S+)\])?)[ \t]*$/gm, (line, head: string, path: string, was?: string) => {
    const h = hashOf.get(was ?? path);
    return h ? `${head} #${h}` : line;
  });
  const ed = parseOutline("edit.husk", filled);
  const replaced = new Set(ed.sections.map((s) => s.wasPath ?? s.path));
  const kept = gen.sections.filter((s) => !replaced.has(s.path)).map((s) => rawOf.get(s.path)!);
  return `${["// husk outline v1", ...kept, ...ed.raw].join("\n\n")}\n`;
}

/**
 * O3 closure: the regenerated section must equal the intended (edited) section, modulo the
 * plan's renames (untouched sections still mention old names) and file-rename specifiers.
 * Returns a description of the first mismatch, or null.
 */
function closureMismatch(intended: Section, regen: Section | undefined, renames: RenameMap, filesRenamed: boolean, autoExported: Set<string>): string | null {
  if (!regen) return "section missing after apply";
  const words = (t: string | null) => (t === null ? null : normalizeWs(t).replace(/[A-Za-z_$#][\w$]*/g, (w) => oldNameOf(renames, w)));
  if (!filesRenamed && intended.reexports.join(";") !== regen.reexports.map((r) => words(r)).join(";")) return `reexports: ${intended.reexports} vs ${regen.reexports}`;
  if (intended.items.length !== regen.items.length) return `item count ${intended.items.length} vs ${regen.items.length}`;
  for (let i = 0; i < intended.items.length; i++) {
    const a = intended.items[i]!;
    const b = regen.items[i]!;
    const label = `item ${i} (${a.names.join(",") || a.kind})`;
    // husk adds `export` where moved code needs it and reports it (info export-added): allowed.
    const exportOk = a.exported === b.exported || (a.exported === "no" && b.exported === "named" && autoExported.has(`${intended.path}\0${a.names[0]}`));
    if (a.kind !== b.kind || !exportOk) return `${label}: kind/export`;
    if (a.names.join(",") !== b.names.join(",")) return `${label}: names ${a.names} vs ${b.names}`;
    if (words(a.doc) !== words(b.doc)) return `${label}: doc`;
    const d = firstDifference(a.text, b.text, intended.path, renames, { ignoreExport: true }); // export status is compared above
    if (d && !(filesRenamed && d.base.startsWith('"'))) return `${label}: text \`${d.base}\` vs \`${d.edited}\``;
    if (a.members.map((m) => `${m.name}|${words(m.doc)}`).join(";") !== b.members.map((m) => `${m.name}|${words(m.doc)}`).join(";")) return `${label}: members`;
    if (JSON.stringify(a.params.map((s) => s.map((p) => p.name))) !== JSON.stringify(b.params.map((s) => s.map((p) => oldNameOf(renames, p.name))))) {
      if (JSON.stringify(a.params) !== JSON.stringify(b.params)) return `${label}: params`;
    }
  }
  return null;
}

function oldNameOf(renames: RenameMap, w: string): string {
  const olds = renames.get(w);
  return olds && olds.size === 1 ? [...olds][0]! : w;
}

function expectFile(path: string, actual: string): void {
  if (UPDATE) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  expect(existsSync(path), `missing ${relative(FIXTURES, path)} (run with HUSK_UPDATE=1 to create it)`).toBe(true);
  expect(actual).toBe(readFileSync(path, "utf8"));
}

const cases = listCases();

describe("fixtures", () => {
  test("every case has a README", () => {
    for (const c of cases) expect(existsSync(join(FIXTURES, c, "README.md")), `${c}/README.md`).toBe(true);
  });

  test.each(cases)("%s", async (name) => {
    const dir = join(FIXTURES, name);
    const caseJson = existsSync(join(dir, "case.json")) ? (JSON.parse(readFileSync(join(dir, "case.json"), "utf8")) as { config?: Record<string, unknown>; todo?: string; closureExempt?: Record<string, string>; acceptRisk?: boolean; runtimeMayDiffer?: string }) : {};
    if (caseJson.todo) {
      console.warn(`todo: ${name}: ${caseJson.todo}`);
      return;
    }
    // Update mode starts from a clean slate, so a stale errors.txt or after/ can't linger.
    if (UPDATE) rmSync(join(dir, "expected"), { recursive: true, force: true });
    const root = mkdtempSync(join(tmpdir(), "husk-fixture-"));
    temps.push(root);
    cpSync(join(dir, "before"), root, { recursive: true });
    const cfg = resolveConfig(root, { layout: "single", ...caseJson.config });
    const before = readTree(root, huskArtifact);

    await runOutline(cfg);
    const outlinePath = join(root, cfg.outlineDir, "outline.husk");
    const edited = mergeEdits(readFileSync(outlinePath, "utf8"), readFileSync(join(dir, "edit.husk"), "utf8"));
    writeFileSync(outlinePath, edited);

    const { plan } = await runPlan(cfg);
    expectFile(join(dir, "expected/plan.txt"), formatPlan(plan));

    const errorsFile = join(dir, "expected/errors.txt");
    const typeErrorsBefore = await typeErrors(cfg);
    const result = await runApply(cfg, { force: true, acceptRisk: !!caseJson.acceptRisk });
    const after = readTree(root, huskArtifact);

    if (existsSync(errorsFile) || (UPDATE && result.exitCode !== 0)) {
      // Only cases under errors/ are meant to fail; anywhere else this is a regression.
      expect(name.startsWith("errors/"), `${name} failed to apply:\n${result.diagnostics.map(formatDiagnostic).join("\n")}`).toBe(true);
      expectFile(errorsFile, `${result.diagnostics.map(formatDiagnostic).join("\n")}\n`);
      expect(result.exitCode).not.toBe(0);
      expect(after).toEqual(before); // nothing written on failure
      return;
    }
    expect(result.diagnostics.filter((d) => d.severity === "error").map(formatDiagnostic)).toEqual([]);
    expect(result.exitCode).toBe(0);
    const notes = result.diagnostics.filter((d) => d.severity !== "error").map(formatDiagnostic);
    const reportFile = join(dir, "expected/report.txt");
    if (notes.length > 0 || existsSync(reportFile)) expectFile(reportFile, notes.length > 0 ? `${notes.join("\n")}\n` : "");

    // O1 golden
    const expectedDir = join(dir, "expected/after");
    if (UPDATE) writeTree(expectedDir, after);
    else {
      expect(existsSync(expectedDir), `missing expected/after for ${name}`).toBe(true);
      expect(Object.fromEntries(after)).toEqual(Object.fromEntries(readTree(expectedDir)));
    }

    // O2 no new type errors
    const typeErrorsAfter = await typeErrors(cfg);
    for (const e of typeErrorsAfter) expect(typeErrorsBefore, `new type error after apply: ${e}`).toContain(e);

    // O3 closure: outline(after) == edited outline without markers, modulo the plan's renames
    const regenerated = new Map(parseOutline("regen", readFileSync(outlinePath, "utf8")).sections.map((s) => [s.path, s]));
    const intended = parseOutline("edited", edited).sections;
    const renames: RenameMap = new Map();
    for (const op of plan.ops) {
      if (op.op === "rename") addRename(renames, op.to, op.name);
      if (op.op === "renameMember") addRename(renames, op.to, op.member);
      if (op.op === "renameParam") addRename(renames, op.to, op.name);
    }
    const filesRenamed = plan.ops.some((o) => o.op === "renameFile");
    const autoExported = new Set(
      result.diagnostics.filter((d) => d.code === "export-added").map((d) => `${d.file}\0${/^exported (\S+) in/.exec(d.message)?.[1]}`),
    );
    for (const s of intended) {
      if (caseJson.closureExempt?.[s.path]) continue;
      expect(closureMismatch(s, regenerated.get(s.path), renames, filesRenamed, autoExported), `closure for ${s.path}`).toBeNull();
    }

    // O4 runtime equivalence
    if (before.has("run.ts")) {
      const was = runTree(before);
      const now = runTree(after);
      expect(was.status, `run.ts must succeed before the refactor:\n${was.stderr}`).toBe(0);
      if (caseJson.runtimeMayDiffer) expect(now.status).toBe(0);
      else expect(now).toEqual(was);
    }

    // O5 idempotence
    const again = await runPlan(cfg);
    expect(again.plan.ops).toEqual([]);
    expect(again.plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    // O7 untouched files
    const touched = new Set([...result.written, ...result.renamed.flatMap((r) => [r.from, r.to])]);
    for (const [rel, text] of before) if (!touched.has(rel)) expect(after.get(rel), `untouched file ${rel}`).toBe(text);
  });
});
