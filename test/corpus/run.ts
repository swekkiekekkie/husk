/**
 * Real-world corpus test and refactor monkey (testing plan L6).
 *
 *   node test/corpus/run.ts [--repo <name>] [--seeds <n>] [--from <seed>] [--ops <n>] [--verbose]
 *
 * For each pinned repo (test/corpus/corpus.json, fetched into .corpus-cache/):
 *  1. outline the whole repo: every outline must read back without errors (P8 on real code), and
 *     an unedited outline must give an empty plan (P3);
 *  2. for each seed, apply a few random refactors made with husk's own edit commands (rename a
 *     declaration or member, move declarations to another or a new file, reorder, rename a file),
 *     then plan and apply. Refusing is fine; crashing, internal errors, new type errors, or a
 *     non-empty plan afterwards are failures, printed with a command that reproduces them.
 *
 * Dependencies of the repos are never installed (no third-party install scripts run). Type errors
 * from missing dependencies exist before and after alike; only counts per error code that grow
 * are reported.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { runApply } from "../../src/commands/apply.ts";
import { EditError, runMove, runRename, runReorder } from "../../src/commands/edit.ts";
import { readOutlines, runOutline } from "../../src/commands/outline.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { Workspace } from "../../src/engine/workspace.ts";
import type { Diagnostic, Section } from "../../src/backend-api/model.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { formatDiagnostic } from "../../src/core/plan/format.ts";
import { resolveConfig, type HuskConfig } from "../../src/core/project/config.ts";
import { scanSources } from "../../src/core/project/scan.ts";

interface Repo {
  name: string;
  url: string;
  sha: string;
  include: string[];
}

const ROOT = join(import.meta.dirname, "../..");
const CACHE = join(ROOT, ".corpus-cache");
const { values } = parseArgs({
  options: { repo: { type: "string" }, seeds: { type: "string", default: "10" }, from: { type: "string", default: "1" }, ops: { type: "string", default: "3" }, verbose: { type: "boolean" } },
});
const repos = (JSON.parse(readFileSync(join(import.meta.dirname, "corpus.json"), "utf8")) as { repos: Repo[] }).repos.filter((r) => !values.repo || r.name === values.repo);

/**
 * "Cannot find module / type definitions" errors: dependencies are not installed, so these exist
 * anyway, and a moved declaration that imports a missing package legitimately repeats one.
 */
const MISSING_DEPS = new Set([2307, 2591, 2580, 2875, 7016, 2688, 2792]);

/** Codes husk may legitimately refuse a random refactor with. */
const REFUSALS = new Set([
  "name-conflict", "move-name-conflict", "move-namespace-conflict", "eval-tdz", "export-in-use", "cannot-export", "cannot-move", "cannot-rename",
  "ambiguous-move", "ambiguous-was", "duplicate-claim", "file-rename-conflict", "stmt-edited", "pinned-file", "unsupported-edit",
  "move-mutable-binding", "move-jsx-target", "verify-failed",
]);
/** Codes that mean husk itself is wrong. */
/** husk bugs, at any severity (`internal-render` is a warning since N3: the file is shown without an outline). */
const BUGS = new Set(["internal-render", "internal-edit-conflict", "internal-lost-node", "closure-mismatch", "unexplained-edit", "syntax", "was-misplaced", "malformed-was", "bad-section-header", "write-failed"]);

function fetchRepo(r: Repo): string {
  const dir = join(CACHE, r.name);
  if (!existsSync(dir)) {
    mkdirSync(CACHE, { recursive: true });
    execFileSync("git", ["clone", "-q", "--filter=blob:none", r.url, dir], { stdio: "inherit" });
  }
  const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== r.sha) {
    execFileSync("git", ["-C", dir, "fetch", "-q", "--depth", "1", "origin", r.sha], { stdio: "inherit" });
    execFileSync("git", ["-C", dir, "checkout", "-q", r.sha], { stdio: "inherit" });
  }
  return dir;
}

/** Fresh working copy (no .git) of a repo. */
function workCopy(src: string): string {
  const dst = mkdtempSync(join(tmpdir(), "husk-corpus-"));
  cpSync(src, dst, { recursive: true, filter: (p) => !p.includes("/.git") && !p.includes("/node_modules") });
  return dst;
}

