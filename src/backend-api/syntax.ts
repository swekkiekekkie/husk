/**
 * The syntax frontend of a backend (06 §7, 06a): everything husk needs to read files of one
 * language and its outlines. Parse-only, deterministic, never executes project code.
 *
 * It returns the outline model of `model.ts` for now; the node model of 06a §syntax (bindings,
 * spaces, `allows`) replaces it when a second language needs it.
 */
import type { Diagnostic, Item, Loc, SourceOrigin } from "./model.ts";

/** Half-open range of UTF-16 offsets into exactly the text that was handed over. */
export interface Span {
  start: number;
  end: number;
}

export interface RenderOptions {
  /** Initializers longer than this (or multi-line) are elided. */
  maxInitChars: number;
  /** Top-level statements longer than this (or multi-line) are elided. */
  maxStmtChars: number;
}

export interface RenderedItem {
  doc: string | null;
  text: string;
  origin: SourceOrigin;
}

export interface Token {
  text: string;
  ident: boolean;
}

/** An outline is the source with ranges replaced. Nothing is ever pretty-printed. */
export interface RenderedFile {
  items: RenderedItem[];
  /** Read-only lines under the header, e.g. re-exports. */
  wiring: string[];
}

export interface SyntaxFrontend {
  /** Changes whenever `render` output could change for the same input; part of the section hash. */
  fingerprint(options: RenderOptions): string;
  render(path: string, text: string, options: RenderOptions): RenderedFile;
  /**
   * Strings, comments and other text where `[was x]` and `…` are not husk's: the core finds
   * markers and placeholders everywhere else. Must tolerate both, so this is a lexer.
   */
  opaqueSpans(path: string, text: string): Span[];
  /** One UTF-16 unit that keeps the text parseable where a `…` stood. */
  standIn(path: string, text: string, offset: number): string;
  /** The items of one outline section's body (pre-pass included), located through `at`. */
  parse(path: string, body: string, at: (offset: number) => Loc): { items: Item[]; diagnostics: Diagnostic[] };
  /** The tokens that carry meaning, comments included; what it leaves out is formatting (06 §6.1). */
  tokenize(path: string, text: string): Token[];
}
