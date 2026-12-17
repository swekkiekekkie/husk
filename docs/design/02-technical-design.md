# 02 — Technical design: husk

Status: **draft for review**.

> This is the v1 (TypeScript/JavaScript) design. The proposed generalization to other languages is in `06-multi-language-architecture.md` (draft, 2026-12-17). Its §12 says what happens to each decision below. Note that §2.2 of `01-ideation.md` and §3.3 here claim `[was X]` can never be valid code: that holds for TypeScript, not for every language.

Inputs:
- `00-brief.md`, including the owner decisions;
- `01-ideation.md`.

Items marked **⚑ SPIKE** must be confirmed with a small experiment before implementation depends on them.

---

## 0. Decisions this design rests on

| # | Decision |
|---|---|
| D1 | Node ≥ 22 + TypeScript (needs `fs.glob`; Node 20 is end-of-life). Package manager **pnpm**; `npm i -g husk` keeps working for users. Tests: **Vitest**. |
| D2 | The outline contains **all top-level declarations**, exported or not. |
| D3 | Two outline modes: `committed` (in git, kept fresh by a hook/CI check) and `ephemeral` (gitignored, regenerated on demand). Nothing in between. |
| D4 | Imports are **not** in the outline. husk owns imports and re-export wiring. |
| D5 | Deletion and creation of symbols are **not supported in v1**. A vanished symbol is an error, never a delete. |
| D6 | Evaluation order is governed by an explicit **safety model** (§6), with configurable strictness. Moving top-level statements is deferred. |
| D7 | Renames propagate: interface/abstract parameter renames go to implementations; signature ↔ JSDoc `@param` stay consistent (§5.6). |
| D8 | Name: **husk**. Outline file extension: **`.husk`**. |
| D9 | Semantic work uses the **TypeScript language service** (JS API, pinned to `typescript@6.0.3`, because TS 7 has no language service in its JS API; see spike S3), behind an engine interface so the TS 7 native API can be added later. |

---

## 1. Architecture

```
                   ┌─────────────────────────────── edits (LLM / human / husk mv …) ───┐
                   │                                                                    ▼
 source ─▶ [scan] ─▶ [extract] ─▶ Model ─▶ [print] ─▶ .husk files ─▶ [parse] ─▶ Model′
                                    │                                                  │
                                    └────────────────────▶ [diff] ◀────────────────────┘
                                                             │
                                                           Plan  ──▶ [check: safety + consistency]
                                                             │
                                                         [apply: TS LS on in-memory overlay]
                                                             │
                                               [verify] ─▶ write to disk ─▶ re-outline
```

### Modules

Everything lives in a single package for now, with strict module boundaries. When the LSP or TUI arrive, the package is split into `@husk/core` plus the frontends.

| Module | Responsibility | Depends on |
|---|---|---|
| `config` | Loads `husk.config.{json,ts}`, applies defaults, resolves globs and tsconfig. | — |
| `scan` | Lists source files from config/tsconfig. Content hashes. | config |
| `model` | Pure data types: `FileSection`, `Item`, `Decl`, `Member`, `Param`, `Doc`. No TS objects inside. | — |
| `extract` | Source file → `FileSection` (parse-only, `ts.createSourceFile`). | model |
| `print` | `FileSection[]` → `.husk` text. Deterministic. Layout policy. | model, config |
| `parse` | `.husk` text → `FileSection[]` plus marker info (`was`) and errors with positions. | model |
| `diff` | `(base: Model, edited: Model)` → `Plan \| Diagnostics`. Symbol matching. | model |
| `plan` | Plan types; JSON and text (de)serialization. | model |
| `check` | Static validation of a plan: ordering safety (§6), consistency (§5.6), name conflicts. | model, engine |
| `engine` | Interface plus `engine-ts` implementation: language-service host over an in-memory overlay; rename, move, file-rename, reorder, doc edit. | typescript |
| `apply` | Orchestrates the op phases against the engine. Collects edits. Atomic write. | engine, plan |
| `verify` | Optional before/after diagnostics, residual-reference scan. | engine |
| `cli` | Commands, output formats (human text / `--json`), exit codes. | everything |

**Design rule:** `extract`, `print`, `parse` and `diff` never load a TS *Program*. They only parse. That keeps `husk outline` and `husk plan` fast enough for git hooks and editor keystrokes (the future LSP). Only `check` (partly), `apply` and `verify` build a Program.

