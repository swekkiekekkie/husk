/**
 * Doc-comment and export-modifier edits on a declaration (design §7.2 phase 5).
 */
import ts from "typescript";
import type { ExportKind } from "../core/model/model.ts";
import { getDoc } from "../backends/typescript/syntax/ast.ts";
import { applyEdits, type TextEdit } from "../engine/workspace.ts";

export class DeclEditError extends Error {}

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

function modifier(node: ts.Node, kind: ts.SyntaxKind): ts.Node | undefined {
  return ts.canHaveModifiers(node) ? ts.getModifiers(node)?.find((m) => m.kind === kind) : undefined;
}

/** Remove a modifier keyword and the whitespace after it. */
function removeModifier(sf: ts.SourceFile, m: ts.Node): TextEdit {
  const start = m.getStart(sf);
  let end = m.end;
  while (end < sf.text.length && /[ \t]/.test(sf.text[end]!)) end++;
  return { start, end, text: "" };
}

/** Edits that change how the given statements (one item, possibly an overload group) are exported. */
export function exportEdits(sf: ts.SourceFile, statements: ts.Statement[], from: ExportKind, to: ExportKind): TextEdit[] {
  const edits: TextEdit[] = [];
  const first = statements[0]!;
  if (to === "default" && !(ts.isFunctionDeclaration(first) || ts.isClassDeclaration(first) || ts.isInterfaceDeclaration(first))) {
    throw new DeclEditError("only functions, classes and interfaces can be made `export default` in place");
  }
  for (const s of statements) {
    const exp = modifier(s, ts.SyntaxKind.ExportKeyword);
    const def = modifier(s, ts.SyntaxKind.DefaultKeyword);
    if (from !== "no" && !exp) {
      throw new DeclEditError("this declaration is exported through an `export { … }` list; changing that is not supported yet");
    }
    if (to === "no") {
      if (exp) edits.push(removeModifier(sf, exp));
      if (def) edits.push(removeModifier(sf, def));
    } else if (to === "named") {
      if (def) edits.push(removeModifier(sf, def));
      if (!exp) edits.push({ start: s.getStart(sf), end: s.getStart(sf), text: "export " });
    } else {
      if (!exp) edits.push({ start: s.getStart(sf), end: s.getStart(sf), text: "export default " });
      else if (!def) edits.push({ start: exp.end, end: exp.end, text: " default" });
    }
  }
  // Inserting at getStart() puts `export` before any other modifier (`declare`, `async`, …), which is the valid order.
  return edits;
}
