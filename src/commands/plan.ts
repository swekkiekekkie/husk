/**
 * `husk plan`: diff the outlines on disk against the current sources (design §5).
 * Parse-only: no TypeScript program is built, so this is fast enough for hooks and editors.
 */
import { matchesGlob } from "node:path";
import type { Diagnostic, Section } from "../model.ts";
import { diff } from "../diff/diff.ts";
import { parseOutline } from "../outline/parse.ts";
import { hasErrors, type Plan } from "../plan/plan.ts";
import { buildBase } from "../project/base.ts";
import type { HuskConfig } from "../project/config.ts";
import { scanSources } from "../project/scan.ts";
import { EXIT, readOutlines } from "./outline.ts";

/** `pinnedFiles` (design §7.3): paths that carry meaning, e.g. framework route files. */
function checkPinned(cfg: HuskConfig, plan: Plan, base: Section[]): Diagnostic[] {
  if (cfg.pinnedFiles.length === 0) return [];
  const pinned = (p: string) => cfg.pinnedFiles.some((g) => matchesGlob(p, g));
  const out: Diagnostic[] = [];
  for (const op of plan.ops) {
    if (op.op === "renameFile" && pinned(op.from)) {
      out.push({ severity: "error", code: "pinned-file", message: `${op.from} is pinned (pinnedFiles), so it cannot be renamed or moved`, file: op.from, fix: "keep its `// @file` header as it is" });
    }
    if (op.op === "move" && pinned(op.file)) {
      const item = base.find((s) => s.path === op.file)?.items.find((i) => i.names[0] === op.name);
      if (item?.exported === "default") {
        out.push({ severity: "error", code: "pinned-file", message: `${op.name} is the default export of ${op.file}, which is pinned (pinnedFiles); it cannot move out`, file: op.file, fix: "keep it in its file" });
      }
    }
    if (op.op === "rename" && pinned(op.file)) {
      const item = base.find((s) => s.path === op.file)?.items.find((i) => i.names[0] === op.name);
      if (item?.exported === "default") {
        out.push({ severity: "warning", code: "pinned-file", message: `${op.file} is pinned; renaming its default export ${op.name} may matter to the framework (e.g. display names)`, file: op.file });
      }
    }
  }
  return out;
}

export interface PlanResult {
  exitCode: number;
  plan: Plan;
}

export async function runPlan(cfg: HuskConfig): Promise<PlanResult> {
  const files = await scanSources(cfg);
  const base = await buildBase(cfg.root, files, cfg);
  const diagnostics: Diagnostic[] = [...base.diagnostics];
  const existing = await readOutlines(cfg);
  if (existing.size === 0) {
    diagnostics.push({
      severity: "error",
      code: "no-outlines",
      message: `no outlines found in ${cfg.outlineDir}/`,
      fix: "run `husk outline` first, then edit the outlines",
    });
  }
  const edited: Section[] = [];
  for (const [f, text] of existing) {
    const parsed = parseOutline(`${cfg.outlineDir}/${f}`, text);
    edited.push(...parsed.sections);
    diagnostics.push(...parsed.diagnostics);
  }
  // Only diff when the outlines could be read; otherwise the diff errors are noise.
  const plan: Plan = hasErrors({ diagnostics }) ? { ops: [], diagnostics } : diff(base.sections, edited);
  if (plan.diagnostics !== diagnostics) plan.diagnostics = [...diagnostics, ...plan.diagnostics];
  plan.diagnostics.push(...checkPinned(cfg, plan, base.sections));
  return { exitCode: hasErrors(plan) ? EXIT.planErrors : EXIT.ok, plan };
}
