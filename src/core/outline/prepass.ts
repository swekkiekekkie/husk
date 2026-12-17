/**
 * Outline pre-pass (design §3.3): finds `[was X]` markers and `…` elision placeholders,
 * and blanks them out with same-length stand-ins so a normal TypeScript parser can read
 * the result with every offset unchanged.
 *
 * `identifier[was identifier]` can never be valid TS/JS, so no escaping is needed. Strings,
 * comments and template literals are skipped by using the real TS scanner.
 */
import ts from "typescript";
import type { Diagnostic } from "../../backend-api/model.ts";
import { languageVariantFor } from "../../backends/typescript/syntax/ast.ts";

export interface Marker {
  /** End offset of the identifier the marker is attached to. */
  identEnd: number;
  /** Span of the marker itself (from identEnd, so preceding whitespace is included). */
  start: number;
  end: number;
  /** The old name, or `path:name` for the qualified form. */
  old: string;
}

export interface PrepassResult {
  cleaned: string;
  markers: Marker[];
  /** Offsets of `…` placeholders. */
  elisions: number[];
  diagnostics: Array<Diagnostic & { offset: number }>;
}

const MARKER_RE = /^\[\s*was\s+([^\]\s]+)\s*\]/;
const MARKER_START_RE = /^\[\s*was\b/;
const ELLIPSIS = "…";

function isNameToken(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.Identifier || kind === ts.SyntaxKind.PrivateIdentifier || ts.tokenToString(kind) !== undefined && /^[a-z]+$/.test(ts.tokenToString(kind)!);
}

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

export function prepass(text: string, path: string): PrepassResult {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, languageVariantFor(path), text);
  const chars = text.split("");
  const markers: Marker[] = [];
  const elisions: number[] = [];
  const diagnostics: PrepassResult["diagnostics"] = [];
  const braceStack: Array<"brace" | "template"> = [];
  let prevKind: ts.SyntaxKind | undefined;
  let prevEnd = 0;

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

    const start = scanner.getTokenStart();

    if (kind === ts.SyntaxKind.OpenBracketToken && prevKind !== undefined && isNameToken(prevKind)) {
      const rest = text.slice(start, start + 512);
      const m = MARKER_RE.exec(rest);
      if (m) {
        const end = start + m[0].length;
        markers.push({ identEnd: prevEnd, start: prevEnd, end, old: m[1]! });
        for (let i = prevEnd; i < end; i++) chars[i] = " ";
        scanner.resetTokenState(end);
        // The marker is invisible: the identifier stays the previous token.
        continue;
      }
      if (MARKER_START_RE.test(rest)) {
        diagnostics.push({
          severity: "error",
          code: "malformed-was",
          message: "malformed [was …] marker",
          fix: "write it as `newName[was oldName]` (or `newName[was path/to/file.ts:oldName]`)",
          offset: start,
        });
      }
    }

    if (kind === ts.SyntaxKind.Unknown && text[start] === ELLIPSIS) {
      const opener = prevKind === ts.SyntaxKind.OpenBraceToken || prevKind === ts.SyntaxKind.OpenBracketToken || prevKind === ts.SyntaxKind.OpenParenToken;
      chars[start] = opener ? " " : "0";
      elisions.push(start);
      // Treat the placeholder as an expression for regex/division decisions.
      prevKind = ts.SyntaxKind.Identifier;
      prevEnd = scanner.getTokenEnd();
      continue;
    }

    prevKind = kind;
    prevEnd = scanner.getTokenEnd();
  }

  return { cleaned: chars.join(""), markers, elisions, diagnostics };
}
