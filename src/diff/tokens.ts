/**
 * Token-level comparison of outline code, modulo renames (design §5.2 "normalization").
 *
 * Whitespace and ordinary comments are ignored. JSDoc comments ARE compared (whitespace-normalized),
 * so a doc edit that is not expressible as an op (e.g. on a second overload) is never silently lost.
 */
import ts from "typescript";
import { languageVariantFor } from "../outline/syntax.ts";
import { normalizeWs } from "../util/text.ts";

export interface Token {
  text: string;
  ident: boolean;
}

export function tokenize(text: string, path: string): Token[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, languageVariantFor(path), text);
  const out: Token[] = [];
  for (;;) {
    const kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (kind === ts.SyntaxKind.WhitespaceTrivia || kind === ts.SyntaxKind.NewLineTrivia || kind === ts.SyntaxKind.SingleLineCommentTrivia) continue;
    const t = scanner.getTokenText();
    if (kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      if (t.startsWith("/**") && t !== "/**/") out.push({ text: normalizeWs(t), ident: false });
      continue;
    }
    // Keywords count: members and properties may be called `get`, `type` or `delete`.
    out.push({ text: t, ident: kind === ts.SyntaxKind.Identifier || kind === ts.SyntaxKind.PrivateIdentifier || (kind >= ts.SyntaxKind.FirstKeyword && kind <= ts.SyntaxKind.LastKeyword) });
  }
  // Trailing commas are formatting: drop a comma directly before a closing bracket.
  return out.filter((tok, i) => !(tok.text === "," && CLOSERS.has(out[i + 1]?.text ?? "")));
}

const CLOSERS = new Set([")", "]", "}", ">"]);

/** new name → set of old names it may stand for. */
export type RenameMap = Map<string, Set<string>>;

export function addRename(map: RenameMap, to: string, from: string): void {
  const s = map.get(to) ?? new Set<string>();
  s.add(from);
  map.set(to, s);
}

export function mergeRenames(...maps: RenameMap[]): RenameMap {
  const out: RenameMap = new Map();
  for (const m of maps) for (const [to, froms] of m) for (const f of froms) addRename(out, to, f);
  return out;
}

const MODIFIERS_TO_SKIP = new Set(["export", "default"]);

export interface CompareOptions {
  /** Ignore leading `export` / `default` keywords (export changes are separate ops). */
  ignoreExport?: boolean;
}

export interface Difference {
  /** The first differing tokens ("<end>" when one side ran out). */
  base: string;
  edited: string;
}

/** The first differing token pair, or null when the texts are equal modulo renames. */
export function firstDifference(baseText: string, editedText: string, path: string, renames: RenameMap, opts: CompareOptions = {}): Difference | null {
  let a = tokenize(baseText, path);
  let b = tokenize(editedText, path);
  if (opts.ignoreExport) {
    const strip = (ts: Token[]) => {
      let i = 0;
      while (i < ts.length && (ts[i]!.text.startsWith("/**") || MODIFIERS_TO_SKIP.has(ts[i]!.text))) i++;
      // keep leading docs, drop the modifiers
      return [...ts.slice(0, i).filter((t) => t.text.startsWith("/**")), ...ts.slice(i)];
    };
    a = strip(a);
    b = strip(b);
  }
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    if (x && y && x.text === y.text) continue;
    if (x && y && x.ident && y.ident && renames.get(y.text)?.has(x.text)) continue;
    return { base: x?.text ?? "<end>", edited: y?.text ?? "<end>" };
  }
  return null;
}

export function sameModuloRenames(baseText: string, editedText: string, path: string, renames: RenameMap, opts?: CompareOptions): boolean {
  return firstDifference(baseText, editedText, path, renames, opts) === null;
}
