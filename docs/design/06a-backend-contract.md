# 06a — Backend contract

Status: **draft for review**. Reference for `06-multi-language-architecture.md`, which has the reasoning. These are design interfaces: nothing under `src/` implements them yet.

The blocks below type-check together under `tsc --strict --exactOptionalPropertyTypes` (TypeScript 6.0.3), each saved under the file name in its heading.

Rules that the types can't express:

- Every offset is in UTF-16 units of exactly the text that was handed over.
- A backend never writes, and never reads the disk during a session except through its snapshot and declared dependency locations.
- Results are deterministic: same input, same output, same order.
- Failing is always allowed and guessing never is. An engine that isn't sure returns a problem.

## `geometry.ts`

```ts
/** Repo-relative POSIX path. Only the core creates these, after checking containment. */
export type RepoPath = string & { readonly __repoPath: unique symbol };
/** Half-open range of UTF-16 offsets into exactly the text that was handed over. */
export interface Span { start: number; end: number }
export interface FileSpan extends Span { file: RepoPath }
export interface SourceText { path: RepoPath; language: LanguageId; text: string }
export type LanguageId = string; // "ts", "tsx", "python", "cpp", …
export interface Problem {
  severity: "error" | "warning" | "info";
  /** The core's codes are bare ("name-conflict"); a backend's are prefixed ("python/global-statement"). */
  code: string;
  message: string;
  fix?: string;
  at?: FileSpan;
}
```

## `backend.ts`

```ts
import type { LanguageId } from "./geometry.ts";
import type { SyntaxFrontend } from "./syntax.ts";
import type { SemanticEngine } from "./semantics.ts";

export interface Backend {
  readonly id: string; // "typescript", "python", "cfamily"
  readonly languages: readonly Language[];
  /** JSON Schema of this backend's block in husk.config.json. */
  readonly options: object;
  readonly syntax: SyntaxFrontend;
  /** Absent for a backend that can only read and edit docs (level L0). */
  readonly semantics?: SemanticEngine;
}

export interface Language {
  id: LanguageId;
  displayName: string;
  include: readonly string[];
  exclude: readonly string[];
  /** Introduces the `@file` header and other husk lines: "//", "#". */
  lineComment: string;
}
```

## `syntax.ts`

```ts
import type { Problem, SourceText, Span } from "./geometry.ts";

/** Parse-only: no toolchain, no dependency resolution, never executes project code. Same bytes in, same result on every machine. */
export interface SyntaxFrontend {
  /** Changes whenever `render` output could change for the same input. */
  fingerprint(options: unknown): string;
  render(files: readonly SourceText[], options: unknown): Promise<RenderedFile[]>;
  /** Strings and comments. Must tolerate raw `[was x]` and `…`, so this is the language's lexer. */
  opaqueSpans(texts: readonly SourceText[]): Promise<Span[][]>;
  /** One UTF-16 unit that keeps the text parseable where a `…` stood. */
  standIn(text: string, offset: number): string;
  /** Takes real source and cleaned outline text alike. */
  parse(texts: readonly SourceText[]): Promise<ParsedFile[]>;
  /** Where a doc comment goes and how it is written: above, or as the first statement of the body. */
  placeDoc(file: SourceText, node: SyntaxNode, doc: string | null): TextReplace[];
}

export interface TextReplace { at: Span; text: string }

/** An outline is the source with ranges replaced. Nothing is ever pretty-printed. */
export interface RenderedFile {
  items: { source: Span; shown: Span[]; replace: TextReplace[] }[];
  /** Read-only lines under the header, e.g. re-exports. */
  wiring: string[];
  problems: Problem[];
}

export interface ParsedFile {
  nodes: SyntaxNode[];
  tokens: Token[];
  /** Imports, includes, package and export lists: where `replace` may remove text. */
  wiring: Span[];
  problems: Problem[];
}

/**
 * The code tokens that carry meaning, plus comments. What a backend leaves out is, by definition,
 * formatting. Python emits indent and dedent tokens and keeps the comma of `(1,)`.
 */
export interface Token { span: Span; key: string; role: "code" | "name" | "comment" | "layout" }

export type EditKind = "rename" | "move" | "reorder" | "doc" | "visibility";

export interface SyntaxNode {
  /** For display and filtering only. The core never branches on it. */
  category: "callable" | "type" | "value" | "namespace" | "statement" | "other";
  /** The language's own word: "impl", "dataclass", "typedef". */
  native: string;
  /** Everything that travels with the node: docs, decorators, attached comments. */
  extent: Span;
  /** None for statements and impl blocks, several for `const a = 1, b = 2`. */
  bindings: Binding[];
  /** For nodes declared outside their container: a Go receiver, an `A::` qualifier. */
  owner?: string[];
  docs: DocBlock[];
  signatures: { params: Param[] }[];
  visibility?: { value: string; marks: Span[] };
  children: SyntaxNode[];
  /** What the language allows here, independent of what the engine can do. */
  allows: readonly EditKind[];
  /** Why something isn't allowed. Quoted in the refusal. */
  restriction?: string;
}

export interface Binding {
  name: string;
  at: Span;
  /** Names in different spaces don't collide: "value", "type", "static". */
  space: string;
}

export interface Param {
  name: string;
  at: Span;
  /** Can callers use the name? Python keyword arguments, C# named arguments, Swift labels. */
  nameIsApi: boolean;
  /** A name for callers that differs from the local one (Swift). */
  label?: { name: string; at: Span };
}

export interface DocBlock {
  at: Span;
  text: string;
  /** Names the doc mentions as references. Prose is never included. */
  refs: { at: Span; name: string; role: "param" | "symbol" }[];
}
```

