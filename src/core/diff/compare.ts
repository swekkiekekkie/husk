/**
 * Token-level comparison of outline code, modulo renames (design §5.2, 06 §6.1).
 *
 * What this leaves out is, by definition, formatting: whitespace, and a comma right before a
 * closing bracket. Comments are tokens, compared exactly apart from trailing whitespace and
 * uniform indentation, so an edit to one is never silently lost (F15).
 */
import { frontendFor } from "../project/registry.ts";
import type { Token } from "../../backend-api/syntax.ts";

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
  const tokenize = (text: string) => frontendFor(path).tokenize(path, text);
  let a = tokenize(baseText);
  let b = tokenize(editedText);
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
