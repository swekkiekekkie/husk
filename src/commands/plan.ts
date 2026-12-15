/**
 * `husk plan`: diff the outlines on disk against the current sources (design §5).
 * Parse-only: no TypeScript program is built, so this is fast enough for hooks and editors.
 */
import type { Diagnostic, Section } from "../model.ts";
import { diff } from "../diff/diff.ts";
import { parseOutline } from "../outline/parse.ts";
import { hasErrors, type Plan } from "../plan/plan.ts";
import { buildBase } from "../project/base.ts";
import type { HuskConfig } from "../project/config.ts";
import { scanSources } from "../project/scan.ts";
import { EXIT, readOutlines } from "./outline.ts";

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
  return { exitCode: hasErrors(plan) ? EXIT.planErrors : EXIT.ok, plan };
}
