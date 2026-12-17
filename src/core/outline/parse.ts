/**
 * Outline text → model (design §3.3).
 *
 * This is the ONLY place structure (names, members, params, docs) is extracted. Base models
 * built from real sources go through here too (source → render → print → parse), so edited
 * and base models are guaranteed to be extracted by the same code.
 */
import type { Diagnostic, Loc, Section } from "../../backend-api/model.ts";
import { lineCol } from "../util/text.ts";
import { bodyHash } from "./print.ts";
import { backendFor } from "../project/registry.ts";

export interface ParseResult {
  sections: Section[];
  /** Raw text of each section (header through body, trailing blank lines trimmed), parallel to `sections`. */
  raw: string[];
  diagnostics: Diagnostic[];
}

/** A header path: bare, or quoted as a JSON string when it has whitespace, brackets, quotes or `#` (06 §4). */
const PATH = String.raw`(?:"(?:[^"\\]|\\.)*"|[^\s"\[\]#]\S*)`;
const HEADER_RE = new RegExp(String.raw`^\/\/ @file\s+(${PATH})(?:\s+\[was\s+(${PATH})\])?(?:\s+#([0-9a-f]+)(?:\.([0-9a-f]+))?)?\s*$`);

function unquote(p: string): string | undefined {
  if (!p.startsWith('"')) return p;
  try {
    const v: unknown = JSON.parse(p);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}
const REEXPORTS_PREFIX = /^\/\/ @(?:reexports|wiring) /;
const UNREADABLE_PREFIX = "// @unreadable ";

/** Parse one `.husk` file. `fileName` is used for diagnostics and locations. */
export function parseOutline(fileName: string, text: string): ParseResult {
  const sections: Section[] = [];
  const raw: string[] = [];
  const diagnostics: Diagnostic[] = [];
  const lines = text.split("\n");

  const lineStarts: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineStarts.push(off);
    off += l.length + 1;
  }

  const headerIdx: number[] = [];
  lines.forEach((l, i) => {
    if (l.startsWith("// @file")) headerIdx.push(i);
  });

  // Anything before the first header must be blank or a line comment (the banner).
  const preambleEnd = headerIdx[0] ?? lines.length;
  for (let i = 0; i < preambleEnd; i++) {
    const t = lines[i]!.trim();
    if (t !== "" && !t.startsWith("//")) {
      diagnostics.push({
        severity: "error",
        code: "outside-section",
        message: "code outside of a `// @file` section",
        file: fileName,
        line: i + 1,
        col: 1,
        fix: "move it below the `// @file <path>` header of the file it belongs to",
      });
      break;
    }
  }

  headerIdx.forEach((h, k) => {
    const headerLine = lines[h]!;
    const loc: Loc = { file: fileName, line: h + 1, col: 1 };
    const m = HEADER_RE.exec(headerLine.trimEnd());
    const path = m ? unquote(m[1]!) : undefined;
    const wasPath = m?.[2] ? unquote(m[2]) : undefined;
    if (!m || path === undefined || (m[2] && wasPath === undefined)) {
      diagnostics.push({
        severity: "error",
        code: "bad-section-header",
        message: `malformed section header: ${headerLine.trim()}`,
        ...loc,
        fix: 'write it as `// @file <path> #<hash>`, `// @file <path> [was <oldPath>] #<hash>`, or `// @file <path>` for a new file; put a path with spaces in double quotes: `// @file "src/my file.ts"`',
      });
      return;
    }
    let bodyLine = h + 1;
    const reexports: string[] = [];
    let problem: string | undefined;
    for (; bodyLine < lines.length; bodyLine++) {
      const line = lines[bodyLine]!.replace(/\r$/, "");
      const prefix = REEXPORTS_PREFIX.exec(line)?.[0];
      if (prefix) reexports.push(...line.slice(prefix.length).split("; ").map((x) => x.trim()).filter(Boolean));
      else if (line.startsWith(UNREADABLE_PREFIX)) problem = line.slice(UNREADABLE_PREFIX.length).trim();
      else break;
    }
    const endLine = headerIdx[k + 1] ?? lines.length;
    const bodyStart = lineStarts[bodyLine] ?? text.length;
    const bodyEnd = endLine < lines.length ? lineStarts[endLine]! : text.length;
    const body = text.slice(bodyStart, bodyEnd);

    const at = (offset: number): Loc => {
      const lc = lineCol(body, offset);
      return { file: fileName, line: bodyLine + lc.line, col: lc.col };
    };

    const backend = backendFor(path);
    const { items, diagnostics: d } = backend
      ? backend.syntax.parse(path, body, at)
      : { items: [], diagnostics: [{ severity: "error" as const, code: "no-backend", message: `husk can't read ${path}: no backend handles that kind of file`, ...loc, fix: "outline sections are for the project's source files; remove this one" }] };
    diagnostics.push(...d);
    const section: Section = { path, hash: m[3] ?? null, reexports, items, loc };
    if (wasPath !== undefined) section.wasPath = wasPath;
    if (problem !== undefined) section.problem = problem;
    if (m[4]) section.untouched = bodyHash(text.slice(lineStarts[h]!, bodyEnd)) === m[4];
    if (m[4]) section.bodyHash = m[4];
    sections.push(section);
    raw.push(text.slice(lineStarts[h]!, bodyEnd).replace(/\s+$/, ""));
  });

  const seen = new Map<string, number>();
  for (const s of sections) seen.set(s.path, (seen.get(s.path) ?? 0) + 1);
  for (const [p, n] of seen) {
    if (n > 1) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-section",
        message: `${n} sections for ${p} in this outline file`,
        file: fileName,
        fix: "merge them into a single `// @file` section",
      });
    }
  }
  return { sections, raw, diagnostics };
}