## `changes.ts`

```ts
import type { FileSpan, Problem, RepoPath } from "./geometry.ts";

export type Phase = "paths" | "rename" | "relocate" | "visibility";

/** In the coordinates of the current snapshot. Backends never look a declaration up by name. */
export type Intent =
  | { id: string; do: "rename-path"; from: RepoPath; to: RepoPath }
  | { id: string; do: "rename"; name: FileSpan; to: string }
  | { id: string; do: "relocate"; extent: FileSpan; names: FileSpan[]; to: RepoPath; after?: FileSpan }
  | { id: string; do: "visibility"; extent: FileSpan; value: string };

export type Target =
  | { to: "declaration"; name: FileSpan }
  | { to: "file"; file: RepoPath }
  | { to: "external"; id: string }
  | { to: "unknown"; reason: string };

export type Change =
  /** The same occurrence under another spelling: it must still bind to the same entity. */
  | { do: "respell"; at: FileSpan; text: string; intent: string }
  /** New wiring. `binds` states what the names in the new text refer to; the core checks it. */
  | { do: "replace"; at: FileSpan; text: string; intent: string; binds?: { offset: number; target: Target }[] }
  /** The core does the cut and paste, so moved code is verbatim by construction. */
  | { do: "transfer"; from: FileSpan; to: { file: RepoPath; offset: number }; inner: Change[]; lead?: string; trail?: string; intent: string }
  | { do: "create"; file: RepoPath; text: string; intent: string }
  | { do: "move-path"; from: RepoPath; to: RepoPath; intent: string };

export interface ChangeSet {
  changes: Change[];
  problems: Problem[];
  /** Likely references nobody can verify: strings, reflection, pickles. Reported, never edited. */
  residual: { at?: FileSpan; message: string }[];
}
```

## `semantics.ts`

