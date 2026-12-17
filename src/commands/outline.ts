/**
 * `husk outline [--check] [--force]` and `husk reset` (design §4, §8).
 *
 * Without --force, sections with unapplied edits are kept verbatim and everything else is
 * refreshed. That is what makes "stale section → run `husk outline` → redo the edit there"
 * workable while other sections hold pending edits.
 */
import "../backends/index.ts";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Diagnostic, Section } from "../backend-api/model.ts";
import { diff } from "../core/diff/diff.ts";
import { parseOutline } from "../core/outline/parse.ts";
import { bodyHash, joinOutlineFile, layoutSections, type LayoutEntry } from "../core/outline/print.ts";
import { checkOutlineFiles, present } from "../core/write/boundary.ts";
import { buildBase, type BaseSection } from "../core/project/base.ts";
import type { HuskConfig } from "../core/project/config.ts";
import { runHooks } from "../core/project/hooks.ts";
import { scanOutlines, scanSources } from "../core/project/scan.ts";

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

export class OutlineEncodingError extends Error {}

/**
 * All outline files. `lossy` is only for callers that are about to discard them: decoding bad
 * bytes anywhere else would carry the damage into the code or into a kept section.
 */
export async function readOutlines(cfg: HuskConfig, opts: { lossy?: boolean } = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of await scanOutlines(cfg)) {
    const bytes = await readFile(join(cfg.root, cfg.outlineDir, f));
    if (!opts.lossy && !isUtf8(bytes)) {
      throw new OutlineEncodingError(`${cfg.outlineDir}/${f} is not valid UTF-8; save it as UTF-8, or run \`husk reset\` to discard all outline edits`);
    }
    out.set(f, bytes.toString("utf8"));
  }
  return out;
}

interface PendingSection {
  outlineFile: string;
  section: Section;
  raw: string;
  /** Why these edits can't be applied as they are, if they can't. */
  conflict?: string;
}

/** Sections in the existing outlines that differ from what the current sources would produce. */
export function findPendingEdits(
  cfg: HuskConfig,
  existing: Map<string, string>,
  base: BaseSection[],
): { pending: PendingSection[]; sections: Section[]; broken: string[]; diagnostics: Diagnostic[] } {
  const byPath = new Map(base.map((s) => [s.path, s]));
  const pending: PendingSection[] = [];
  const sections: Section[] = [];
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
    sections.push(...parsed.sections);
    parsed.sections.forEach((s, i) => {
      const raw = parsed.raw[i]!;
      const state = sectionState(s, raw, byPath.get(s.wasPath ?? s.path));
      if (state !== "untouched") pending.push({ outlineFile, section: s, raw, ...(state === "pending" ? {} : state) });
    });
  }
  return { pending, sections, broken, diagnostics };
}

/**
 * The refresh table (design 06 §6.2). "untouched" is the only state that gets regenerated.
 *
 *                              body untouched    body edited
 *   source unchanged           regenerate        keep
 *   source or options changed  regenerate        keep, conflict
 *   source gone                remove            keep, conflict
 */
