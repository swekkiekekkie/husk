# 01 — Ideation & analysis

Status: **draft for review**. Builds on `00-brief.md`. Everything here is a proposal. The open questions at the bottom need the owner's decisions before `02-technical-design.md`.

Working name: **`<tool>`** in this doc. Naming ideas are at the end.

---

## 1. What the idea really is

The core move is **"edit a projection, apply to the source"**. This pattern is well proven elsewhere:

| Analogy | Projection you edit | What gets applied |
|---|---|---|
| `vidir` / `qmv` | a text buffer of file names | renames/deletes on disk |
| `git rebase -i` | a todo list of commits | the history rewrite |
| our tool | a body-free outline of the code | renames, moves, reorders, doc edits |

Why this works so well for LLMs:

- **Moves get cheap.** A move becomes "cut 1–5 lines here, paste them there" in a small file. That replaces a 2×100-line diff plus N import fixes.
- **Renames get cheap.** A rename becomes one in-place edit (`foo` → `bar[was foo]`) instead of editing every call site.
- **The outline is also great *read* context.** An LLM can see the shape of a whole module tree for a fraction of the tokens. This alone is a selling point. It is the same idea as Aider's "repo map", but editable.
- **It's declarative and batchable.** The LLM states the *desired end state*. The tool works out the operations and runs them in one transaction, with one verification pass.

### Prior art to be aware of

These come from memory and should be checked before the design locks.

- **TypeScript language service.** It already does the hard semantic parts:
  - `findRenameLocations` handles renames, including shorthand properties and import/export aliasing;
  - the **"Move to file" / "Move to new file"** refactors (TS ≥ 5.2) move top-level declarations and fix imports;
  - `getEditsForFileRename` updates imports when a file is renamed.

  **We should orchestrate these, not reinvent them.**
- **ts-morph.** An ergonomic wrapper over the compiler API, with rename and file-move helpers.
- **jscodeshift, ast-grep, comby.** Codemod engines. They're syntactic, so they're weaker for cross-file semantic renames.
- **Serena and LSP-bridge MCP servers.** Symbol-level operations for agents. The closest prior art. Their approach is imperative: one tool call per operation. Ours is declarative: edit the outline, then apply. The two can coexist, see §6.
- **`tsc --declaration` / api-extractor.** These produce `.d.ts` "headers". They don't fit our purpose: they drop non-exported symbols, drop source order, need types to resolve, and can't round-trip.
- **Knip, madge, dependency-cruiser.** Unused exports and cycle detection. Useful as optional post-apply checks.

---

## 2. The outline format

### 2.1 Keep it "almost TypeScript"

The outline should be **syntactically TypeScript, except for the `[was …]` marker**. That gives us a lot for free:

- LLMs already read and write it fluently. There's no new language to teach in the prompt.
- Editors highlight it as TS with a simple file association.
- We can parse it with a TS parser after stripping the markers.

A sketch:

```ts
// @file src/user/service.ts
import type { Db } from "../db";          // imports: shown or not? → open question Q4

/** Loads a user by id. Throws if missing. */
export async function getUser(db: Db, id: string): Promise<User> {…}

export const DEFAULT_PAGE_SIZE = 50;      // short initialisers kept verbatim
export const config = {…};                // long ones collapsed

function normalizeEmail(email: string): string {…}   // non-exported, see §2.3

export class UserService {
  constructor(private db: Db) {…}
  /** Paged listing. */
  list(page?: number): Promise<User[]> {…}
}

export interface User { id: string; email: string }
```

- `{…}` is the body placeholder. It is a single token, impossible to mistake for real code, and makes clear "something was elided here".
- An initialiser is kept verbatim if it's short (configurable limit), and becomes `{…}` / `[…]` / `…` otherwise.
- Types, interfaces and enums are shown in full by default, because they're already "header-like". A size limit is configurable.
- Overloads: every overload signature is shown. The implementation signature is hidden when overloads exist, matching what callers see.

### 2.2 The `[was X]` marker is lexically unambiguous

**Finding:** the pattern `identifier[was identifier]` can never be valid TS or JS.

- `Foo[was]` would be an indexed-access type.
- `Foo[was Bar]`, with two identifiers inside the brackets, is always a syntax error.

