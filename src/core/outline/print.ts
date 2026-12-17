/**
 * Model → outline text, and the layout policy that maps sections to `.husk` files (design §4.2).
 * Printing is deterministic: same input, same bytes.
 */
import { posix } from "node:path";
import { contentHash } from "../util/text.ts";

export const BANNER = "// husk outline v2. Edit freely; apply with `husk apply`. Imports are managed by husk.";

export interface PrintableItem {
  doc: string | null;
  text: string;
}

export interface PrintableSection {
  path: string;
  hash: string | null;
  wasPath?: string;
  reexports: string[];
  items: PrintableItem[];
  problem?: string;
}

/** Lines that start like these are husk's own: a line of code that does would split or corrupt a section (F21). */
export const RESERVED_LINE = /^\/\/ @(file|reexports|wiring|unreadable)\b/;

/**
 * A path as written in a header (06 §4): in double quotes, JSON-escaped, when it has whitespace,
 * brackets, quotes or `#`, which would otherwise end it or read as the next part of the header.
 */
export function headerPath(path: string): string {
  return /[\s[\]"#\\]/u.test(path) ? JSON.stringify(path) : path;
}

export function sectionHeader(s: { path: string; wasPath?: string | undefined }): string {
  return `// @file ${headerPath(s.path)}${s.wasPath ? ` [was ${headerPath(s.wasPath)}]` : ""}`;
}

/**
 * The first hash of a header (06 §4): the source text and everything that influences how it
 * renders, which the frontend's `fingerprint` sums up. If it changes, the section is stale.
 */
export function sectionHash(sourceText: string, fingerprint: string): string {
  return contentHash(`${fingerprint}\0${sourceText}`);
}

const HEADER_HASHES = /[ \t]+#[0-9a-f]+(\.[0-9a-f]+)?[ \t]*$/;

/**
 * The second hash of a header (design 06 §4, §6.2): covers a section's text as husk printed it,
 * path included, hashes excluded. If it doesn't match, the section was edited.
 */
export function bodyHash(sectionText: string): string {
  // Line endings and trailing whitespace are what checkouts and editors change by themselves.
  const [header = "", ...body] = sectionText.trimEnd().split(/\r\n?|\n/).map((line) => line.trimEnd());
  return contentHash([header.replace(HEADER_HASHES, "").trimEnd(), ...body].join("\n"));
}

/** One section, without trailing newline. */
export function printSection(s: PrintableSection): string {
  const header = sectionHeader(s);
  const lines = [header];
  if (s.problem !== undefined) lines.push(`// @unreadable ${s.problem.replace(/\s+/g, " ")}`);
  else if (s.reexports.length > 0) lines.push(`// @reexports ${s.reexports.join("; ")}`);
  const blocks = s.items.map((it) => (it.doc ? `${it.doc}\n${it.text}` : it.text));
  let body = "";
  blocks.forEach((b, i) => {
    if (i > 0) {
      // Single-line items are packed; anything multi-line gets a blank line around it.
      const prev = blocks[i - 1]!;
      body += prev.includes("\n") || b.includes("\n") ? "\n\n" : "\n";
    }
    body += b;
  });
  const text = body === "" ? lines.join("\n") : `${lines.join("\n")}\n${body}`;
  return s.hash ? `${header} #${s.hash}.${bodyHash(text)}${text.slice(header.length)}` : text;
}

/** A whole `.husk` file: banner plus sections, separated by blank lines, newline-terminated. */
export function printOutlineFile(sections: PrintableSection[]): string {
  return joinOutlineFile(sections.map(printSection));
}

/** A whole `.husk` file from already printed (or user-edited) section texts. */
export function joinOutlineFile(sectionTexts: string[]): string {
  return `${[BANNER, ...sectionTexts].join("\n\n")}\n`;
}

/** Something the layout can place: a section path and its outline text. */
export interface LayoutEntry {
  path: string;
  text: string;
}

export type LayoutMode = "per-file" | "per-dir" | "packed" | "single";

export interface LayoutOptions {
  mode: LayoutMode;
  packed: { maxSectionsPerFile: number; maxLinesPerFile: number; soloAboveLines: number };
}

export const defaultLayout: LayoutOptions = {
  mode: "packed",
  packed: { maxSectionsPerFile: 30, maxLinesPerFile: 400, soloAboveLines: 150 },
};

const ROOT_NAME = "_root";

/**
 * Outline file for a whole directory: `src/user.dir.husk` (parts: `src/user.1.dir.husk`, …).
 * The `.dir.husk` suffix tells directory outlines apart from single-file ones (`src/a.ts.husk`)
 * by name alone.
 */
function dirFile(dir: string, part?: number): string {
  const base = dir === "." || dir === "" ? ROOT_NAME : dir;
  return `${base}${part === undefined ? "" : `.${part}`}.dir.husk`;
}

/**
 * Assigns each section to an outline file path (relative to the outline dir).
 * Which `.husk` file a section lives in carries no meaning; only `// @file` headers do.
 * Names: `outline.husk` (single), `<file>.husk` (one source file), `<dir>.dir.husk` (a directory).
 */
export function layoutSections<S extends LayoutEntry>(sections: S[], opts: LayoutOptions): Map<string, S[]> {
  const sorted = [...sections].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const out = new Map<string, S[]>();
  const add = (file: string, s: S) => {
    const list = out.get(file) ?? [];
    list.push(s);
    out.set(file, list);
  };

  switch (opts.mode) {
    case "single":
      for (const s of sorted) add("outline.husk", s);
      return out;
    case "per-file":
      for (const s of sorted) add(`${s.path}.husk`, s);
      return out;
    case "per-dir":
      for (const s of sorted) add(dirFile(posix.dirname(s.path)), s);
      return out;
    case "packed": {
      const { maxSectionsPerFile, maxLinesPerFile, soloAboveLines } = opts.packed;
      const byDir = new Map<string, S[]>();
      for (const s of sorted) {
        const lines = s.text.split("\n").length;
        if (lines > soloAboveLines) {
          add(`${s.path}.husk`, s);
          continue;
        }
        const d = posix.dirname(s.path);
        byDir.set(d, [...(byDir.get(d) ?? []), s]);
      }
      for (const [dir, list] of byDir) {
        // Split a directory into numbered parts when it exceeds the limits.
        const parts: S[][] = [[]];
        let lines = 0;
        for (const s of list) {
          const n = s.text.split("\n").length + 1;
          const cur = parts[parts.length - 1]!;
          if (cur.length > 0 && (cur.length >= maxSectionsPerFile || lines + n > maxLinesPerFile)) {
            parts.push([s]);
            lines = n;
          } else {
            cur.push(s);
            lines += n;
          }
        }
        parts.forEach((p, i) => {
          for (const s of p) add(dirFile(dir, parts.length === 1 ? undefined : i + 1), s);
        });
      }
      return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
  }
}
