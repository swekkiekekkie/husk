/**
 * `husk apply [--dry-run] [--force]` (design §7, §8).
 */
import type { Diagnostic } from "../model.ts";
import { applyPlan } from "../apply/apply.ts";
import { RISK_CODES } from "../check/evalorder.ts";
import { guardDirty, guardIndex, writeChanges, WriteFailedError } from "../apply/commit.ts";
import { residualReferences } from "../apply/residual.ts";
import { verifyTypes, type VerifyMode } from "../apply/verify.ts";
import { Workspace } from "../engine/workspace.ts";
import { hasErrors, type Plan } from "../plan/plan.ts";
import { checkChanges, checkOutlineFiles } from "../project/boundary.ts";
import { runHooks } from "../project/hooks.ts";
import type { HuskConfig } from "../project/config.ts";
import { scanSources } from "../project/scan.ts";
import { unifiedDiff } from "../util/unidiff.ts";
import { EXIT, readOutlines, runOutline } from "./outline.ts";
import { runPlan } from "./plan.ts";

export interface ApplyOptions {
  dryRun?: boolean;
  force?: boolean;
  /** Accept evaluation-order risk warnings (design §6). */
  acceptRisk?: boolean;
  /** Type-check before/after and refuse new errors (design §7.3). */
  verify?: VerifyMode;
}

export interface ApplyResult {
  exitCode: number;
  plan: Plan;
  /** What was (or, with --dry-run, would be) done, one line per op. */
  applied: string[];
  /** Unified diff of all changes (always computed; printed for --dry-run). */
  diff: string;
  written: string[];
  renamed: Array<{ from: string; to: string }>;
  diagnostics: Diagnostic[];
}

/** Apply a plan to a fresh in-memory workspace; returns the workspace and report (nothing written). */
export async function simulate(cfg: HuskConfig, plan: Plan) {
  const ws = new Workspace({ root: cfg.root, tsconfig: cfg.tsconfig, sources: await scanSources(cfg) });
  const report = applyPlan(ws, plan, cfg.evalOrder);
  return { ws, report };
}

export function workspaceDiff(ws: Workspace): string {
  let out = "";
  for (const { from, to } of ws.renames) out += `rename ${from} → ${to}\n`;
  const renamedTo = new Set(ws.renames.map((r) => r.to));
  for (const [path, now] of ws.changes()) {
    const before = ws.original(path) ?? null;
    if (now === null && renamedTo.size > 0 && ws.renames.some((r) => r.from === path)) continue; // shown as a rename
    const fromPath = ws.renames.find((r) => r.to === path)?.from;
    const original = fromPath && before === null ? (ws.original(fromPath) ?? null) : before;
    out += unifiedDiff(path, original, now);
  }
  return out;
}

export async function runApply(cfg: HuskConfig, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const { plan } = await runPlan(cfg);
  const result: ApplyResult = { exitCode: EXIT.ok, plan, applied: [], diff: "", written: [], renamed: [], diagnostics: [...plan.diagnostics] };
  if (hasErrors(plan)) {
    result.exitCode = EXIT.planErrors;
    return result;
  }
  if (plan.ops.length === 0) return result;

  const { ws, report } = await simulate(cfg, plan);
  result.applied = report.applied;
  result.diagnostics.push(...report.diagnostics);
  if (hasErrors(report)) {
    result.exitCode = EXIT.planErrors;
    return result;
  }
  const files = [...ws.changes().keys()].map((path) => ({ path, original: ws.original(path) ?? null }));
  const unsafe = checkChanges(cfg, files);
  const boundary = [
    ...unsafe,
    ...(unsafe.length === 0 ? guardIndex(cfg.root, files.filter((f) => f.original === null).map((f) => f.path)) : []),
    // apply regenerates the outlines afterwards: find out now whether it can.
    ...checkOutlineFiles(cfg, (await readOutlines(cfg)).keys()),
  ];
  if (boundary.length > 0) {
    result.diagnostics.push(...boundary);
    result.exitCode = EXIT.planErrors;
    return result;
  }
  result.diff = workspaceDiff(ws);
  result.diagnostics.push(...residualReferences(ws, plan, cfg));
  if (opts.verify || report.structuralRenames) {
    const v = verifyTypes(ws, { tsconfig: cfg.tsconfig, sources: await scanSources(cfg), mode: opts.verify ?? "affected" });
    if (v.length > 0) {
      if (!opts.verify && report.structuralRenames) {
        // Explain why husk checked although --verify wasn't asked for.
        v[0]!.message = `renaming ${report.structuralRenames.join(", ")} did not reach every object literal of that shape (TypeScript cannot follow all structural uses, e.g. through generics or Promises), so ${v[0]!.message.replace(/^the refactor would /, "it would ")}`;
        v[0]!.fix = "keep the member's name, or rename it by hand: the object literals listed above need the new name as well";
      }
      result.diagnostics.push(...v);
      result.exitCode = EXIT.verifyFailed;
      return result;
    }
  }
  if (opts.dryRun) return result;

  const risks = result.diagnostics.filter((d) => d.severity === "warning" && RISK_CODES.has(d.code));
  if (risks.length > 0 && cfg.strict && !opts.acceptRisk) {
    result.diagnostics.push({
      severity: "error",
      code: "risk-not-accepted",
      message: `${risks.length} evaluation-order risk(s) above could change how the code behaves; nothing was written`,
      fix: "review them (`husk apply --dry-run` shows the changes), then rerun with `--accept-risk`, or adjust the outline",
    });
    result.exitCode = EXIT.planErrors;
    return result;
  }

  if (!opts.force) {
    const paths = [...ws.changes().keys(), ...ws.renames.map((r) => r.from)];
    const dirty = guardDirty(cfg.root, [...new Set(paths)]);
    if (dirty.length > 0) {
      result.diagnostics.push(...dirty);
      result.exitCode = EXIT.planErrors;
      return result;
    }
  }

  try {
    const w = writeChanges(ws);
    result.written = w.written;
    result.renamed = w.renamed;
  } catch (e) {
    if (!(e instanceof WriteFailedError)) throw e;
    result.diagnostics.push({ severity: "error", code: "write-failed", message: e.message });
    result.exitCode = EXIT.planErrors;
    return result;
  }
  // The outlines now describe the new code: regenerate them (all edits are applied).
  try {
    const o = await runOutline(cfg, { force: true });
    result.diagnostics.push(...o.diagnostics);
  } catch (e) {
    result.diagnostics.push({
      severity: "error",
      code: "outline-write-failed",
      message: `the code was changed, but the outlines could not be regenerated: ${(e as Error).message}`,
      fix: "the edits are applied: fix the cause, then run `husk reset`",
    });
    result.exitCode = EXIT.planErrors;
  }
  result.diagnostics.push(...runHooks(cfg, "postApply", [...new Set([...result.written, ...result.renamed.map((r) => r.to)])].sort()));
  return result;
}