```ts
import type { FileSpan, Problem, RepoPath, SourceText } from "./geometry.ts";
import type { EditKind } from "./syntax.ts";
import type { ChangeSet, Intent, Phase, Target } from "./changes.ts";

/**
 * What analysis may do. parse: read files. resolve: also read configuration and installed
 * dependencies, executing nothing. execute: runs project code (CMake configure, build.rs, Gradle).
 */
export type Trust = "parse" | "resolve" | "execute";

export interface SemanticEngine {
  readonly supports: readonly EditKind[];
  discover(view: ProjectView, options: unknown): Promise<Discovery>;
  open(snapshot: Snapshot, project: Project, trust: Trust): Promise<Session>;
}

/** Read-only, and confined to the root plus declared dependency locations. */
export interface ProjectView {
  glob(pattern: string): Promise<RepoPath[]>;
  read(path: RepoPath): Promise<string | null>;
}

/** Immutable. The core makes a new one after each phase. */
export interface Snapshot {
  readonly id: string;
  read(path: RepoPath): Promise<SourceText | null>;
  files(): readonly RepoPath[];
}

export interface Discovery { projects: Project[]; problems: Problem[] }

export interface Project {
  id: string;
  root: RepoPath;
  /** One file may be in several contexts: tsconfigs, build variants, platforms, cfg sets. */
  contexts: { id: string; files: RepoPath[] }[];
  /** Files other than source that couple the sources. */
  artifacts: { file: RepoPath; format: string; access: "read-write" | "read-only" | "opaque" }[];
  needs: Trust;
}

export interface Session {
  /** What this session can't see. A gap that could hold references to an edited symbol is an error. */
  coverage(): Promise<{ gaps: { files: RepoPath[]; reason: string; remedy: string }[] }>;
  /** What the batch implies (propagated parameters, file follows class), or why it's impossible. */
  derive(batch: readonly Intent[]): Promise<{ implied: { intent: Intent; because: string }[]; problems: Problem[] }>;
  /** All intents of a phase against one snapshot, so swaps, chains and co-moves work. */
  change(phase: Phase, batch: readonly Intent[]): Promise<ChangeSet>;
  advance(snapshot: Snapshot): Promise<void>;
  /** Files whose meaning can depend on these. */
  affected(files: readonly RepoPath[]): Promise<RepoPath[]>;
  /** Every name and path occurrence, with what it resolves to in each context. */
  occurrences(files: readonly RepoPath[]): Promise<Occurrence[]>;
  order(files: readonly RepoPath[]): Promise<OrderFacts>;
  /** For --verify: the language's own checker, where there is one. */
  check?(files: readonly RepoPath[]): Promise<Problem[]>;
  close(): Promise<void>;
}

export interface Occurrence {
  at: FileSpan;
  /** `at` plus its qualifier (`ns.f`): the most a `replace` of this occurrence may remove. */
  extent: FileSpan;
  context: string;
  targets: Target[];
}

export interface OrderFacts {
  /** `user` breaks if `provider` comes later. Not emitted where order is irrelevant. */
  needs: { user: FileSpan; provider: FileSpan; via?: string }[];
  /**
   * Effects in a domain run by ascending `sequence`; null means the order is unspecified.
   * A domain is a module in JS and Python, a class in Java, a package in Go, a program in C++.
   */
  effects: { at: FileSpan; domain: string; sequence: number | null }[];
  loads: { from: RepoPath; to: RepoPath }[];
  /** What a new cycle in `loads` means in this language. */
  cycles: "allowed" | "risk" | "error";
}
```

## `buildsystem.ts`

```ts
import type { Problem, RepoPath } from "./geometry.ts";
import type { Project, ProjectView, Trust } from "./semantics.ts";
import type { Change } from "./changes.ts";

/** A port inside backends that need it (C++, Java, Rust, C#). The core doesn't call it. */
export interface BuildSystem<Graph> {
  readonly id: string; // "cmake", "bazel", "meson", "maven"
  detect(view: ProjectView): Promise<RepoPath[]>;
  readonly needs: Trust;
  load(view: ProjectView, manifests: readonly RepoPath[]): Promise<{ graph: Graph; projects: Project[]; problems: Problem[] }>;
  plan(graph: Graph, change: BuildChange): Promise<BuildResult>;
}

export type BuildChange =
  | { do: "add-file"; file: RepoPath; like: RepoPath }
  | { do: "move-file"; from: RepoPath; to: RepoPath }
  | { do: "add-dependency"; from: string; to: string };

export type BuildResult =
  | { status: "unneeded" } // e.g. the manifest globs
  | { status: "edit"; changes: Change[] }
  | { status: "manual"; why: string; steps: string[] }; // programmatic manifests: refuse, never guess
```
