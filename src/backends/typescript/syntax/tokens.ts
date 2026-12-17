/**
 * The TypeScript token stream that outline code is compared by (06 §6.1). What it leaves out is,
 * by definition, formatting: whitespace, and a comma right before a closing bracket. Comments are
 * tokens, compared exactly apart from trailing whitespace and uniform indentation (F15).
 */
import ts from "typescript";
import { languageVariantFor } from "./ast.ts";
import { normalizeComment } from "../../../core/util/text.ts";
import type { Token } from "../../../backend-api/syntax.ts";

/** After these, a `/` divides; anywhere else it starts a regular expression. */
const ENDS_OPERAND = new Set([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.PrivateIdentifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
  ts.SyntaxKind.ExclamationToken,
]);

export function tokenize(text: string, path: string): Token[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, languageVariantFor(path), text);
  const out: Token[] = [];
  /** Open braces inside each `${` of the templates being scanned, innermost last. */
  const templates: number[] = [];
  let prev = ts.SyntaxKind.Unknown;
  for (;;) {
    let kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (kind === ts.SyntaxKind.WhitespaceTrivia || kind === ts.SyntaxKind.NewLineTrivia) continue;
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      out.push({ text: normalizeComment(scanner.getTokenText()), ident: false });
      continue;
    }
    // The scanner can't tell these apart without the parser's context: supply it.
    if (kind === ts.SyntaxKind.CloseBraceToken && templates.length > 0 && templates[templates.length - 1] === 0) {
      kind = scanner.reScanTemplateToken(false);
      templates.pop();
      if (kind === ts.SyntaxKind.TemplateMiddle) templates.push(0);
    } else if ((kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) && !ENDS_OPERAND.has(prev) && !(prev >= ts.SyntaxKind.FirstKeyword && prev <= ts.SyntaxKind.LastKeyword && !isOperatorKeyword(prev))) {
      kind = scanner.reScanSlashToken();
    } else if (kind === ts.SyntaxKind.TemplateHead) templates.push(0);
    else if (kind === ts.SyntaxKind.OpenBraceToken && templates.length > 0) templates[templates.length - 1]!++;
    else if (kind === ts.SyntaxKind.CloseBraceToken && templates.length > 0) templates[templates.length - 1]!--;
    const t = scanner.getTokenText();
    // Keywords count as names: members and properties may be called `get`, `type` or `delete`.
    out.push({ text: t, ident: kind === ts.SyntaxKind.Identifier || kind === ts.SyntaxKind.PrivateIdentifier || (kind >= ts.SyntaxKind.FirstKeyword && kind <= ts.SyntaxKind.LastKeyword) });
    prev = kind;
  }
  // Trailing commas are formatting: drop a comma directly before a closing bracket.
  return out.filter((tok, i) => !(tok.text === "," && CLOSERS.has(out[i + 1]?.text ?? "")));
}

/** Keywords after which an expression starts, so a `/` there begins a regular expression. */
function isOperatorKeyword(kind: ts.SyntaxKind): boolean {
  return [
    ts.SyntaxKind.ReturnKeyword,
    ts.SyntaxKind.TypeOfKeyword,
    ts.SyntaxKind.InstanceOfKeyword,
    ts.SyntaxKind.InKeyword,
    ts.SyntaxKind.OfKeyword,
    ts.SyntaxKind.NewKeyword,
    ts.SyntaxKind.DeleteKeyword,
    ts.SyntaxKind.VoidKeyword,
    ts.SyntaxKind.ThrowKeyword,
    ts.SyntaxKind.CaseKeyword,
    ts.SyntaxKind.DoKeyword,
    ts.SyntaxKind.ElseKeyword,
    ts.SyntaxKind.YieldKeyword,
    ts.SyntaxKind.AwaitKeyword,
  ].includes(kind);
}

const CLOSERS = new Set([")", "]", "}", ">"]);
