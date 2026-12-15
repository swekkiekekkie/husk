import { glob } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { toPosix } from "../util/text.ts";
import type { HuskConfig } from "./config.ts";

/** Source files of the project, repo-relative POSIX paths, sorted. */
export async function scanSources(cfg: HuskConfig): Promise<string[]> {
  const excluded = (p: string) => cfg.exclude.some((g) => matchesGlob(p, g));
  const found = new Set<string>();
  for (const pattern of cfg.include) {
    for await (const f of glob(pattern, { cwd: cfg.root, exclude: (p: string) => excluded(toPosix(p)) })) {
      const rel = toPosix(f);
      if (!excluded(rel)) found.add(rel);
    }
  }
  return [...found].sort();
}

/** Existing outline files, relative to the outline dir, sorted. */
export async function scanOutlines(cfg: HuskConfig): Promise<string[]> {
  const out: string[] = [];
  for await (const f of glob("**/*.husk", { cwd: `${cfg.root}/${cfg.outlineDir}` })) out.push(toPosix(f));
  return out.sort();
}
