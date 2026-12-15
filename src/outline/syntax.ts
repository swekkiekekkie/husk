import ts from "typescript";

/** Script kind for a source path; outlines of a file are parsed with the same kind. */
export function scriptKindFor(path: string): ts.ScriptKind {
  const p = path.toLowerCase();
  if (p.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (p.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (p.endsWith(".js") || p.endsWith(".mjs") || p.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export function languageVariantFor(path: string): ts.LanguageVariant {
  const k = scriptKindFor(path);
  return k === ts.ScriptKind.TS ? ts.LanguageVariant.Standard : ts.LanguageVariant.JSX;
}

export function parseSource(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindFor(path));
}

/** Syntax errors found while parsing (the public API only exposes them through a program). */
export function parseErrors(sf: ts.SourceFile): ts.DiagnosticWithLocation[] {
  return ((sf as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] }).parseDiagnostics ?? []);
}

export interface DocRange {
  start: number;
  end: number;
  text: string;
}

/** The JSDoc comment attached to a node: the last leading comment, if it is a `/** … *\/` block. */
export function getDoc(sf: ts.SourceFile, node: ts.Node): DocRange | null {
  const text = sf.text;
  const ranges = ts.getLeadingCommentRanges(text, node.pos);
  const last = ranges?.[ranges.length - 1];
  if (!last || last.kind !== ts.SyntaxKind.MultiLineCommentTrivia) return null;
  const t = text.slice(last.pos, last.end);
  if (!t.startsWith("/**") || t === "/**/") return null;
  return { start: last.pos, end: last.end, text: t };
}

export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);
}

export function exportKindOf(node: ts.Node): "no" | "named" | "default" {
  if (!hasModifier(node, ts.SyntaxKind.ExportKeyword)) return "no";
  return hasModifier(node, ts.SyntaxKind.DefaultKeyword) ? "default" : "named";
}

/** All identifiers bound by a (possibly destructuring) binding name. */
export function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const out: string[] = [];
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue;
    out.push(...bindingNames(el.name));
  }
  return out;
}

/** Identifier nodes bound by a binding name (for marker lookup). */
export function bindingIdentifiers(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  const out: ts.Identifier[] = [];
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue;
    out.push(...bindingIdentifiers(el.name));
  }
  return out;
}

/** Declared name of a top-level declaration, or undefined. */
export function declName(node: ts.Statement): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    return node.name?.text;
  }
  if (ts.isModuleDeclaration(node)) return node.name.text;
  return undefined;
}

/** Strip wrappers that do not change what an initializer "is" (parens, `as`, `satisfies`, `!`). */
export function unwrapExpr(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) {
      e = e.expression;
    } else {
      return e;
    }
  }
}

/** Consecutive same-name function declarations starting at index i (overloads + implementation). */
export function functionGroupEnd(statements: readonly ts.Statement[], i: number): number {
  const first = statements[i];
  if (!first || !ts.isFunctionDeclaration(first) || !first.name) return i + 1;
  const name = first.name.text;
  let j = i + 1;
  while (j < statements.length) {
    const s = statements[j]!;
    if (!ts.isFunctionDeclaration(s) || s.name?.text !== name) break;
    j++;
  }
  return j;
}

/** Leading `"use …"` directive statements (the prologue): nothing may be inserted before them. */
export function prologueEnd(sf: ts.SourceFile): number {
  let i = 0;
  while (i < sf.statements.length) {
    const s = sf.statements[i]!;
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) break;
    i++;
  }
  return i;
}

/**
 * Comments directly above a statement that belong to it: a contiguous run (no blank lines)
 * ending at the statement. A run that reaches the top of the file is the FILE header (a license,
 * a ts-nocheck or eslint-disable directive) and stays where it is; only a JSDoc directly above the
 * first statement still belongs to that statement.
 */
export function attachedCommentStart(sf: ts.SourceFile, node: ts.Node): number {
  const start = node.getStart(sf);
  const ranges = (ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? []).filter((r) => r.end <= start);
  let first = start;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i]!;
    if (/\n[ \t]*\n/.test(sf.text.slice(r.end, first))) break;
    first = r.pos;
  }
  if (first < start && sf.text.slice(0, first).trim() === "") {
    const doc = getDoc(sf, node);
    return doc ? doc.start : start;
  }
  return first;
}
