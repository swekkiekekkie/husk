/**
 * Where a doc comment goes and how it is written (06a `placeDoc`): above the declaration,
 * re-indented to it, and nothing but the doc may change (06 §9.3).
 */
import ts from "typescript";
import { getDoc } from "./ast.ts";
import { type TextEdit, applyEdits } from "../../../engine/workspace.ts";

function indentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const m = /^[ \t]*/.exec(text.slice(lineStart, pos));
  return m ? m[0] : "";
}

/**
 * Re-indent a JSDoc block under `indent`. The indentation its continuation lines share is
 * replaced; what they have beyond it (an example in the doc, say) is kept.
 */
export function reindentDoc(doc: string, indent: string): string {
  const [first = "", ...rest] = doc.split(/\r\n?|\n/);
  const filled = rest.filter((l) => l.trim() !== "");
  const common = filled.length > 0 ? Math.min(...filled.map((l) => /^[ \t]*/.exec(l)![0].length)) : 0;
  // A `*` continuation lines up under the first `*` of `/**`.
  const pad = filled.some((l) => l.slice(common).startsWith("*")) ? " " : "   ";
  return [first.trimStart(), ...rest.map((l) => (l.trim() === "" ? "" : `${indent}${pad}${l.slice(common).trimEnd()}`))].join("\n");
}

/** Edits that replace, add or remove the doc comment of `node`. */
export function docEdits(sf: ts.SourceFile, node: ts.Node, doc: string | null): TextEdit[] {
  const text = sf.text;
  const start = node.getStart(sf);
  const indent = indentAt(text, start);
  const existing = getDoc(sf, node);
  if (doc === null) {
    if (!existing) return [];
    return [{ start: existing.start, end: start, text: "" }];
  }
  const next = reindentDoc(doc, indent);
  if (existing) return [{ start: existing.start, end: existing.end, text: next }];
  return [{ start, end: start, text: `${next}\n${indent}` }];
}

/**
 * Conservation for docs (06 §9.3): edits for the doc of `node` may only touch the doc and the
 * whitespace between it and the node, and leave at most one doc comment there. Returns why not.
 */
export function docEditProblem(sf: ts.SourceFile, node: ts.Node, edits: readonly TextEdit[]): string | undefined {
  const start = node.getStart(sf);
  const from = getDoc(sf, node)?.start ?? start;
  const outside = edits.find((e) => e.start < from || e.end > start);
  if (outside) return `it would change text outside the doc (offsets ${outside.start}–${outside.end})`;
  const region = applyEdits(sf.text.slice(from, start), edits.map((e) => ({ ...e, start: e.start - from, end: e.end - from })));
  if (!/^\s*(\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?$/.test(region)) return "the text above the declaration would not be a single doc comment";
  return undefined;
}
