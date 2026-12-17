import { createHash } from "node:crypto";

export interface Replacement {
  start: number;
  end: number;
  text: string;
}

/**
 * Returns `text.slice(start, end)` with the given (non-overlapping) replacements applied.
 * Replacements outside [start, end) are ignored; nested ones must be pruned by the caller.
 */
export function sliceWithReplacements(text: string, start: number, end: number, repls: readonly Replacement[]): string {
  const inRange = repls.filter((r) => r.start >= start && r.end <= end).sort((a, b) => a.start - b.start);
  let out = "";
  let pos = start;
  for (const r of inRange) {
    if (r.start < pos) throw new Error(`overlapping replacements at ${r.start}`);
    out += text.slice(pos, r.start) + r.text;
    pos = r.end;
  }
  return out + text.slice(pos, end);
}

/** Short, stable content hash used in section headers. */
export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

/** 1-based line and column for an offset. */
export function lineCol(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, col: offset - lineStart + 1 };
}

/** Collapse all whitespace runs, for whitespace-insensitive comparisons. */
export function normalizeWs(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * A comment as it is compared (06 §6.1): exactly, apart from trailing whitespace and the
 * indentation all its continuation lines share, which moving it to another depth changes.
 */
export function normalizeComment(text: string): string {
  const [first = "", ...rest] = text.split(/\r\n?|\n/).map((l) => l.trimEnd());
  const indents = rest.filter((l) => l !== "").map((l) => /^[ \t]*/.exec(l)![0].length);
  const common = indents.length > 0 ? Math.min(...indents) : 0;
  return [first.trimStart(), ...rest.map((l) => l.slice(common))].join("\n");
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}
