/** The TypeScript syntax frontend (06 §7): the TypeScript compiler's parser and scanner, pinned. */
import type { SyntaxFrontend } from "../../../backend-api/syntax.ts";
import { parseSectionBody } from "./extract.ts";
import { opaqueSpans, standIn } from "./lexer.ts";
import { fingerprint, renderSource } from "./render.ts";
import { tokenize } from "./tokens.ts";

export const syntax: SyntaxFrontend = {
  fingerprint,
  render(path, text, options) {
    const r = renderSource(path, text, options);
    return { items: r.items, wiring: r.reexports };
  },
  opaqueSpans,
  standIn,
  parse: parseSectionBody,
  tokenize: (path, text) => tokenize(text, path),
};
