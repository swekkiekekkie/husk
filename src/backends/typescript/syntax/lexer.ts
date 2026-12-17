/**
 * The TypeScript lexer, as the outline pre-pass needs it (06 §4, §7): where `[was x]` and `…` are
 * not husk's (strings, comments, template text, regular expressions), and what stands in for a
 * `…` so the parser reads on. It tolerates both, because they are not valid TypeScript.
 */
import ts from "typescript";
import type { Span } from "../../../backend-api/syntax.ts";
import type { Lexer } from "../../../core/outline/prepass.ts";
import { languageVariantFor } from "./ast.ts";

const OPAQUE = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.SingleLineCommentTrivia,
  ts.SyntaxKind.MultiLineCommentTrivia,
  ts.SyntaxKind.JsxText,
]);

/** Tokens after which a `/` starts a regular expression rather than a division. */
function regexAllowedAfter(kind: ts.SyntaxKind | undefined): boolean {
  if (kind === undefined) return true;
  switch (kind) {
    case ts.SyntaxKind.Identifier:
    case ts.SyntaxKind.PrivateIdentifier:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.CloseParenToken:
    case ts.SyntaxKind.CloseBracketToken:
    case ts.SyntaxKind.CloseBraceToken:
    case ts.SyntaxKind.ThisKeyword:
    case ts.SyntaxKind.SuperKeyword:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.TemplateTail:
      return false;
    default:
      return true;
  }
}

/** Every token with its kind, with the rescans only the parser would know to do. */
function scan(path: string, text: string, each: (kind: ts.SyntaxKind, start: number, end: number) => void): void {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, languageVariantFor(path), text);
  const braceStack: Array<"brace" | "template"> = [];
  let prevKind: ts.SyntaxKind | undefined;
  for (;;) {
    let kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (kind === ts.SyntaxKind.OpenBraceToken) braceStack.push("brace");
    else if (kind === ts.SyntaxKind.TemplateHead) braceStack.push("template");
    else if (kind === ts.SyntaxKind.CloseBraceToken) {
      if (braceStack.pop() === "template") {
        kind = scanner.reScanTemplateToken(false);
        if (kind === ts.SyntaxKind.TemplateMiddle) braceStack.push("template");
      }
    } else if ((kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) && regexAllowedAfter(prevKind)) {
      kind = scanner.reScanSlashToken();
    }
    each(kind, scanner.getTokenStart(), scanner.getTokenEnd());
    const trivia = kind === ts.SyntaxKind.WhitespaceTrivia || kind === ts.SyntaxKind.NewLineTrivia || kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia;
    // A `…` placeholder reads as an expression for regex/division decisions.
    if (!trivia) prevKind = kind === ts.SyntaxKind.Unknown && text[scanner.getTokenStart()] === "…" ? ts.SyntaxKind.Identifier : kind;
  }
}

/** The lexer of the core pre-pass, for one file. */
export function lexerFor(path: string): Lexer {
  return { opaqueSpans: (text) => opaqueSpans(path, text), standIn: (text, offset) => standIn(path, text, offset) };
}

export function opaqueSpans(path: string, text: string): Span[] {
  const out: Span[] = [];
  scan(path, text, (kind, start, end) => {
    if (OPAQUE.has(kind)) out.push({ start, end });
  });
  return out;
}

/** The non-trivia tokens of the last text asked about: `standIn` is called once per `…`. */
let lastScan: { path: string; text: string; tokens: Array<{ kind: ts.SyntaxKind; start: number }> } | undefined;

/** A space after an opening bracket (`{…}`, `(…)`, `[…]`), elsewhere a `0`: both read on. */
export function standIn(path: string, text: string, offset: number): string {
  if (lastScan?.path !== path || lastScan.text !== text) {
    const tokens: Array<{ kind: ts.SyntaxKind; start: number }> = [];
    scan(path, text, (kind, start) => {
      if (kind !== ts.SyntaxKind.WhitespaceTrivia && kind !== ts.SyntaxKind.NewLineTrivia && kind !== ts.SyntaxKind.SingleLineCommentTrivia && kind !== ts.SyntaxKind.MultiLineCommentTrivia) tokens.push({ kind, start });
    });
    lastScan = { path, text, tokens };
  }
  let prev: ts.SyntaxKind | undefined;
  for (const t of lastScan.tokens) {
    if (t.start >= offset) break;
    prev = t.kind;
  }
  return prev === ts.SyntaxKind.OpenBraceToken || prev === ts.SyntaxKind.OpenBracketToken || prev === ts.SyntaxKind.OpenParenToken ? " " : "0";
}