So a small token-aware pre-pass can find every marker, skipping strings and comments. It records `(position, newName, oldName)` and blanks the marker out with spaces so all offsets stay the same. Then a normal TS parser handles the rest.

**Conclusion: the owner's syntax works as proposed.** No escaping or extra delimiters are needed.

Extensions that follow from this design:

- **Qualified `was`** for ambiguity: `newName[was src/a.ts:oldName]`. It's only needed when the bare old name could refer to several symbols (see §3.2).
- **Files use the same marker**: `// @file src/user/repo.ts [was src/user/service.ts]`. One concept covers symbols and files.

### 2.3 When is `[was]` actually required?

The owner asked for these conditions to be worked out.

| Thing renamed | `[was]` needed? | Reasoning |
|---|---|---|
| Top-level declaration | **Yes** | Otherwise "rename" can't be told apart from "delete A, add B". |
| Class/interface member, enum member | **Yes** | Same reason. Members can also be reordered, so position isn't reliable. |
| Function parameter | **No, optional** | Parameters are positional. A different name at the same index of the same signature is a rename. `[was]` is accepted as a cross-check: if present and wrong, apply refuses. |
| Parameter in an overloaded function | Optional, per overload | Each overload's parameters are independent names. If the implementation signature is hidden, renaming an implementation parameter isn't expressible, which is fine because callers can't see it. |
| Parameter in an interface method / function type | Optional | Purely cosmetic for callers. It may optionally propagate to implementers (open question Q7). |
| Destructured parameter `{ a, b }` | **Yes** for the destructured keys | These are *property* names, so renaming one is a semantic change to the argument type. It needs `[was]` and probably a warning. |
| File | **Yes** (`@file … [was …]`) | |

What isn't supported, and must be reported as an error rather than guessed at:

- reordering parameters;
- changing types;
- adding parameters.

These are *signature changes*, which a future version might support.

### 2.4 Which declarations are included

The brief says "all exported symbols". I recommend **all top-level declarations by default**, with non-exported ones shown as-is (no `export`). The config can drop them. The reasons:

- **Reordering within a file** needs to see everything.
- **Moving an exported function that depends on a private helper** needs a decision: move the helper too, or export it and import it. The LLM has to see the helper to make that decision.
- The added cost is small, because everything is body-stripped.

Top-level *statements* that aren't declarations, such as `app.listen()` or `registerPlugin(x)`, are shown as an opaque, pinned line like `/* stmt */ app.listen(…);`. Their order relative to declarations matters at runtime, so the tool must preserve it or warn when it changes.

### 2.5 Layout: one file, per-file, or packed directories

The layout question goes away if **the outline file is just a container of `@file` sections**. Which outline file a section lives in then has *no meaning*. Only the `@file` headers matter. Layout becomes a pure output policy:

