/**
 * The write boundary (design 06 §10): the one place that decides what husk may write.
 *
 * Outlines, the config and the file tree itself all come with the repository, so every path is
 * untrusted: paths written in outlines, paths the engine resolved, and links on the way to them.
 */
import { isUtf8 } from "node:buffer";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, relative } from "node:path";
import type { Diagnostic } from "../../backend-api/model.ts";
import { toPosix } from "../util/text.ts";
import { CONFIG_FILE, type HuskConfig } from "../project/config.ts";
import { isSourcePath } from "../project/scan.ts";

export function present(abs: string): boolean {
  try {
    lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

/** `.git`, including the spellings case-insensitive and Windows file systems treat as the same. */
export const isGitDir = (part: string) => /^(\.git|git~\d+)[. ]*$/i.test(part);

/** Where `abs` really is, links resolved, whether or not it exists yet. */
function realTarget(abs: string): string {
  const missing: string[] = [];
  let at = abs;
  while (!present(at)) {
    const parent = join(at, "..");
    if (parent === at) break;
    missing.unshift(relative(parent, at));
    at = parent;
  }
  // Throws for a dangling link: writing through one creates its target, wherever that is.
  return join(realpathSync.native(at), ...missing);
}

/** `abs` relative to `dir`, or undefined when it is not inside it. */
function inside(dir: string, abs: string): string | undefined {
  const rel = toPosix(relative(dir, abs));
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel) ? undefined : rel;
}

/** Resolve a repo-relative path; `problem` is set when husk must not write there. */
function locate(root: string, rel: string): { real: string; problem?: string } {
  if (rel === "" || isAbsolute(rel)) return { real: "", problem: "is not a path inside the project" };
  if (toPosix(rel).split("/").includes("..")) return { real: "", problem: "is outside the project root" };
  let real: string;
  try {
    real = realTarget(join(root, rel));
  } catch {
    return { real: "", problem: "goes through a link that cannot be resolved" };
  }
  const within = inside(realpathSync.native(root), real);
  if (within === undefined) return { real, problem: "leads outside the project root through a link" };
  if ([...toPosix(rel).split("/"), ...within.split("/")].some(isGitDir)) return { real, problem: "is inside .git" };
  return { real };
}

export function writeProblem(root: string, rel: string): string | undefined {
  return locate(root, rel).problem;
}

function sourceProblem(cfg: HuskConfig, rel: string): { real: string; problem?: string } {
  const at = locate(cfg.root, rel);
  if (at.problem) return at;
  const root = realpathSync.native(cfg.root);
  const within = inside(root, at.real)!;
  if ([...rel.split("/"), ...within.split("/")].includes("node_modules")) return { ...at, problem: "is an installed dependency" };
  if (within === CONFIG_FILE) return { ...at, problem: "is husk's configuration" };
  const outlines = locate(cfg.root, cfg.outlineDir);
  if (!outlines.problem && outlines.real !== root && inside(outlines.real, at.real) !== undefined) return { ...at, problem: "is in the outline directory" };
  return at;
}

/**
 * A path written in an outline that is to become a file: a new file or the new name of one. It
 * ends up in import specifiers too, so it must not be able to close a string.
 */
export function newPathProblem(cfg: HuskConfig, path: string): string | undefined {
  if (/["'`\\\p{Cc}\u2028\u2029]/u.test(path)) return "contains a quote, a backslash or a control character";
  // Hooks get paths on a shell command line (`{files}`), and cmd.exe doesn't honor the quotes.
  if (/^[A-Za-z]:/.test(path)) return "is not a path relative to the project root";
  const { problem } = sourceProblem(cfg, path);
  if (problem) return problem;
  if (path.startsWith("./") || path.endsWith("/") || posix.normalize(path) !== path) return `is not in normal form (${posix.normalize(path)})`;
  if (present(join(cfg.root, path))) return "already exists";
  if (!isSourcePath(cfg, path)) return "would not be a source file of this project (see include and exclude)";
  return undefined;
}

export function unsafePath(path: string, problem: string, fix: string): Diagnostic {
  return { severity: "error", code: "unsafe-path", message: `husk will not write ${path}: it ${problem}`, file: path, fix };
}

/**
 * Every file an apply would write, create or rename, checked before any of it is shown or written.
 * `original` is null for files that husk believes don't exist.
 */
export function checkChanges(cfg: HuskConfig, files: Array<{ path: string; original: string | null }>): Diagnostic[] {
  const out: Diagnostic[] = [];
  const byRealPath = new Map<string, string>();
  for (const { path, original } of files) {
    const { real, problem } = sourceProblem(cfg, path);
    if (problem) {
      out.push(unsafePath(path, problem, "nothing was written; leave what this file uses unchanged, or make that edit by hand. For a file of the same repository, run husk from a root that contains it"));
      continue;
    }
    // Files that don't exist yet can't be told apart by case on every file system.
    const key = original === null ? `new:${real.toLowerCase()}` : real;
    const alias = byRealPath.get(key);
    if (alias !== undefined) {
      out.push(unsafePath(path, `would be the same file as ${alias} (through a link, or differing only in case)`, "nothing was written; make this edit by hand"));
      continue;
    }
    byRealPath.set(key, path);
    const abs = join(cfg.root, path);
    if (original === null) {
      if (present(abs)) out.push(unsafePath(path, "already exists and could not be read", "check the file, or choose another path"));
      continue;
    }
    // Writing would replace the link with a file, and the file it points to keeps the old code.
    if (lstatSync(abs).isSymbolicLink()) {
      out.push(unsafePath(path, "is a link", "nothing was written; make this edit by hand, or leave what this file uses unchanged"));
      continue;
    }
    if (!isUtf8(readFileSync(abs))) {
      out.push({
        severity: "error",
        code: "not-utf8",
        message: `${path} is not valid UTF-8, so husk cannot rewrite it without corrupting it; nothing was written`,
        file: path,
        fix: "convert the file to UTF-8 first, or leave it and what it uses unchanged",
      });
    }
  }
  return out;
}

/**
 * Guarded (06 §10): husk edits only its own source files unless told otherwise. A file outside
 * `include`, or excluded, is one the user told husk to leave out; a rename that reaches it is
 * refused, or with `--allow-guarded` reported. (`.git`, `node_modules`, the outline directory and
 * the config are never written, flag or not: see `checkChanges`.)
 */
export function guardExcluded(cfg: HuskConfig, files: Array<{ path: string; original: string | null }>, allowGuarded: boolean): Diagnostic[] {
  const outside = files.filter((f) => f.original !== null && !isSourcePath(cfg, f.path)).map((f) => f.path);
  if (outside.length === 0) return [];
  const list = `${outside.slice(0, 5).join(", ")}${outside.length > 5 ? ", …" : ""}`;
  return [
    allowGuarded
      ? { severity: "warning", code: "excluded-file", message: `edited ${outside.length} file(s) that are not husk's source files (see include and exclude), as --allow-guarded allows: ${list}`, file: outside[0]! }
      : {
          severity: "error",
          code: "excluded-file",
          message: `the refactor would edit ${outside.length} file(s) that are not husk's source files (see include and exclude): ${list}; nothing was written`,
          file: outside[0]!,
          fix: "if those files should change too, run `husk apply --allow-guarded`; otherwise leave unchanged what they use",
        },
  ];
}

/**
 * The outline files husk is about to write or delete (relative to the outline directory). Their
 * content is repository-controlled text, so they may only ever be outline files: real files, in a
 * directory that is neither the project root nor a dependency.
 */
export function checkOutlineFiles(cfg: HuskConfig, files: Iterable<string>): Diagnostic[] {
  const fix = "nothing was written; check outlineDir in husk.config.json, the links in the outline directory and the `// @file` paths in the outlines";
  const dir = locate(cfg.root, cfg.outlineDir);
  if (dir.problem) return [unsafePath(cfg.outlineDir, dir.problem, fix)];
  const root = realpathSync.native(cfg.root);
  if (dir.real === root) return [unsafePath(cfg.outlineDir, "is the project root, where husk would take over every .husk file; outlines need a directory of their own", fix)];
  if (inside(root, dir.real)!.split("/").includes("node_modules")) return [unsafePath(cfg.outlineDir, "is inside node_modules", fix)];

  const out: Diagnostic[] = [];
  for (const file of files) {
    const path = `${cfg.outlineDir}/${file}`;
    // Anything but the normal form can be a second name of another outline file, which then gets lost.
    if (file.split("/").includes("..")) {
      out.push(unsafePath(path, "is outside the outline directory", fix));
      continue;
    }
    if (isAbsolute(file) || file.includes("\\") || file.startsWith("./") || posix.normalize(file) !== file) {
      out.push(unsafePath(path, "comes from a `// @file` path that is not in normal form", fix));
      continue;
    }
    if (file.split("/").some(isGitDir)) {
      out.push(unsafePath(path, "is inside .git", fix));
      continue;
    }
    let at = join(cfg.root, cfg.outlineDir);
    for (const part of file.split("/")) {
      at = join(at, part);
      if (!present(at)) break;
      if (lstatSync(at).isSymbolicLink()) {
        out.push(unsafePath(path, "is or goes through a link", fix));
        break;
      }
    }
  }
  return out;
}
