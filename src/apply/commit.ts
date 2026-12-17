/**
 * Writing an applied workspace to disk (design §7.4): dirty-tree guard, atomic write, git mv.
 */
import { spawnSync } from "node:child_process";
import { closeSync, constants, copyFileSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Diagnostic } from "../backend-api/model.ts";
import type { Workspace } from "../engine/workspace.ts";
import { present, unsafePath } from "../core/write/boundary.ts";
import { toPosix } from "../core/util/text.ts";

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

/**
 * Paths husk would create that git still has in its index (deleted in the working tree only).
 * Renaming onto one, or undoing that, would drop what is staged there; so --force doesn't waive it.
 */
export function guardIndex(root: string, created: string[]): Diagnostic[] {
  if (created.length === 0 || !isGitRepo(root)) return [];
  return git(root, ["--literal-pathspecs", "ls-files", "-z", "--", ...created])
    .out.split("\0")
    .filter(Boolean)
    .filter((path, i, all) => all.indexOf(path) === i)
    .map((path) => unsafePath(path, "is still in git's index", "commit or restore that path first, or choose another"));
}

/** For tests: fail after this many temp files have been written (env HUSK_FAULT_AFTER_WRITES). */
function faultAfter(): number {
  const v = process.env.HUSK_FAULT_AFTER_WRITES;
  return v === undefined ? Infinity : Number(v);
}

/**
 * The form of each file as it was (06 §10): line endings and a byte order mark. Text that husk
 * wrote uses `\n` and doesn't know about the BOM, so it is brought in line before anything is
 * shown or written.
 */
export function keepForm(ws: Workspace): void {
  const renamedFrom = new Map(ws.renames.map((r) => [r.to, r.from]));
  for (const [path, now] of ws.changes()) {
    if (now === null) continue;
    const original = ws.original(renamedFrom.get(path) ?? path) ?? null;
    if (original === null) continue;
    let text = now;
    const crlf = (original.match(/\r\n/g) ?? []).length;
    const lf = (original.match(/\n/g) ?? []).length - crlf;
    if (crlf > lf) text = text.replace(/\r?\n/g, "\r\n");
    if (original.startsWith("\uFEFF") && !text.startsWith("\uFEFF")) text = `\uFEFF${text.replace("\uFEFF", "")}`;
    if (text !== now) ws.write(path, text);
  }
}

/** A file changed on disk while husk was applying: its snapshot is out of date. */
export class ChangedOnDiskError extends Error {}

/**
 * Write all changes, or none (design 06 §10).
 *
 * Prepare: every new content goes to a temp file next to its target, and every original that will
 * be replaced is copied next to it. Nothing existing has changed at this point.
 * Swap: file renames (git mv when tracked), then the temps are moved into place. A failure here is
 * undone from the copies, newest change first.
 *
 * This covers writes that fail, not a process that is killed during the swap.
 */
