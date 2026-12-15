/**
 * `husk outline [--check] [--force]` and `husk reset` (design §4, §8).
 *
 * Without --force, sections with unapplied edits are kept verbatim and everything else is
 * refreshed. That is what makes "stale section → run `husk outline` → redo the edit there"
 * workable while other sections hold pending edits.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Diagnostic, Section } from "../model.ts";
import { sectionsEquivalent } from "../model-compare.ts";
import { parseOutline } from "../outline/parse.ts";
import { joinOutlineFile, layoutSections, type LayoutEntry } from "../outline/print.ts";
import { buildBase, type BaseSection } from "../project/base.ts";
import type { HuskConfig } from "../project/config.ts";
import { runHooks } from "../project/hooks.ts";
import { scanOutlines, scanSources } from "../project/scan.ts";

export const EXIT = { ok: 0, planErrors: 1, stale: 2, verifyFailed: 3, usage: 4 } as const;

export interface OutlineOptions {
  check?: boolean;
  force?: boolean;
  /** Run the postOutline hook when outline files changed (default true). */
  hooks?: boolean;
}

export interface OutlineResult {
  exitCode: number;
  written: string[];
  removed: string[];
  unchanged: string[];
  /** For --check: outline files that are out of date, missing or superfluous. */
  stale: string[];
  /** Sections with unapplied edits that were kept as they are ("<outline file>: <source path>"). */
  kept: string[];
  diagnostics: Diagnostic[];
}

/** Lay out entries into outline files (relative to the outline dir) → file content. */
export function outlineFiles(cfg: HuskConfig, entries: LayoutEntry[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const [file, sections] of layoutSections(entries, cfg.layout)) files.set(file, joinOutlineFile(sections.map((s) => s.text)));
  return files;
}

export async function readOutlines(cfg: HuskConfig): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of await scanOutlines(cfg)) out.set(f, await readFile(join(cfg.root, cfg.outlineDir, f), "utf8"));
  return out;
}

interface PendingSection {
  outlineFile: string;
  section: Section;
  raw: string;
}

/** Sections in the existing outlines that differ from what the current sources would produce. */
export function findPendingEdits(
  cfg: HuskConfig,
  existing: Map<string, string>,
  base: BaseSection[],
): { pending: PendingSection[]; broken: string[]; diagnostics: Diagnostic[] } {
  const byPath = new Map(base.map((s) => [s.path, s]));
  const pending: PendingSection[] = [];
  const broken: string[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [file, text] of existing) {
    const outlineFile = `${cfg.outlineDir}/${file}`;
    const parsed = parseOutline(outlineFile, text);
    const errors = parsed.diagnostics.filter((d) => d.severity === "error");
    if (errors.length > 0) {
      broken.push(outlineFile);
      diagnostics.push(...errors);
      continue;
    }
    parsed.sections.forEach((s, i) => {
      if (isPending(s, byPath.get(s.wasPath ?? s.path))) pending.push({ outlineFile, section: s, raw: parsed.raw[i]! });
    });
  }
  return { pending, broken, diagnostics };
}

function isPending(s: Section, b: BaseSection | undefined): boolean {
  if (s.hash === null || s.wasPath) return true; // new file / file rename
  if (!b) return false; // source deleted since outlining: nothing to keep
  if (s.hash !== b.hash) return false; // stale: the source changed; edits here could not be applied anyway
  return !sectionsEquivalent(s, b);
}

export async function runOutline(cfg: HuskConfig, opts: OutlineOptions = {}): Promise<OutlineResult> {
  const result: OutlineResult = { exitCode: EXIT.ok, written: [], removed: [], unchanged: [], stale: [], kept: [], diagnostics: [] };
  const files = await scanSources(cfg);
  const base = await buildBase(cfg.root, files, cfg);
  result.diagnostics.push(...base.diagnostics);
  if (base.diagnostics.some((d) => d.severity === "error")) {
    result.exitCode = EXIT.planErrors;
    return result;
  }
  const existing = await readOutlines(cfg);

  if (opts.check) {
    const desired = outlineFiles(cfg, base.sections.map((s) => ({ path: s.path, text: s.printed })));
    for (const [f, content] of desired) if (existing.get(f) !== content) result.stale.push(f);
    for (const f of existing.keys()) if (!desired.has(f)) result.stale.push(f);
    result.stale.sort();
    if (result.stale.length > 0) result.exitCode = EXIT.stale;
    return result;
  }

  let pending: PendingSection[] = [];
  if (!opts.force) {
    const found = findPendingEdits(cfg, existing, base.sections);
    if (found.broken.length > 0) {
      result.diagnostics.push(...found.diagnostics, {
        severity: "error",
        code: "outline-unreadable",
        message: `${found.broken.join(", ")} cannot be read, so husk cannot tell which edits to keep`,
        fix: "fix the errors above (`husk plan` lists them too), or run `husk outline --force` to discard all outline edits",
      });
      result.exitCode = EXIT.planErrors;
      return result;
    }
    pending = found.pending;
  }

  // Pending sections stand in for the base sections they edit.
  const replaced = new Set(pending.map((p) => p.section.wasPath ?? p.section.path));
  const entries: LayoutEntry[] = [
    ...base.sections.filter((s) => !replaced.has(s.path)).map((s) => ({ path: s.path, text: s.printed })),
    ...pending.map((p) => ({ path: p.section.path, text: p.raw })),
  ];
  result.kept = pending.map((p) => `${p.outlineFile}: ${p.section.path}`);
  const desired = outlineFiles(cfg, entries);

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
  if (opts.hooks !== false && (result.written.length > 0 || result.removed.length > 0)) {
    result.diagnostics.push(...runHooks(cfg, "postOutline", result.written.map((f) => `${cfg.outlineDir}/${f}`)));
  }
  return result;
}