- `single`: everything in one outline;
- `per-file`: mirror the source tree;
- `per-dir`: one outline per directory;
- `packed` (the owner's "middle way"): one outline per directory, but large source files get their own outline file. The thresholds are in lines, symbols or tokens.

Moving a section from one outline file to another during editing is a no-op. Moving a *declaration* from one `@file` section to another is a move. Creating a new `@file` section creates a new source file.

Outline files get their own extension, e.g. **`.tsx-outline`** / `.ts-outline` (name TBD). They must **not** be `.ts` / `.d.ts`, or `tsc` and bundlers would pick them up.

---

## 3. From edited outline to operations

### 3.1 Stateless diffing

How do we know what changed? Proposal: **regenerate the outline from the current source and diff it against the edited outline.** No hidden IDs and no state file.

- Each `@file` section carries a short source hash, e.g. `// @file src/a.ts #3f9c1a`. If the source changed after the outline was generated, apply refuses that section (stale), or tries a 3-way merge later.
- Symbols are identified by `(file, name)`, or `(file, name, overload index)`.
- Hidden per-symbol IDs, like `// @id 7a2f`, were considered and rejected. They cost tokens, LLMs mangle or drop them, and they make the file ugly for humans.

### 3.2 Diff classification

For each symbol in the base outline, the tool looks for it in the edited outline:

| Observation | Interpreted as |
|---|---|
| Same name, same `@file`, different position | **Reorder** |
| Same name, different `@file` | **Move** |
| `new[was old]` anywhere | **Rename**, plus a move if its `@file` changed |
| Doc comment text changed | **Doc edit**: written back verbatim |
| Signature/type/initialiser changed (other than names) | **Error: unsupported edit** (v1) |
| Missing from the edited outline | **Error by default.** Deletion needs an explicit marker, see below. |
| New symbol with no `[was]` | **Error** (v1), or maybe "create stub" later |
| Same bare name defined in several files, and a moved/renamed copy appears | Needs a qualified `[was path:name]`. The error message says exactly that. |

**Safety principle: a symbol vanishing is never treated as a deletion.** LLMs truncate files ("// … rest unchanged"), and that must not delete code. Explicit deletion could be a marker like `[delete]` or `[was foo, deleted]`. It needs design work, and might be left out of v1 entirely.

### 3.3 The plan as an intermediate artefact

The diff compiles to a **plan**: a flat, human-readable list of operations, much like a rebase todo.

```
rename  src/user/service.ts:getUser        -> fetchUser          (37 refs in 12 files)
move    src/user/service.ts:normalizeEmail -> src/util/email.ts  (+export, 2 importers)
reorder src/user/service.ts                 [UserService, fetchUser, DEFAULT_PAGE_SIZE, …]
doc     src/user/service.ts:fetchUser
```

The plan gives us four things:

- the **review step** for humans and LLMs (`<tool> plan`);
- the **staging area** for the TUI, so the TUI never edits outlines directly, it builds a plan;
- the **target of imperative CLI commands** (§6);
- a **test seam**: the outline diff is tested to produce plan X, and plan X is tested to produce code diff Y.

### 3.4 Applying

The order matters:

1. File renames/moves (`getEditsForFileRename`)
2. Symbol renames
3. Cross-file moves
4. Reorders
5. Doc edits

All of it is done against one in-memory language-service session, with edits computed and then written atomically.

Things the apply step must handle or warn about. This is the real engineering:

- **Imports of moved symbols.** All importer styles must be rewritten:
  - named imports;
  - aliased imports (`import { a as b }`);
  - `import type`;
  - namespace imports (`ns.foo`): need a new import plus a rewrite of the access;
  - re-exports and barrels (`export * from`, `export { x } from`);
  - default exports.
- **Free identifiers of a moved declaration.** Things it references in the old file need imports in the destination, and the helpers they point to may need an `export` added.
- **New import cycles.** Detect them and warn.
- **Evaluation order.** Moving a `const x = compute()`, or moving a class above its base class, can change runtime behaviour or cause TDZ errors. Warn.
- **Dynamic references the type system can't see.** Examples:
  - `import("./a")`;
  - `require` in CommonJS (likely out of scope for v1);
  - string references in tests, mocks (`vi.mock("./a")`), DI containers, JSON, docs.

  Report these as *"possible residual references"* by grep-matching the old name or path.
- **Framework conventions.**
  - File-based routing (Next.js `app/`, SvelteKit, etc.) means moving or renaming files changes behaviour.
  - Default export *names* may matter (React DevTools display names).

  Provide a "pin" config so these files can't be moved, or trigger a warning.
- **Path style.** Use relative paths vs tsconfig `paths` aliases, and `.js` extensions in ESM TS, the same way the codebase already does. Detect the style and keep it.
- **Monorepos and project references.** A rename across packages needs a program that includes all of them.
- **Verification.** Optionally run `tsc --noEmit` before and after. The diagnostics count must not go up. Optionally run Knip/madge.
- **Safety rails.**
  - Refuse to run on a dirty git tree unless `--force` is given.
  - `--dry-run` prints the unified diff.
  - All writes happen at the end, so a failure leaves nothing half-applied.

### 3.5 Engine choice

- **Outline generation** only needs a parser, not a type checker. That keeps it fast enough for git hooks on huge repos:
  - TS's own `createSourceFile`, which is fast and handles JSX and JSDoc nodes; or
  - oxc/swc, which are faster still.

  Incremental: re-outline only files whose hash changed.
- **Apply** needs semantic accuracy, so it uses the TS language service, either directly or through ts-morph. Loading a big program can take tens of seconds. That's acceptable for a batch apply, and it's another reason the batch/plan model is better than one call per operation.
- **TypeScript 7 (the Go port).** Its programmatic API story differs from the JS compiler API. Keep the engine behind an interface (`RenameProvider`, `MoveProvider`, …) so we can switch later. To check during design: the current state of the tsgo API.
- **Plain JS** goes through the same language service with `allowJs` / `checkJs: false`. Renames of exported symbols are reliable. Renames of *members* in untyped JS are best-effort, and the plan should flag them that way.

---

## 4. Editor support

The owner asked to figure out syntax highlighting, vim, VS Code, or LSP. My recommendation is to build it in layers, cheapest first:

1. **Zero-cost baseline (v1).** Document a file association: `*.ts-outline` → `typescript`, for VS Code `files.associations` and vim `ft=typescript`. Highlighting works right away. `[was x]` shows up as a red squiggle or mis-highlight, but everything else is fine.
2. **Grammars (small effort).**
   - *VS Code:* a TextMate grammar that **injects** a `[was …]` rule into the TypeScript grammar. It's about 30 lines of JSON in a tiny extension.
   - *Neovim / Helix / Zed:* tree-sitter is the modern route. Options: a small tree-sitter grammar extending `tree-sitter-typescript`, or a lighter **injection/query override**. The tree-sitter route also gives us a robust, error-tolerant parser we could reuse ourselves. Not needed for v1.
3. **An outline LSP server (the real win, but after the core works).** One server serves every editor. Features, roughly in order of value:
   - **Diagnostics as you type:**
     - unknown `was` target;
     - ambiguous name (suggest the qualified form);
     - unsupported edit (type changed);
     - stale section;
     - a symbol vanished without a deletion marker.
   - **Go to definition into the real source.** From the outline, jump to the implementation. This is huge for humans using the outline as a map.
   - **Hover** shows the function body or a reference count.
   - **Rename** (`F2`) on an outline symbol inserts `new[was old]` automatically.
   - **Code lens / inline hints** with the plan line for each changed symbol ("→ moves to src/util/email.ts, 2 importers").
   - **Code action** "Apply plan".
4. **A thin VS Code extension and a Neovim plugin**, each just starting the LSP plus the grammar.

LSP comes after the core is done because its diagnostics are just the plan builder run on every keystroke. If the core has a clean `outline diff → plan | errors` API, the LSP is mostly glue.

---

## 5. TUI

Since the plan is the staging area, the TUI is a plan editor:

- **Left pane:** a tree of files and their symbols, i.e. the outline.
- **Actions:**
  - `r` rename (asks for the new name);
  - `m` move (fuzzy-pick the destination file, or create a new file);
  - `J`/`K` reorder;
  - `e` edit the doc in `$EDITOR`.
- **Right pane:** the staged plan, plus a preview diff of the selected op.
- `a` applies; `u` unstages an op.
- Optional: "open outline in `$EDITOR`", the vidir mode. On save, the diff is merged into the staged plan.

Candidate stacks:

- **Ink** (React for CLIs): familiar, decent.
- **OpenTUI** or similar newer frameworks.
- A Go/Rust TUI would mean a second language.

I suggest the TUI comes **after** the CLI and the outline format are stable.

---

## 6. Interfaces, one core

```
                     ┌──────────────── outline files (LLM/human edits text) ──┐
                     │                                                        ▼
source ──outline──▶ outline ──diff──▶  PLAN  ──apply (TS LS)──▶ source edits + report
                                        ▲   ▲
             CLI ops (`<tool> mv a.ts#foo b.ts`) │   │ TUI staging
                                   MCP server ─┘
```

- **CLI:**
  - `outline` (generate/update);
  - `check` (is the outline up to date? used in CI/hooks);
  - `plan` (show ops from the edited outline);
  - `apply`.
- **Imperative CLI ops** (`mv`, `rename`, `reorder`) append to the same plan. For a single move, `<tool> mv src/a.ts#foo src/b.ts` is even cheaper for an LLM than editing the outline. It costs one command and no file edits.
- **MCP server:** a thin wrapper exposing `outline`, `plan`, `apply`, and the imperative ops.
- **Git hook / CI:** `<tool> outline --check` fails if committed outlines are stale.
  - Should outlines be committed at all? That's open question Q3.
  - If committed, they double as browsable docs, which fits the documentation-system future work.

---

## 7. Doc comments and the documentation-system future

- Doc edits in the outline are written back to the source **verbatim**, i.e. the whole comment block is replaced.
- What counts as "the doc" is configurable:
  - JSDoc `/** */` only (the default);
  - also `//` line comments directly above a declaration;
  - or nothing.
- JSDoc `@param` tags are updated automatically when parameters are renamed.
- Doc-system integration really is just hooks: `postOutline` / `postApply` commands in the config, e.g. `typedoc`.
- The outline itself is already a doc format.

---

## 8. Risks & honest weak spots

- **Members of object literals and untyped JS:** semantic rename is best-effort.
- **Non-semantic references** (strings, mocks, config, docs) can't be fixed automatically. We report them, and the user is responsible for them.
- **Moving across packages** in a monorepo involves `package.json` dependencies and exports maps. Out of scope for v1. Detect it and refuse.
- **Big refactors** may produce new circular imports, which the tool can only warn about.
- **LLM discipline.** The outline must be hard to misuse. Clear errors and refusing anything ambiguous are the main defence. The error messages themselves are part of the LLM-facing UX: every error should say what to write instead.
- **Performance on huge repos.** Outline generation is fine because it's parse-only. Apply cost is dominated by building the TS program, which is paid once per batch.

---

## 9. Suggested v1 scope (MVP)

1. Outline generation for TS/JS, including TSX/JSX: it's the same parser, so it costs little. Includes:
   - layout policies;
   - source hashes;
   - a check mode.
2. The `[was]` pre-pass and the diff-to-plan step, with excellent errors.
3. Apply:
   - top-level renames;
   - member renames;
   - parameter renames;
   - cross-file moves with import rewiring (via TS "Move to file" where possible);
   - in-file reorder;
   - doc edits;
   - file rename/move.
4. Dry-run diff, git-clean guard, optional `tsc` before/after verification.
5. Editor baseline: file association docs plus a VS Code TextMate injection.

**Later:**

- LSP;
- TUI;
- MCP server, which is cheap, so maybe earlier;
- deletion/creation markers;
- signature changes;
- function extraction;
- CommonJS;
- cross-package moves;
- tree-sitter grammar.

---

## 10. Open questions for the owner

> **Resolved in message 2.** The decisions are recorded in `00-brief.md` ("Owner decisions") and worked out in `02-technical-design.md`. Summary:
> - Q1 Node/TS.
> - Q2 include non-exported declarations.
> - Q3 two modes, `committed` / `ephemeral`.
> - Q4 imports hidden; husk owns them.
> - Q5 deletion deferred.
> - Q6 configurable; the design proposes a safety model.
> - Q7 propagate, plus a JSDoc/signature consistency service.
> - Q8 **husk**.
> - Q9 pnpm + Vitest.
>
> The original questions are kept below for the record.

1. **Q1 — Implementation language.**
   - TypeScript on Node/Bun is the natural fit: we use the TS language service directly, and the users already have Node.
   - Rust/Go would only make sense for the parse-only parts.
   - **Recommendation: TypeScript.**
2. **Q2 — Non-exported declarations.** Include them by default, as recommended in §2.4, or exported only, as in the brief?
3. **Q3 — Commit the outlines?** Either:
   - commit them, kept fresh by a hook/CI check, so they act as docs and the LLM can read them without running anything; or
   - generate them on demand into a gitignored directory.
4. **Q4 — Imports in the outline.**
   - Showing them costs tokens and invites the LLM to "fix" them by hand.
   - Hiding them makes the outline cleaner, and the tool owns imports entirely.
   - **Recommendation: hide them, with an optional flag.**
5. **Q5 — Deletion.** Support explicit deletion in v1 (with what marker?), or forbid it entirely?
6. **Q6 — Pinned top-level statements** (side effects). Show them as opaque lines, or hide them and simply never reorder across them?
7. **Q7 — Renaming an interface method parameter.** Propagate to implementations, or not?
8. **Q8 — Name** of the tool and of the outline file extension. Some ideas:
   - `husk` (`.husk`);
   - `shapeshift`;
   - `outline` (too generic);
   - `skel` (`.skel.ts`-ish, but not `.ts`);
   - `remold`;
   - `jsmith`.
9. **Q9 — Package manager / runtime preference** (Node + pnpm? Bun?) and the test framework (Vitest?).