export function writeChanges(ws: Workspace): { written: string[]; renamed: Array<{ from: string; to: string }> } {
  const root = ws.root;
  const changes = ws.changes();
  const renamedFrom = new Map(ws.renames.map((r) => [r.to, r.from]));
  const useGit = isGitRepo(root);
  const limit = faultAfter();
  const temps: Array<{ rel: string; tmp: string }> = [];
  const backups = new Map<string, string>();
  const createdDirs: Array<{ first: string; last: string }> = [];
  const renamed: Array<{ from: string; to: string; git: boolean }> = [];
  const installed: string[] = [];

  const makeParent = (rel: string) => {
    const last = dirname(join(root, rel));
    const first = mkdirSync(last, { recursive: true });
    if (first !== undefined) createdDirs.push({ first, last });
  };

  // The snapshot husk applied against must still be what is on disk.
  for (const [rel, text] of changes) {
    const original = ws.original(renamedFrom.get(rel) ?? rel) ?? null;
    if (text === null || original === null) continue;
    let now: string | null;
    try {
      now = readFileSync(join(root, renamedFrom.get(rel) ?? rel), "utf8");
    } catch {
      now = null;
    }
    if (now !== original) throw new ChangedOnDiskError(`${renamedFrom.get(rel) ?? rel} changed on disk while husk was applying the plan; nothing was written`);
  }

  try {
    for (const [rel, text] of changes) {
      if (text === null) continue;
      if (temps.length >= limit) throw new Error("injected write failure (HUSK_FAULT_AFTER_WRITES)");
      makeParent(rel);
      const tmp = `${join(root, rel)}.husk-tmp-${process.pid}`;
      // "wx": never through something that is already there, such as a planted link.
      const fd = openSync(tmp, "wx");
      temps.push({ rel, tmp });
      try {
        writeFileSync(fd, text);
        // Keep the mode of the file it replaces (an executable script stays executable).
        const was = renamedFrom.get(rel) ?? rel;
        if ((ws.original(was) ?? null) !== null) fchmodSync(fd, statSync(join(root, was)).mode & 0o7777);
      } finally {
        closeSync(fd);
      }
    }
    for (const { rel } of temps) {
      const original = renamedFrom.get(rel) ?? rel;
      if ((ws.original(original) ?? null) === null) continue; // a new file
      const abs = join(root, original);
      const backup = `${abs}.husk-bak-${process.pid}`;
      if (lstatSync(abs).isSymbolicLink()) symlinkSync(readlinkSync(abs), backup);
      else copyFileSync(abs, backup, constants.COPYFILE_EXCL);
      backups.set(original, backup);
    }

    for (const { from, to } of ws.renames) {
      makeParent(to);
      const tracked = useGit && git(root, ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", from]).ok;
      const byGit = tracked && git(root, ["mv", "--", from, to]).ok;
      // git can move the file and then fail on its index: look, don't assume.
      const moved = byGit || (!present(join(root, from)) && present(join(root, to)));
      if (!moved) renameSync(join(root, from), join(root, to));
      renamed.push({ from, to, git: byGit });
    }
    for (const { rel, tmp } of temps) {
      renameSync(tmp, join(root, rel));
      installed.push(rel);
    }
  } catch (e) {
    const unrestored = new Set<string>();
    const attempt = (rel: string, action: () => void) => {
      try {
        action();
      } catch {
        unrestored.add(rel);
      }
    };
    const restore = (original: string) =>
      attempt(original, () => {
        renameSync(backups.get(original)!, join(root, original));
        backups.delete(original);
      });

    for (const rel of [...installed].reverse()) {
      if (renamedFrom.has(rel)) continue; // restored once it has its old path again
      if (backups.has(rel)) restore(rel);
      else attempt(rel, () => rmSync(join(root, rel)));
    }
    for (const r of [...renamed].reverse()) {
      attempt(r.from, () => {
        if (r.git) {
          if (git(root, ["mv", "--", r.to, r.from]).ok) return;
          unrestored.add(`git's index (${r.from} → ${r.to} is still staged)`);
        }
        if (present(join(root, r.to))) renameSync(join(root, r.to), join(root, r.from));
      });
      if (installed.includes(r.to) && !unrestored.has(r.from)) restore(r.from);
    }

    discard(temps.map((t) => t.tmp));
    // While anything is unrestored, every remaining copy stays: it may be the only original.
    if (unrestored.size === 0) discard(backups.values());
    for (const { first, last } of [...createdDirs].reverse()) removeEmptyDirs(first, last);
    throw new WriteFailedError((e as Error).message, [...unrestored], [...backups.values()].map((b) => toPosix(relative(root, b))));
  }

  discard(backups.values());
  return { written: temps.map((t) => t.rel), renamed: [...ws.renames] };
}

export class WriteFailedError extends Error {
  constructor(reason: string, unrestored: string[], backups: string[]) {
    super(
      unrestored.length === 0
        ? `writing failed, nothing was changed: ${reason}`
        : `writing failed (${reason}), and undoing it failed for ${unrestored.join(", ")}: the project is partly changed. The originals husk saved were kept: ${backups.join(", ") || "none"}`,
    );
  }
}

/** Best effort: leftovers must not turn a finished write or rollback into a failure. */
function discard(paths: Iterable<string>): void {
  for (const p of paths) {
    try {
      rmSync(p, { force: true });
    } catch {
      // a stray temp file or backup
    }
  }
}

function removeEmptyDirs(first: string, last: string): void {
  for (let dir = last; dir.length >= first.length; dir = dirname(dir)) {
    try {
      rmdirSync(dir);
    } catch {
      return; // not empty, so not ours to remove
    }
    if (dir === first) return;
  }
}
