/**
 * Writing an applied workspace to disk (design §7.4): dirty-tree guard, atomic write, git mv.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Diagnostic } from "../model.ts";
import type { Workspace } from "../engine/workspace.ts";

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]).ok;
}

/** Files among `paths` with uncommitted changes (git only; [] outside a repo). */
export function dirtyFiles(root: string, paths: string[]): string[] {
  if (paths.length === 0 || !isGitRepo(root)) return [];
  const r = git(root, ["status", "--porcelain", "--", ...paths]);
  return r.out
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^.* -> /, ""));
}

export function guardDirty(root: string, paths: string[]): Diagnostic[] {
  const dirty = dirtyFiles(root, paths);
  if (dirty.length === 0) return [];
  return [
    {
      severity: "error",
      code: "dirty-tree",
      message: `${dirty.length} file(s) husk would change have uncommitted changes: ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? ", …" : ""}`,
      fix: "commit or stash them first (so the refactor is easy to review and undo), or pass --force",
    },
  ];
}

/** For tests: fail after this many temp files have been written (env HUSK_FAULT_AFTER_WRITES). */
function faultAfter(): number {
  const v = process.env.HUSK_FAULT_AFTER_WRITES;
  return v === undefined ? Infinity : Number(v);
}

/**
 * Write all changes. Phase 1 writes every new content to a temp file next to its target;
 * if anything fails there, all temps are removed and nothing on disk has changed.
 * Phase 2 performs file renames (git mv when tracked) and moves the temps into place.
 */
export function writeChanges(ws: Workspace): { written: string[]; renamed: Array<{ from: string; to: string }> } {
  const root = ws.root;
  const changes = ws.changes();
  const temps: Array<{ tmp: string; target: string }> = [];
  const limit = faultAfter();
  try {
    for (const [rel, text] of changes) {
      if (text === null) continue;
      if (temps.length >= limit) throw new Error("injected write failure (HUSK_FAULT_AFTER_WRITES)");
      const target = join(root, rel);
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.husk-tmp-${process.pid}`;
      writeFileSync(tmp, text);
      temps.push({ tmp, target });
    }
  } catch (e) {
    for (const t of temps) rmSync(t.tmp, { force: true });
    throw e;
  }

  const useGit = isGitRepo(root);
  for (const { from, to } of ws.renames) {
    const src = join(root, from);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(join(root, to)), { recursive: true });
    const tracked = useGit && git(root, ["ls-files", "--error-unmatch", from]).ok;
    if (!(tracked && git(root, ["mv", from, to]).ok)) renameSync(src, join(root, to));
  }
  for (const t of temps) renameSync(t.tmp, t.target);
  return { written: [...changes.entries()].filter(([, t]) => t !== null).map(([p]) => p), renamed: [...ws.renames] };
}
