import { glob, readdir } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { toPosix } from "../util/text.ts";
import type { HuskConfig } from "./config.ts";
import { backendFor } from "./registry.ts";

/**
 * Whether `scanSources` could find a file at this path, which need not exist yet. Deliberately only
 * what that scan always requires: how glob prunes directories differs between Node versions, and a
 * path the scan does find must never be refused.
 */
export function isSourcePath(cfg: HuskConfig, path: string): boolean {
  if (!cfg.include.some((g) => matchesGlob(path, g.replace(/^(\.\/)+/, "")))) return false;
  if (!enabled(cfg, path)) return false;
  const parts = path.split("/"); // an excluded directory excludes what is in it
  return !parts.some((part, i) =>
    // Directories are pruned by bare name too (`exclude: ["generated"]`); files are not reliably.
    cfg.exclude.some((g) => matchesGlob(parts.slice(0, i + 1).join("/"), g) || (i < parts.length - 1 && matchesGlob(part, g))),
  );
}

/** Whether a backend that the config enables owns this file (06 §11: each file has one owner). */
function enabled(cfg: HuskConfig, path: string): boolean {
  const b = backendFor(path);
  return b !== undefined && cfg.languages.includes(b.id);
}

/** Source files of the project, repo-relative POSIX paths, sorted. */
export async function scanSources(cfg: HuskConfig): Promise<string[]> {
  const excluded = (p: string) => cfg.exclude.some((g) => matchesGlob(p, g));
  const found = new Set<string>();
  for (const pattern of cfg.include) {
    for await (const f of glob(pattern, { cwd: cfg.root, exclude: (p: string) => excluded(toPosix(p)) })) {
      const rel = toPosix(f);
      if (!excluded(rel) && enabled(cfg, rel)) found.add(rel);
    }
  }
  return [...found].sort();
}

/**
 * Existing outline files, relative to the outline dir, sorted. Not a glob: `**` skips dot names,
 * and an outline that is written but never read loses its edits (`.storybook.dir.husk`).
 */
export async function scanOutlines(cfg: HuskConfig): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await readdir(`${cfg.root}/${cfg.outlineDir}/${dir}`, { withFileTypes: true });
    } catch (e) {
      if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return;
      throw e;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name.toLowerCase() !== ".git") await walk(`${dir}${e.name}/`);
      }
      else if (e.name.endsWith(".husk")) out.push(`${dir}${e.name}`);
    }
  };
  await walk("");
  return out.sort();
}
