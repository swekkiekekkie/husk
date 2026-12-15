/**
 * `husk outline [--check] [--force]` (design §4, §8).
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Diagnostic, Section } from "../model.ts";
import { sectionsEquivalent } from "../model-compare.ts";
import { parseOutline } from "../outline/parse.ts";
import { layoutSections, printOutlineFile } from "../outline/print.ts";
import { buildBase, type BaseSection } from "../project/base.ts";
import type { HuskConfig } from "../project/config.ts";
import { scanOutlines, scanSources } from "../project/scan.ts";

export const EXIT = { ok: 0, planErrors: 1, stale: 2, verifyFailed: 3, usage: 4 } as const;

export interface OutlineOptions {
  check?: boolean;
  force?: boolean;
}

export interface OutlineResult {
  exitCode: number;
  written: string[];
  removed: string[];
  unchanged: string[];
  /** For --check: outline files that are out of date, missing or superfluous. */
  stale: string[];
  /** Sections with unapplied edits that blocked regeneration. */
  pending: string[];
  diagnostics: Diagnostic[];
}

/** Desired outline files (relative to the outline dir) → content, for the current sources. */
export function desiredOutlines(cfg: HuskConfig, base: BaseSection[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const [file, sections] of layoutSections(base, cfg.layout)) files.set(file, printOutlineFile(sections));
  return files;
}

export async function readOutlines(cfg: HuskConfig): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of await scanOutlines(cfg)) out.set(f, await readFile(join(cfg.root, cfg.outlineDir, f), "utf8"));
  return out;
}

/** Sections in the existing outlines that differ from what the current sources would produce. */
export function findPendingEdits(cfg: HuskConfig, existing: Map<string, string>, base: BaseSection[]): { pending: string[]; diagnostics: Diagnostic[] } {
  const byPath = new Map(base.map((s) => [s.path, s]));
  const pending = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const [file, text] of existing) {
    const outlineFile = `${cfg.outlineDir}/${file}`;
    const parsed = parseOutline(outlineFile, text);
    if (parsed.diagnostics.some((d) => d.severity === "error")) {
      // husk never writes unparseable outlines, so this file was edited.
      pending.add(outlineFile);
      continue;
    }
    for (const s of parsed.sections) {
      const b = byPath.get(s.path);
      if (isPending(s, b)) pending.add(`${outlineFile}: ${s.path}`);
    }
  }
  return { pending: [...pending].sort(), diagnostics };
}

function isPending(s: Section, b: BaseSection | undefined): boolean {
  if (s.hash === null || s.wasPath) return true; // new file / file rename
  if (!b) return false; // source deleted since outlining: nothing to keep
  if (s.hash !== b.hash) return false; // stale: the source changed; edits here could not be applied anyway
  return !sectionsEquivalent(s, b);
}

export async function runOutline(cfg: HuskConfig, opts: OutlineOptions = {}): Promise<OutlineResult> {
  const result: OutlineResult = { exitCode: EXIT.ok, written: [], removed: [], unchanged: [], stale: [], pending: [], diagnostics: [] };
  const files = await scanSources(cfg);
  const base = await buildBase(cfg.root, files, cfg);
  result.diagnostics.push(...base.diagnostics);
  if (base.diagnostics.some((d) => d.severity === "error")) {
    result.exitCode = EXIT.planErrors;
    return result;
  }

  const desired = desiredOutlines(cfg, base.sections);
  const existing = await readOutlines(cfg);

  if (opts.check) {
    for (const [f, content] of desired) if (existing.get(f) !== content) result.stale.push(f);
    for (const f of existing.keys()) if (!desired.has(f)) result.stale.push(f);
    result.stale.sort();
    if (result.stale.length > 0) result.exitCode = EXIT.stale;
    return result;
  }

  if (!opts.force) {
    const { pending } = findPendingEdits(cfg, existing, base.sections);
    if (pending.length > 0) {
      result.pending = pending;
      result.diagnostics.push({
        severity: "error",
        code: "pending-edits",
        message: `${pending.length} outline section(s) have edits that were not applied yet; regenerating would discard them`,
        fix: "run `husk apply` first, `husk reset` to discard them, or `husk outline --force` to overwrite",
      });
      result.exitCode = EXIT.planErrors;
      return result;
    }
  }

  const outRoot = join(cfg.root, cfg.outlineDir);
  for (const [f, content] of desired) {
    if (existing.get(f) === content) {
      result.unchanged.push(f);
      continue;
    }
    const abs = join(outRoot, f);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
    result.written.push(f);
  }
  for (const f of existing.keys()) {
    if (!desired.has(f)) {
      await rm(join(outRoot, f));
      result.removed.push(f);
    }
  }
  return result;
}