function config(root: string, r: Repo): HuskConfig {
  return resolveConfig(root, { layout: "single", mode: "ephemeral", include: r.include, exclude: ["**/*.d.ts"] });
}

type Counts = Map<number | string, { n: number; sample: string }>;

/** Type errors per file: counts per code (missing names keyed by name, see below). */
async function errorsByFile(cfg: HuskConfig): Promise<Map<string, Counts>> {
  const ws = new Workspace({ root: cfg.root, tsconfig: cfg.tsconfig, sources: await scanSources(cfg) });
  const p = ws.program();
  const out = new Map<string, Counts>();
  for (const sf of p.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes("/node_modules/") || !sf.fileName.startsWith(cfg.root)) continue;
    const counts: Counts = new Map();
    for (const d of [...p.getSyntacticDiagnostics(sf), ...p.getSemanticDiagnostics(sf)]) {
      if (d.category !== ts.DiagnosticCategory.Error || MISSING_DEPS.has(d.code)) continue;
      const message = ts.flattenDiagnosticMessageText(d.messageText, " ");
      // "Cannot find name X" (2304, or 2552 with a suggestion): TypeScript reports a varying number of
      // these for names that were never resolvable (missing dependencies). What matters is whether
      // a name becomes unresolvable that wasn't before, e.g. because an import was lost.
      const missing = d.code === 2304 || d.code === 2552 ? /Cannot find name '([^']+)'/.exec(message)?.[1] : undefined;
      const key = missing !== undefined ? `2304:${missing}` : d.code;
      const e = counts.get(key) ?? { n: 0, sample: `${ws.rel(sf.fileName)}: ${message}` };
      e.n = missing !== undefined ? 1 : e.n + 1;
      counts.set(key, e);
    }
    out.set(ws.rel(sf.fileName), counts);
  }
  return out;
}

/** Sum of per-file counts over a set of files (missing-name keys count once overall). */
function sum(byFile: Map<string, Counts>, files: Iterable<string>): Counts {
  const out: Counts = new Map();
  for (const f of files) {
    for (const [k, v] of byFile.get(f) ?? []) {
      const e = out.get(k) ?? { n: 0, sample: v.sample };
      e.n = typeof k === "string" ? 1 : e.n + v.n;
      out.set(k, e);
    }
  }
  return out;
}

