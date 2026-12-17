/**
 * The husk model: a pure-data view of one or more source files' top-level structure.
 * No TypeScript compiler objects live in here, so models can be built, compared and
 * serialized freely (see docs/02-technical-design.md §2).
 */

export type ItemKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "variable"
  | "namespace"
  | "export-default" // `export default <expr>;` / `export = <expr>;`
  | "export-list" // a local `export { a as b }` list that could not be folded into declarations
  | "stmt"; // any other top-level statement (pinned, see design §6.3)

export type ExportKind = "no" | "named" | "default";

export interface Param {
  /** Identifier name, or the binding-pattern text for destructured parameters. */
  name: string;
  /** `[was X]` marker attached to the parameter name, if any (edited outlines only). */
  was?: string;
}

export type MemberKind =
  | "property"
  | "method"
  | "getter"
  | "setter"
  | "constructor"
  | "call-signature"
  | "construct-signature"
  | "index-signature"
  | "static-block"
  | "enum-member";

/** A position in an outline file (1-based), for diagnostics. */
export interface Loc {
  file: string;
  line: number;
  col: number;
}

export interface Member {
  /** Node id (base models only). */
  id?: NodeId;
  kind: MemberKind;
  /** Member name as written (identifier, `#private`, quoted string, number); "" when nameless. */
  name: string;
  static: boolean;
  doc: string | null;
  /** One parameter list per signature (overloads produce several). */
  params: Param[][];
  /** Outline text of the member (all its signatures), without its own doc comment. */
  text: string;
  /**
   * Comments that move with the member: directly above it (apart from its doc) and on its last
   * line, normalized and joined by "\n\0".
   */
  comments?: string;
  was?: string;
  loc?: Loc;
}

/** Location of an item in its real source file (base models only). */
export interface SourceOrigin {
  /** Start of the item including its doc comment. */
  start: number;
  /** End of the item (exclusive). For overloaded functions this includes the hidden implementation. */
  end: number;
}

export interface Item {
  /** Node id (base models only): how plans name this item. */
  id?: NodeId;
  kind: ItemKind;
  /** Bound names. Several for `const a = 1, b = 2`; [] for statements and export lists. */
  names: string[];
  exported: ExportKind;
  /** The attached JSDoc comment, verbatim, or null. */
  doc: string | null;
  /**
   * The item's outline text (without its doc comment and without `[was]` markers),
   * exactly as it appears in the outline.
   */
  text: string;
  /** One parameter list per signature, for function-like items. */
  params: Param[][];
  members: Member[];
  /** `[was X]` markers on declared names: new name → old reference (edited outlines only). */
  was?: Record<string, string>;
  /**
   * For containers (class, interface, enum, object type alias): the item text with every member
   * (and member doc) cut out, so the container itself can be compared independently of member order.
   */
  shell?: string;
  origin?: SourceOrigin;
  loc?: Loc;
}

export interface Section {
  /** Repo-relative POSIX path of the source file. */
  path: string;
  /** Short content hash of the source file at outlining time; null for a new file. */
  hash: string | null;
  /** Hash of the section's text as husk printed it (outline format v2); absent in v1 outlines. */
  bodyHash?: string;
  /** Whether the section is exactly as husk printed it, by its body hash (outline v2 only). */
  untouched?: boolean;
  /** `[was <oldPath>]` on the section header. */
  wasPath?: string;
  /**
   * Why husk can't outline this file, if it can't (06 §4): the section is then a header and a
   * read-only `// @unreadable` line, and can't be edited.
   */
  problem?: string;
  /** Read-only summary of re-exports (`export … from`), one entry per statement, normalized. */
  reexports: string[];
  items: Item[];
  loc?: Loc;
}

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  /** Where: an outline file (with line/col, 1-based) or a source file. */
  file?: string;
  line?: number;
  col?: number;
  /** A concrete instruction for how to fix it, written for LLMs and humans alike. */
  fix?: string;
}

/** `src/a.ts#3f9c1a7e:2` (the third item), `src/a.ts#3f9c1a7e:2.1` (its second member). */
export type NodeId = string;
