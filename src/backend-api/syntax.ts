import type { SourceOrigin } from "./model.ts";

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