/** Files changed by the refactor plus the files that import them (statically). */
function affected(root: string, files: string[], changed: Set<string>): Set<string> {
  const out = new Set(changed);
  for (const f of files) {
    if (out.has(f)) continue;
    const text = readFileSync(join(root, f), "utf8");
    for (const imp of ts.preProcessFile(text, true, true).importedFiles) {
      if (!imp.fileName.startsWith(".")) continue;
      const target = join(f, "..", imp.fileName).replace(/\.(js|jsx|mjs|cjs)$/, "");
      if ([...changed].some((c) => c.replace(/\.(ts|tsx|mts|cts|js|jsx)$/, "") === target || c.replace(/\/index\.(ts|tsx|js|jsx)$/, "") === target)) {
        out.add(f);
        break;
      }
    }
  }
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function sections(cfg: HuskConfig): Promise<Section[]> {
  const out: Section[] = [];
  for (const [f, t] of await readOutlines(cfg)) out.push(...parseOutline(f, t).sections);
  return out;
}

type Outcome = { kind: "applied" | "refused" | "skipped" | "FAIL"; detail: string; ops: string[] };

async function monkey(r: Repo, src: string, seed: number, nOps: number, baseline: Map<string, Counts>): Promise<Outcome> {
  const root = workCopy(src);
  const cfg = config(root, r);
  const rnd = mulberry32(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const done: string[] = [];
  try {
    await runOutline(cfg);
    for (let i = 0; i < nOps; i++) {
      const secs = (await sections(cfg)).filter((s) => s.hash !== null && /\.(ts|tsx)$/.test(s.path));
      const withDecls = secs.filter((s) => s.items.some((it) => it.names.length > 0 && !["stmt", "export-list", "export-default"].includes(it.kind)));
      if (withDecls.length === 0) break;
      const sec = pick(withDecls);
      const decls = sec.items.filter((it) => it.names.length > 0 && !["stmt", "export-list", "export-default"].includes(it.kind) && it.names[0] !== "default");
      if (decls.length === 0) continue;
      const item = pick(decls);
      const name = item.names[0]!;
      const kind = pick(["rename", "rename", "move", "move", "reorder", "member", "file"]);
      try {
        if (kind === "rename") {
          await runRename(cfg, `${sec.path}#${name}`, `${name}M${seed}`);
          done.push(`rename ${sec.path}#${name}`);
        } else if (kind === "member") {
          const m = item.members.filter((x) => /^[A-Za-z_$][\w$]*$/.test(x.name) && x.kind !== "constructor");
          if (m.length === 0) continue;
          const mm = pick(m);
          await runRename(cfg, `${sec.path}#${name}.${mm.name}`, `${mm.name}M${seed}`);
          done.push(`rename ${sec.path}#${name}.${mm.name}`);
        } else if (kind === "move") {
          const dir = sec.path.split("/").slice(0, -1).join("/");
          const siblings = secs.filter((s) => s.path !== sec.path && s.path.startsWith(`${dir}/`) && !s.path.slice(dir.length + 1).includes("/"));
          const to = siblings.length > 0 && rnd() < 0.6 ? pick(siblings).path : `${dir}/monkey_${seed}_${i}.ts`;
          await runMove(cfg, `${sec.path}#${name}`, to);
          done.push(`mv ${sec.path}#${name} ${to}`);
        } else if (kind === "reorder") {
          const others = decls.filter((d) => d !== item);
          if (others.length === 0) continue;
          const anchor = pick(others).names[0]!;
          await runReorder(cfg, sec.path, name, rnd() < 0.5 ? { before: anchor } : { after: anchor });
          done.push(`reorder ${sec.path} ${name} near ${anchor}`);
        } else {
          const to = sec.path.replace(/(\.tsx?)$/, `_m${seed}$1`);
          const outlines = await readOutlines(cfg);
          for (const [f, t] of outlines) {
            const re = new RegExp(`^// @file ${sec.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (#[0-9a-f.]+)$`, "m");
            if (re.test(t)) writeFileSync(join(cfg.root, cfg.outlineDir, f), t.replace(re, `// @file ${to} [was ${sec.path}] $1`));
          }
          done.push(`file ${sec.path} → ${to}`);
        }
      } catch (e) {
        if (e instanceof EditError) continue; // e.g. an edit made earlier in this seed already changed things
        throw e;
      }
    }
    if (done.length === 0) return { kind: "skipped", detail: "no ops", ops: done };

    const { plan } = await runPlan(cfg);
    const bad = (ds: Diagnostic[]) => ds.filter((d) => (BUGS.has(d.code) || (d.severity === "error" && !REFUSALS.has(d.code))) && d.code !== "risk-not-accepted");
    const planBugs = bad(plan.diagnostics);
    if (planBugs.length > 0) return { kind: "FAIL", detail: `plan: ${planBugs.map(formatDiagnostic).join("; ")}`, ops: done };
    if (plan.diagnostics.some((d) => d.severity === "error")) return { kind: "refused", detail: `plan: ${[...new Set(plan.diagnostics.filter((d) => d.severity === "error").map((d) => d.code))].join(",")}`, ops: done };

    const result = await runApply(cfg, { force: true, acceptRisk: true });
    if (result.exitCode !== 0) {
      const bugs = bad(result.diagnostics);
      if (bugs.length > 0) return { kind: "FAIL", detail: `apply: ${bugs.map(formatDiagnostic).join("; ")}`, ops: done };
      return { kind: "refused", detail: `apply: ${[...new Set(result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code))].join(",")}`, ops: done };
    }
    // No new type errors (per code), unless husk warned that code moved across a @ts-nocheck boundary.
    if (result.diagnostics.some((d) => d.code === "ts-nocheck-boundary")) return { kind: "applied", detail: `(ts-nocheck boundary warned) ${result.applied.join(" | ")}`, ops: done };
    // Compare over the affected files only: elsewhere, TypeScript's reporting of pre-existing
    // errors (missing dependencies) can vary with checking order.
    const afterByFile = await errorsByFile(cfg);
    const renamedFrom = new Map(result.renamed.map((x) => [x.to, x.from]));
    const changed = new Set([...result.written, ...result.renamed.map((x) => x.to)]);
    const now = affected(cfg.root, [...afterByFile.keys()], changed);
    const was = new Set([...now].map((f) => renamedFrom.get(f) ?? f));
    const before = sum(baseline, was);
    const after = sum(afterByFile, now);
    const grown = [...after].filter(([code, v]) => v.n > (before.get(code)?.n ?? 0));
    if (grown.length > 0) {
      return { kind: "FAIL", detail: `new type errors: ${grown.map(([c, v]) => `${typeof c === "number" ? `TS${c}` : c} ${before.get(c)?.n ?? 0}→${v.n} (e.g. ${v.sample})`).join("; ")}`, ops: done };
    }
    // Idempotence.
    const again = await runPlan(cfg);
    if (again.plan.ops.length > 0 || again.plan.diagnostics.some((d) => d.severity === "error")) {
      return { kind: "FAIL", detail: `plan after apply is not empty: ${again.plan.ops.length} ops; ${again.plan.diagnostics.map(formatDiagnostic).join("; ")}`, ops: done };
    }
    return { kind: "applied", detail: result.applied.join(" | "), ops: done };
  } catch (e) {
    return { kind: "FAIL", detail: `crash: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, ops: done };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

let failures = 0;
for (const r of repos) {
  const src = fetchRepo(r);
  const t0 = Date.now();
  // 1. Outline the whole repo; an unedited outline gives an empty plan.
  const root = workCopy(src);
  const cfg = config(root, r);
  const o = await runOutline(cfg);
  const files = (await scanSources(cfg)).length;
  const internal = o.diagnostics.filter((d) => d.severity === "error" || BUGS.has(d.code));
  const p = await runPlan(cfg);
  const outlineBytes = [...(await readOutlines(cfg)).values()].reduce((n, t) => n + t.length, 0);
  const sourceBytes = (await scanSources(cfg)).reduce((n, f) => n + readFileSync(join(root, f), "utf8").length, 0);
  const baseline = await errorsByFile(cfg);
  rmSync(root, { recursive: true, force: true });
  console.log(`\n${r.name} @ ${r.sha.slice(0, 10)}: ${files} files, outline ${Math.round((outlineBytes / sourceBytes) * 100)}% of source, ${[...baseline.values()].reduce((n, c) => n + [...c.values()].reduce((m, v) => m + v.n, 0), 0)} pre-existing type errors (no deps installed), ${Date.now() - t0} ms`);
  if (internal.length > 0 || p.plan.ops.length > 0 || p.plan.diagnostics.some((d) => d.severity === "error")) {
    failures++;
    console.log(`  FAIL outline/plan on the unedited repo: ${[...internal, ...p.plan.diagnostics].map(formatDiagnostic).join("\n    ")}; ${p.plan.ops.length} ops`);
    continue;
  }
  // 2. Monkey.
  const tally = { applied: 0, refused: 0, skipped: 0, FAIL: 0 };
  const from = Number(values.from);
  for (let seed = from; seed < from + Number(values.seeds); seed++) {
    const t = Date.now();
    const out = await monkey(r, src, seed, Number(values.ops), baseline);
    tally[out.kind]++;
    if (out.kind === "FAIL") {
      failures++;
      console.log(`  FAIL seed ${seed} [${out.ops.join("; ")}]\n    ${out.detail}\n    repro: node test/corpus/run.ts --repo ${r.name} --from ${seed} --seeds 1 --ops ${values.ops}`);
    } else if (values.verbose) console.log(`  ${out.kind.padEnd(8)} seed ${seed} (${Date.now() - t} ms) [${out.ops.join("; ")}] ${out.detail}`);
  }
  console.log(`  monkey: ${tally.applied} applied, ${tally.refused} refused, ${tally.skipped} skipped, ${tally.FAIL} failed`);
}
process.exit(failures > 0 ? 1 : 0);