---

## 2. The model

```ts
type FileSection = {
  path: string;              // repo-relative, posix
  hash: string;              // first 8 hex of sha256(source text); "" for new files
  items: Item[];             // in source order
  reexports: ReexportInfo[]; // read-only summary, see §3.4
};

type Item = Decl | Stmt;

type Decl = {
  kind: "function" | "class" | "interface" | "type" | "enum" | "const" | "let" | "var"
      | "namespace" | "declare";
  name: string;              // binding name; "default" for anonymous default exports
  exported: "no" | "named" | "default";
  doc?: Doc;                 // the attached doc comment (raw text + parsed @param tags)
  header: string;            // printed signature text, names included
  overloads?: Signature[];   // for functions with overload signatures
  params?: Param[];          // for function-likes
  members?: Member[];        // class/interface/enum/object-type members
  initializer?: { text: string; elided: boolean };
  evalClass: "inert" | "lazy" | "effectful";   // §6
  evalDeps: string[];        // names referenced at module-evaluation time, §6
  origin?: SourceRef;        // only on base models: file + full range (incl. leading trivia)
};

type Stmt = { kind: "stmt"; text: string; elided: boolean; evalDeps: string[]; origin?: SourceRef };
```

Members and params follow the same pattern: name, optional doc, header text, and children.

Multi-binding declarations like `export const a = 1, b = 2;` are a single `Decl` group in v1. Its names can be renamed but not split. Splitting is an error with a hint ("split it in the source first").

---

## 3. Outline format specification

### 3.1 File-level structure

```ts
// husk outline v1 — edit freely; apply with `husk apply`. Imports are managed by husk.

// @file src/user/service.ts #3f9c1a7e
/** Loads a user by id. */
export async function getUser(db: Db, id: string): Promise<User> {…}
…

// @file src/user/types.ts #a01b22c9
export interface User { id: string; email: string }
```

- One banner line per `.husk` file. It's ignored on parse.
- `// @file <path> #<hash>` opens a section. Optionally `[was <oldPath>]` after the path.
  - A section with no hash is a **new file**. Moves into it are allowed; it can't be empty.
  - A base section missing from the edited outline is a **vanished file**, which is an error (D5).
- Inside a section, the content is TypeScript syntax with three extensions:
  1. `[was X]` after a declaration name, member name or parameter name. `X` is an identifier, or `path:identifier` for the qualified form.
  2. `…` (U+2026) as the elision placeholder, in `{…}`, `[…]`, `(…)` or bare `…`.
  3. `// @reexports …` read-only lines (§3.4).
- **Imports are never printed.** Import lines found in an edited outline produce a warning and are ignored.

### 3.2 Printing rules

