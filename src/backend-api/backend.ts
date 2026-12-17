/**
 * A backend (06 §3): one family of languages whose files can refer to each other's symbols, with
 * its syntax frontend. Backends are modules of this codebase, listed in `src/backends/index.ts`;
 * there is no plugin loading.
 */
import type { SyntaxFrontend } from "./syntax.ts";

export interface Language {
  /** "ts", "tsx", "python", … */
  id: string;
  displayName: string;
  /** File extensions it owns, with the dot. Each extension has exactly one owner. */
  extensions: readonly string[];
  /** Introduces the `@file` header and husk's other lines: "//", "#". */
  lineComment: string;
}

export interface Backend {
  /** "typescript", "python": the key of its block under `languages` in husk.config.json. */
  readonly id: string;
  readonly languages: readonly Language[];
  readonly syntax: SyntaxFrontend;
}
