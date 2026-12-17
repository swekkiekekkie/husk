/**
 * Outline pre-pass (design §3.3, 06 §4): finds `[was X]` markers and `…` elision placeholders,
 * once, for every language, and blanks them out with same-length stand-ins so the language's
 * parser can read the result with every offset unchanged.
 *
 * Markers and placeholders are reserved outline syntax: they are husk's wherever the frontend's
 * lexer doesn't report text of its own (strings, comments, template text, regular expressions).
 */
import type { Diagnostic } from "../../backend-api/model.ts";
import type { Span } from "../../backend-api/syntax.ts";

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
const NAME_CHAR = /[\p{ID_Continue}$\u200c\u200d]/u;

/** What the pre-pass needs from the language: its lexer (06a `SyntaxFrontend`). */
export interface Lexer {
  opaqueSpans(text: string): Span[];
  standIn(text: string, offset: number): string;
}

export function prepass(text: string, lexer: Lexer): PrepassResult {
  const opaque = lexer.opaqueSpans(text).sort((a, b) => a.start - b.start);
  const chars = text.split("");
  const markers: Marker[] = [];
  const elisions: number[] = [];
  const diagnostics: PrepassResult["diagnostics"] = [];
  let o = 0;
  const isOpaque = (i: number) => {
    while (o < opaque.length && opaque[o]!.end <= i) o++;
    return o < opaque.length && opaque[o]!.start <= i;
  };
  /** Where the name ends that a marker at `i` would follow: past whitespace and opaque text, back to a word that isn't a number. */
  const nameEndBefore = (i: number): number | undefined => {
    let k = i - 1;
    for (;;) {
      while (k >= 0 && /\s/.test(text[k]!)) k--;
      const span = opaque.find((sp) => sp.start <= k && k < sp.end);
      if (!span) break;
      k = span.start - 1;
    }
    if (k < 0 || !NAME_CHAR.test(text[k]!)) return undefined;
    let first = k;
    while (first > 0 && NAME_CHAR.test(text[first - 1]!)) first--;
    return /\d/.test(text[first]!) ? undefined : k + 1;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ((c !== "[" && c !== ELLIPSIS) || isOpaque(i)) continue;
    if (c === ELLIPSIS) {
      chars[i] = lexer.standIn(text, i);
      elisions.push(i);
      continue;
    }
    const identEnd = nameEndBefore(i);
    if (identEnd === undefined) continue;
    const rest = text.slice(i, i + 512);
    const m = MARKER_RE.exec(rest);
    if (m) {
      const end = i + m[0].length;
      markers.push({ identEnd, start: identEnd, end, old: m[1]! });
      for (let k = identEnd; k < end; k++) chars[k] = " ";
      i = end - 1;
    } else if (MARKER_START_RE.test(rest)) {
      diagnostics.push({
        severity: "error",
        code: "malformed-was",
        message: "malformed [was …] marker",
        fix: "write it as `newName[was oldName]` (or `newName[was path/to/file.ts:oldName]`)",
        offset: i,
      });
    }
  }

  return { cleaned: chars.join(""), markers, elisions, diagnostics };
}