function sectionState(s: Section, raw: string, b: BaseSection | undefined): "untouched" | "pending" | { conflict: string } {
  if (s.hash === null) return b ? { conflict: "has edits for a new file, and that file exists by now" } : "pending";
  // Edited means the body hash doesn't match (06 §6.1): as husk printed it, or already exactly
  // what it would print now. v1 sections have no body hash, so only the latter.
  const now = bodyHash(raw);
  if (!s.wasPath && (s.bodyHash === now || (b !== undefined && bodyHash(b.printed) === now))) return "untouched";
  if (b && s.hash === b.hash) return "pending";
  const cause = b ? "its source or the outline options changed" : "its source file is gone or no longer included";
  if (!s.bodyHash && !s.wasPath) return { conflict: `was written by husk 0.1.0, so husk cannot tell whether it has edits, and ${cause}` };
  return { conflict: `has edits, and ${cause}` };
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
  const existing = await readOutlines(cfg, { lossy: !!opts.force });

  if (opts.check) {
    const desired = outlineFiles(cfg, base.sections.map((s) => ({ path: s.path, text: s.printed })));
    for (const [f, content] of desired) if (existing.get(f) !== content) result.stale.push(f);
    for (const f of existing.keys()) if (!desired.has(f)) result.stale.push(f);
    result.stale.sort();
    if (result.stale.length > 0) result.exitCode = EXIT.stale;
    return result;
  }

  let pending: PendingSection[] = [];
  /** Sections left out of the outlines that a pending move takes a declaration from (F14). */
  const withheld = new Set<string>();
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
    // Adding such a section back would show the moved declaration in two places.
    if (pending.length > 0) {
      const shown = new Set(found.sections.flatMap((s) => [s.path, s.wasPath ?? s.path]));
      for (const op of diff(base.sections, found.sections).ops) if (op.op === "move" && !shown.has(op.file)) withheld.add(op.file);
    }
  }

  // Pending sections stand in for the base sections they edit.
  // A renamed section stands in for both paths: the new one may exist already (renamed by hand).
  const replaced = new Set(pending.flatMap((p) => [p.section.wasPath ?? p.section.path, p.section.path]));
  const placed = new Set<string>();
  for (const { section, outlineFile } of pending) {
    if (placed.has(section.path)) {
      // Laid out, they would share a file, and the next refresh could read neither.
      result.diagnostics.push({
        severity: "error",
        code: "duplicate-section",
        message: `more than one edited outline section for ${section.path}; nothing was written`,
        file: outlineFile,
        fix: `merge them into one \`// @file ${section.path}\` section`,
      });
      result.exitCode = EXIT.planErrors;
      return result;
    }
    placed.add(section.path);
  }
  const entries: LayoutEntry[] = [
    ...base.sections.filter((s) => !replaced.has(s.path) && !withheld.has(s.path)).map((s) => ({ path: s.path, text: s.printed })),
    ...pending.map((p) => ({ path: p.section.path, text: p.raw })),
  ];
  const desired = outlineFiles(cfg, entries);
  const unsafe = checkOutlineFiles(cfg, new Set([...desired.keys(), ...existing.keys()]));
  if (unsafe.length > 0) {
    result.diagnostics.push(...unsafe);
    result.exitCode = EXIT.planErrors;
    return result;
  }
  result.kept = pending.map((p) => `${p.outlineFile}: ${p.section.path}`);
  for (const { outlineFile, section, conflict } of pending) {
    if (conflict === undefined) continue;
    result.diagnostics.push({
      severity: "warning",
      code: "section-conflict",
      message: `the outline section of ${section.path} ${conflict}; it was kept as it is, and cannot be applied`,
      file: outlineFile,
      fix: "note the edits, delete that section from the outline, run `husk outline`, then redo them in the fresh section. With no edits worth keeping anywhere, `husk reset` regenerates every section at once",
    });
  }

  const changed = new Map<string, string>();
  for (const [f, content] of desired) {
    if (existing.get(f) === content) result.unchanged.push(f);
    else changed.set(f, content);
  }
  await replaceOutlineFiles(cfg, changed);
  result.written.push(...changed.keys());

  const outRoot = join(cfg.root, cfg.outlineDir);
  const fileId = async (f: string) => {
    const st = await lstat(join(outRoot, f));
    return `${st.dev}:${st.ino}`;
  };
  const kept = new Set(await Promise.all([...desired.keys()].map(fileId)));
  for (const f of existing.keys()) {
    if (desired.has(f)) continue;
    // On a case-insensitive file system this can be a file that was just written.
    if (kept.has(await fileId(f))) continue;
    await rm(join(outRoot, f));
    result.removed.push(f);
  }
  if (opts.hooks !== false && (result.written.length > 0 || result.removed.length > 0)) {
    result.diagnostics.push(...runHooks(cfg, "postOutline", result.written.map((f) => `${cfg.outlineDir}/${f}`)));
  }
  return result;
}

/**
 * Write outline files whole, all of them or none: refresh can carry a pending section from one
 * file into another, and that text exists nowhere else.
 */
export async function replaceOutlineFiles(cfg: HuskConfig, files: Map<string, string>): Promise<void> {
  const writes: Array<{ tmp: string; target: string; backup?: string; installed?: boolean }> = [];
  try {
    let n = 0;
    for (const [f, content] of files) {
      const target = join(cfg.root, cfg.outlineDir, f);
      await mkdir(dirname(target), { recursive: true });
      // Short names: the target's own may be as long as the file system allows.
      const scratch = join(dirname(target), `.husk-${process.pid}-${n++}`);
      const w: (typeof writes)[number] = { tmp: `${scratch}.tmp`, target };
      writes.push(w);
      await writeFile(w.tmp, content, { flag: "wx" });
      if (present(target)) {
        await chmod(w.tmp, (await stat(target)).mode);
        await copyFile(target, `${scratch}.bak`, constants.COPYFILE_EXCL);
        w.backup = `${scratch}.bak`;
      }
    }
    for (const w of writes) {
      await rename(w.tmp, w.target);
      w.installed = true;
    }
  } catch (e) {
    let restored = true;
    for (const w of writes.filter((x) => x.installed).reverse()) {
      try {
        if (w.backup) await rename(w.backup, w.target);
        else await rm(w.target);
      } catch {
        restored = false;
      }
    }
    if (!restored) throw new Error(`${(e as Error).message}; the previous outline files were kept as .husk-${process.pid}-*.bak`);
    await Promise.allSettled(writes.flatMap((w) => [rm(w.tmp, { force: true }), ...(w.backup ? [rm(w.backup, { force: true })] : [])]));
    throw e;
  }
  await Promise.allSettled(writes.flatMap((w) => (w.backup ? [rm(w.backup, { force: true })] : [])));
}
