/**
 * Doc-comment and export-modifier edits on a declaration (design §7.2 phase 5).
 */
import ts from "typescript";
import type { ExportKind } from "../backend-api/model.ts";
import { type TextEdit } from "../engine/workspace.ts";

export class DeclEditError extends Error {}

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