| Source construct | Printed as |
|---|---|
| `function f(a: A): R { body }` | `function f(a: A): R {…}` |
| Overloads + implementation | Every overload signature; the implementation is hidden. |
| `class C extends B implements I { … }` | Header kept. Members: fields with type and elided initializer; methods/accessors with signature `{…}`; constructor with parameter properties kept. Static blocks → `static {…}`. Decorators kept (they're eval-time relevant). |
| `interface`, `type`, `enum` | Verbatim. Optional limit `maxTypeLines` (default ∞; beyond it, the body becomes `{…}`. Elided types can't have members renamed). |
| `const x = <init>` | Initializer verbatim if it's on one line and `≤ maxInitChars` (default 60). Otherwise elided by shape: `{…}`, `[…]`, arrow function `(params) => {…}` (params kept, so they're renamable), call `name(…)`, else `…`. Explicit type annotations are always kept. |
| `export { a, b as c }` (local export list) | Folded into the declarations as `export` modifiers. If an alias differs from the local name: `export { b as c }` is printed as a separate pinned line. On apply, the source's export style is preserved. |
| `export default <expr>` | `export default …;` as a pinned `Stmt` (if it's an identifier: `export default name;`). |
| Other top-level statements | `/* stmt */ <first line, truncated>…;` pinned item. |
| `declare module "x" { … }` / `declare global` | Kept with body elided `{…}`. Not editable in v1. |
| Doc comments | `/** … */` blocks attached to a declaration or member are printed verbatim, re-indented. With `docs: "jsdoc+line"`, `//` comment runs directly above are also included. |
| JSX/TSX | Nothing special. Components are functions/consts. `ScriptKind` is chosen from the extension. |

The printer is **deterministic**: same source, same bytes. Without that, the stale check and diffs are noisy.

### 3.3 Parsing an edited outline

1. **Marker pre-pass.** Use `ts.createScanner` (which skips strings, comments and templates correctly). Scan for `Identifier`, `[`, `Identifier("was")`, then raw text up to `]`.
   - Record `{ pos, newName, oldRef }`.
   - Overwrite the marker span with spaces, so positions are unchanged.
   - As shown in `01 §2.2`, this pattern is never valid TS, so there are no false positives.
2. **Elision pre-pass.** Replace each `…` (a single UTF-16 unit) with a parseable stand-in of equal length:
   - a space when it's inside a `{}`, `[]` or `()` pair;
   - `0` otherwise.

   Record the elided positions.
3. **Section split** on `// @file` lines.
4. **Parse** each section with `ts.createSourceFile(…, ScriptKind.TSX if the path is .tsx/.jsx else TS)`.
   - Parse diagnostics are mapped back to `.husk` line/column and reported. The LLM gets `file.husk:12:5 error …`.
5. **Run `extract`** on the parsed tree. It's the same code as for real sources, which guarantees symmetry. Then attach the `was` markers by position.

### 3.4 Re-exports

Barrels (`export * from "./a"`, `export { x } from "./b"`) are wiring, so husk owns them (D4). But they define a module's public API, so the outline shows them **read-only**:

```ts
// @reexports * from ./a; { x, y as z } from ./b
```

- Editing such a line is an error ("re-exports are managed by husk").
- Moves rewrite them automatically.

---

## 4. Workflow & state

### 4.1 Modes (D3)

| | `committed` | `ephemeral` |
|---|---|---|
| Outline dir | `outlineDir` (default `husk/`), tracked by git | `.husk/` (gitignored; `husk init` adds the entry) |
| Freshness | `husk outline --check` in pre-commit and CI fails when stale | regenerated on demand |
| After `apply` | outlines regenerated, so they're part of the same commit | regenerated |

**Base derivation is stateless.** `plan` and `apply` always rebuild the base model from the current source and diff it against the outline on disk.

**Hash rule:** for each section whose hash ≠ the current source hash, the section is **stale**. Edits in a stale section are refused, with: "src/a.ts changed since outlining; run `husk outline` (your edits in this section will be lost) or reapply them." 3-way merge is future work.

**Clobber protection:** `husk outline` refuses to overwrite a `.husk` file that has pending edits, i.e. a non-empty diff, unless `--force` is passed. The same goes for the git hook. A half-finished refactor can't be lost.

> **Updated in M2:** instead of refusing, `husk outline` keeps sections with pending edits verbatim and refreshes all other sections. It only refuses when an outline file is unreadable. See `04-progress.md` for why: refusing deadlocks with stale-section errors.

### 4.2 Layout (from `01 §2.5`)

```
layout: "per-file" | "per-dir" | "packed" | "single"
packed: { maxSectionsPerFile: 30, maxLinesPerFile: 400, soloAboveLines: 150 }
```

- The mapping from section to `.husk` file is a pure function of layout and source tree.
- **File names say what an outline covers** (owner's idea, added after M4):
  - `outline.husk`: everything (`single`);
  - `src/user/service.ts.husk`: one source file;
  - `src/user.dir.husk`: a whole directory, with `src/user.1.dir.husk`, `src/user.2.dir.husk`, … when `packed` splits it; the project root is `_root.dir.husk`.
- When parsing, all `.husk` files are concatenated into one model. Which file a section sits in doesn't matter.
- Sections can be cut and pasted between `.husk` files freely.

---

## 5. Diff: from edited outline to plan

### 5.1 Matching top-level declarations

The input is the base declarations `B` and the edited declarations `E`. Each `b ∈ B` can be claimed once.

1. **`was` claims.**
   - Each `e` with `was X` claims the base symbol named `X`, looked up in this order:
     1. qualified `path:X`, if the qualified form is used;
     2. the same `@file` (following file renames);
     3. the unique `X` across all of `B`.

     If none applies: error `ambiguous-was`, with a hint listing the qualified candidates.
   - An `e` claiming a `b` already claimed → error `duplicate-claim`.
2. **Exact claims.** `e` with no `was` claims the unclaimed `b` with the same `(file, name)`.
3. **Move claims.** `e` still unclaimed claims the unclaimed `b` with the same name, if that `b` is unique. Two candidates → `ambiguous-move` (hint: use `[was path:name]`).
4. **Leftovers.**
   - An unclaimed `e` is a **new symbol**: error `create-unsupported`.
   - An unclaimed `b` is a **vanished symbol**: error `delete-unsupported`. The message suggests a likely cause: "if the outline was truncated, restore the section".

Example: `foo` exists in both `a.ts` and `b.ts`, and an LLM moves `a.ts:foo` into `c.ts` with no qualifier. Step 2 matches `b.ts:foo`. Step 3 finds that only `a.ts:foo` is left, so it's a unique move. The qualifier is only needed when the ambiguity is real.

### 5.2 Comparing a matched pair → ops

| Difference | Op |
|---|---|
| name | `rename(symbol, newName)` |
| section file | `move(symbol, toFile)` |
| relative position within the destination section | part of `reorder(file, order[])`, computed per file after moves |
| doc text | `doc(symbol, newText)` |
| `exported` changed | `setExport(symbol, kind)`. Allowed when un-exporting a symbol that has no external importers; otherwise an error with the importer list. |
| members | recursive matching, §5.3 |
| params | positional, §5.4 |
| anything else (types, initializer, modifiers, heritage) | error `unsupported-edit`, showing the base vs edited normalized text |

**Normalization for the "anything else" check:** print both nodes with:
- every name that's covered by an op replaced by its base name;
- docs stripped;
- elided initializers replaced by a token.

Then compare whitespace-insensitively.

### 5.3 Members

Class, interface, enum and type-literal members are matched like top-level declarations, except that the scope is the parent:

- a rename needs `was`;
- a changed position is a member reorder (`reorderMembers`);
- moving a member to another parent is an error in v1.

Rename semantics come from TS `findRenameLocations` at the member, so a property rename reaches every usage the checker can see. For untyped JS, ops are marked `confidence: "best-effort"` and the plan says so.

### 5.4 Parameters

- Parameters are matched **by index** within each signature, including each overload separately.
- A changed name at the same index means rename.
- An optional `[was]` is checked against the base name. A mismatch is error `was-mismatch`.
- A different parameter count, or a reorder detected through `was` markers, is error `signature-change-unsupported`.
- Destructured parameters: renaming a binding *key* is a property rename on the parameter's type. It needs `was` and gives a warning. Renaming only the local alias (`{ a: x }` → `{ a: y }`) is local.

### 5.5 Files

`// @file new.ts [was old.ts]` produces `renameFile(old, new)`. It runs first in apply, and all symbol ops then refer to the post-rename paths.

### 5.6 Consistency service (D7)

`check` resolves related edits and closes over the obvious intent:

| Situation | Result |
|---|---|
| Parameter renamed in the signature; the `@param` tag is unchanged | The tag is renamed too (info) |
| `@param` tag renamed; the signature is unchanged | The parameter is renamed too (info) |
| Both changed, to the same name | OK |
| Both changed, to different names | error `inconsistent-intent` |
| Interface/abstract method or function-type parameter renamed | Propagated to every implementation (`getImplementationAtPosition`) whose parameter at that index has the *old* name. Implementations that already used a different name are skipped and listed. |
| Overload parameter renamed | Applied to that overload only, plus the hidden implementation's parameter at that index if it had the same old name and **every** overload now agrees. Otherwise the implementation is left alone. |
| `{@link oldName}` / `@see oldName` in any doc comment | Rewritten by the rename (TS rename covers JSDoc links; **⚑ SPIKE S1** confirms it) |

The pattern generalizes: **one side edited → infer the other; both edited and disagreeing → error.** New consistency rules go in this table.

### 5.7 Plan format

A plan is an ordered op list. It's serializable to JSON (for tools, the TUI and MCP) and to text (for humans/LLMs):

```
husk plan — 4 ops, 0 errors, 1 warning
  file    src/user/service.ts → src/user/repo.ts                       (5 importers)
  rename  src/user/repo.ts:getUser → fetchUser                          (37 refs, 12 files)
  move    src/user/repo.ts:normalizeEmail → src/util/email.ts           (+export; 2 importers)
  reorder src/user/repo.ts  [UserRepo, fetchUser, DEFAULT_PAGE_SIZE]
  ⚠ eval-order  src/user/repo.ts: DEFAULT_PAGE_SIZE now declared after UserRepo (effectful → effectful)
```

Reference counts need the engine, so `husk plan` shows them only with `--deep`. The default `plan` stays parse-only and fast.

---

## 6. Evaluation-order safety model (D6)

Moving or reordering top-level code can change runtime behaviour. husk names these risks explicitly.

### 6.1 Classification (computed in `extract`, syntax-only)

| Class | Members | Why |
|---|---|---|
| `inert` | interfaces, type aliases, `declare …`, overload signatures, **function declarations** (hoisted), type-only exports | No runtime effect at module evaluation. |
| `lazy` | `const`/`let` whose initializer is a function/arrow expression or a literal (no identifiers outside nested functions) | Evaluating it has no side effects, but the binding has a TDZ. |
| `effectful` | everything else: initializers with calls / `new` / references, classes (heritage, decorators, static fields/blocks are evaluated), enums, `export default expr`, statements | Evaluating it may have side effects or read other bindings. |

`evalDeps`: identifiers referenced **at evaluation time**. That means initializers, `extends` expressions, decorators, static initializers, enum initializers and statements, excluding anything nested inside function bodies. For functions that are *called* at evaluation time, the closure is taken transitively over their bodies' free identifiers (best effort, same file).

### 6.2 Rules, checked by `check` against the final arrangement

| Rule | Severity |
|---|---|
| **R1 TDZ.** A same-module `evalDep` must be declared earlier, or be a hoisted function declaration whose transitive deps satisfy R1. | **error** |
| **R2 Effect order.** The relative order of `effectful` items within a module is unchanged. | warning (configurable: `error` / `warn` / `off`) |
| **R3 Cross-module eval deps.** Moving an item with `evalDeps`, or one that others depend on at eval time, adds an import edge. If that edge closes an import **cycle**, the evaluation order in the cycle may change. | warning, or error if the moved item is `effectful` and in the cycle |
| **R4 Module side-effect relocation.** Moving an `effectful` item to another module changes *when* it runs (it now runs when the target module is first imported), and possibly *whether* it runs, if the target is lazily imported or tree-shaken. | warning |
| **R5 Statements** stay pinned (§6.3). | — |

Config:

```
evalOrder: { effectOrder: "warn", crossModule: "warn", statements: "pin" }
```

There's also a CLI escape hatch, `--accept-risk eval-order`. A plan that has warnings and no `--accept-risk` *stops before writing* if `strict: true`.

> **As implemented (M5):** the flag is plain `--accept-risk`; `strict` defaults to true. Checks run on texts: a checkpoint after the rename phase is compared with the final result, and only newly introduced problems are reported. See `src/check/evalorder.ts` and `04-progress.md`.

### 6.3 Top-level statements

- **v1:** `statements: "pin"`. Statements appear as `/* stmt */` lines. Moving or deleting one is an error. Declarations may move past them as long as R1–R4 pass. A statement's `evalDeps` take part in R1, so `app.use(router)` keeps `router` above it.
- **Later:** `statements: "movable"`. A statement becomes a movable item with the same rules plus R4. The owner wants this eventually; the safety model above is the prerequisite, and it's why statements carry `evalDeps` from day one.

---

## 7. Apply engine

### 7.1 Host

A `ts.LanguageService` over a custom `LanguageServiceHost`:

- **in-memory overlay:** `Map<path, {text, version}>`, falling back to disk;
- **compiler options:** from the project's tsconfig(s);
- **project references / monorepo:** v1 supports a single tsconfig, or a solution tsconfig with references flattened into one program. Cross-package *moves* are refused (01 §8).
- **`allowJs`** is forced on, so JS sources join the program.

All ops mutate only the overlay. Nothing touches the disk until §7.4.

### 7.2 Phases (order matters)

1. **File renames.** `getEditsForFileRename(old, new)` → apply the text edits → rename the overlay entry.
2. **Renames.** Symbol, member and parameter renames, **all computed against one snapshot**, then applied together.
   - Using one snapshot makes swaps (`a→b`, `b→a`) and chains correct.
   - Locations come from `findRenameLocations(file, pos, false, false, { providePrefixAndSuffixTextForRename: true })`. The prefix/suffix option handles shorthand `{ foo }` and import/export aliases.
   - **Conflict check** (TS does not do it): for every location, the new name must not resolve to a *different* symbol in that scope (`checker.getSymbolsInScope` / `resolveName`), and must not collide with another rename's target at the same scope. Collisions → error `name-conflict`, listing the sites.
3. **Moves.** Grouped per `(sourceFile, targetFile)` so related declarations move together.

   > **Updated after spike S1 (`docs/spikes/s1-move-to-file.md`).** TS's "Move to file" re-prints the moved code and breaks barrels and default exports. **husk's own mover is the primary path.** TS's refactor is kept only as a differential test oracle for import edits. The text below describes the original plan.

   - **Primary path (⚑ SPIKE S1):** the TS refactor "Move to file", via `getEditsForRefactor(file, fmt, range, "Move to file", "Move to file", prefs, { targetFile })`, with the range covering the group. It adds imports to the target, adds `export` in the source when needed, and updates importers.
   - **Fallback / gap-filling** for cases the spike shows TS mishandles. Candidates:
     - namespace imports (`ns.foo`);
     - `export { x } from` barrels;
     - default exports;
     - `import type` preservation;
     - path-alias style.

     The fallback is husk's own mover:
     1. cut the full range;
     2. compute the moved declaration's free identifiers → imports in the target;
     3. use `findReferences` → rewrite each importer's specifier (split or merge import declarations);
     4. rewrite barrel re-exports;
     5. add an `export` keyword in the source if its remaining code still references the declaration, plus an import back.
   - **Import path style:** detected per project, then reused when husk writes import paths:
     - relative vs `paths` alias (choose whichever the file's existing imports use for that target);
     - extension style (`.js` / none);
     - `import type` usage.
4. **Reorders** (per file, then per member list). Purely textual: each item's *full range* (leading trivia incl. docs, through the end of the line of its last token) is cut and re-emitted in the target order.
   - Blank-line separation is normalized to what's most common in that file.
   - Imports stay on top. Newly added imports go into the import block.
5. **Export changes, doc edits.** Text replacement of the doc range / export keyword. Re-indented to the target's indentation.
6. **Post-processing.**
   - Remove imports that became unused because of the moves. Only husk-introduced or husk-modified import declarations are touched, never pre-existing unused ones.
   - Optional formatter hook (`postApply: "prettier --write {files}"`).

Between phases the overlay is updated and file versions bumped. The LS rebuilds the program incrementally. Within a phase, ops are batched against one snapshot whenever their edits are independent.

### 7.3 Verification (optional, `--verify`)

- **Before/after diagnostics:** `getSemanticDiagnostics` over affected files, plus their importers' closure. Default: affected closure. `--verify=full` checks the whole program. New errors abort the apply, and the report shows them.
- **Residual-reference scan:** grep the old names (word-bounded) and old module paths in:
  - non-program files (`*.json`, `*.md`, `*.yml`, configs);
  - string literals and comments in program files.

  For example `vi.mock("./service")`, DI tokens, docs. Results are reported and **never auto-edited**.
- **Pinned paths:** `pinnedFiles` globs (e.g. Next.js `app/**/page.tsx`) are files husk may not rename, and no exported default may be moved out of them. A violation is an error in the plan.

### 7.4 Commit

- Preconditions:
  - the git working tree is clean for affected files, unless `--force`;
  - no errors;
  - warnings either accepted or `strict: false`.
- Write every changed overlay file to a temp sibling, then rename, then perform the file renames (`git mv` if in a repo, so history is preserved).
- Run `postApply` hooks, then re-run `husk outline` for the affected sections.
- Print the report: ops done, files touched, warnings, residual references.
- `--dry-run` stops before writing and prints a unified diff of the overlay vs disk.

---

## 8. CLI

```
husk init                    create husk.config.json, .gitignore entry (ephemeral), optional git hook
husk outline [paths…]        generate/refresh outlines (refuses to clobber pending edits; --force)
husk outline --check         exit 1 if any outline is stale (CI / pre-commit)
husk plan [--deep] [--json]  diff outlines → plan; parse-only unless --deep
husk apply [--dry-run] [--verify[=full]] [--accept-risk …] [--force] [--json]
husk mv <file>#<name>[,<name>…] <toFile> [--after <name>]
husk rename <file>#<name>[.member] <newName>
husk reorder <file> <name> [--before|--after <name>]
husk show <file>#<name>      print the original source of one declaration (cheap read for LLMs)
husk reset [paths…]          discard pending outline edits (regenerate from source)
```

- **Imperative ops are outline edits.** `husk mv`/`rename`/`reorder` rewrite the `.husk` text, generating it first if needed. So there's exactly one pipeline, and an LLM can mix commands with free-form edits.
- **Exit codes:**
  - 0 ok;
  - 1 plan errors;
  - 2 stale;
  - 3 verification failed;
  - 4 usage error.
- **`--json`** output is stable and documented, for the MCP server and the LSP later.
- **Errors are written for LLMs.** Every diagnostic has a code, a `.husk` location, a one-line cause and a concrete fix:

  ```
  husk/src/user.dir.husk:14:17 error ambiguous-move: `foo` exists in src/a.ts and src/b.ts.
    fix: write `foo[was src/a.ts:foo]` to say which one moves here.
  ```

---

## 9. Configuration (`husk.config.json`)

```jsonc
{
  "tsconfig": "./tsconfig.json",
  "include": ["src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
  "exclude": ["**/*.test.*", "**/__generated__/**"],
  "mode": "committed",                 // "committed" | "ephemeral"
  "outlineDir": "husk",                // ephemeral default: ".husk"
  "layout": "packed",                  // "per-file" | "per-dir" | "packed" | "single"
  "packed": { "maxSectionsPerFile": 30, "maxLinesPerFile": 400, "soloAboveLines": 150 },
  "docs": "jsdoc",                     // "jsdoc" | "jsdoc+line" | "none"
  "maxInitChars": 60,
  "maxTypeLines": null,
  "evalOrder": { "effectOrder": "warn", "crossModule": "warn", "statements": "pin" },
  "strict": true,
  "pinnedFiles": [],
  "hooks": { "postOutline": null, "postApply": null }
}
```

---

## 10. Tech stack & repo layout

- **Runtime:** Node ≥ 20, ESM. **pnpm** for development. It's faster and stricter about phantom dependencies than npm; end users can install with npm as usual.
- **Dependencies (deliberately few):**
  - `typescript` (pinned; the project's own TS version is optionally used via a `--ts` flag later);
  - `cac` or `commander` (CLI);
  - `picomatch`/`tinyglobby` (globs);
  - `diff` (dry-run output).
- **Build:** `tsdown`/`tsup` to `dist/`. Tests: **Vitest**. Lint/format: Biome (single tool).
- **Layout:**

```
src/{config,scan,model,extract,print,parse,diff,plan,check,engine,apply,verify,cli}/
test/fixtures/<case>/{before/,edit.husk|ops,after/,expected.plan.txt}
editors/vscode/        (TextMate injection grammar, later the LSP client)
docs/
```

Testing strategy gets its own doc, `03-testing-plan.md`. The fixture layout above is its backbone: *before tree + outline edit → expected plan → expected after tree*, plus property tests that `parse(print(m)) ≡ m`.

---

## 11. Spikes before implementation

| Spike | Question | Outcome feeds |
|---|---|---|
| **S1** | What does TS's "Move to file" refactor handle correctly? It has to be called programmatically. Test cases: namespace imports, barrels, default exports, `import type`, path aliases, `.js` extensions, moving multiple declarations, a moved declaration that uses private helpers. Also: does rename update `{@link}`? | §7.2 phase 3 primary vs fallback split |
| **S2** | Language-service performance on a large real repo (e.g. a big OSS TS monorepo): program build time, time per rename batch, memory. | Batching strategy, `--verify` defaults |
| **S3** | State of the TS 7 native (tsgo) programmatic API: can rename/refactors be driven through it yet? | Whether the engine interface needs a second implementation soon |
| **S4** | Outline round-trip on real code: run extract → print → parse → extract over a few large repos; measure token size vs source. | Printer rules, and a headline number for the README ("N% of source tokens") |

---

## 12. Milestones

1. **M0:** repo scaffold; spikes S1 and S4.
2. **M1:** `extract` / `print` / `parse` round-trip; `husk outline` (+ `--check`), layouts, hashes.
3. **M2:** `diff` → plan with all matching and errors; `husk plan`. Parse-only and fully testable without the engine.
4. **M3:** engine: file renames, renames (with conflict check), reorders, doc edits; `husk apply --dry-run`.
5. **M4:** moves (TS refactor + fallback), import style, unused-import cleanup.
6. **M5:** `check`: eval-order safety model, consistency service, propagation to implementations.
7. **M6:** `--verify`, residual scan, pinned files, git integration, hooks; imperative CLI ops; `husk show`.
8. **M7:** VS Code grammar injection; docs. **After that:** MCP server, LSP, TUI, deletion (with the usage-closure rule from the brief), movable statements.
