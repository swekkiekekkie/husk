# 03 — Testing plan: husk

Status: **draft for review**. Section references like "§5.1" point to `02-technical-design.md`.

---

## 1. What we're protecting against

husk rewrites people's code in bulk. The failure modes, worst first:

1. **Silent semantic change.** The code still compiles but behaves differently: a missed reference resolving to a different symbol, a changed evaluation order, a shadowed name.
2. **Silent data loss.** A declaration vanishes, or a pending outline edit gets clobbered.
3. **Broken build.** The result doesn't type-check or resolve. That's bad, but at least it's loud.
4. **Partial application.** Some files are written and others aren't.
5. **Wrong or unhelpful refusal.** husk errors on a valid edit, or the error gives no usable fix. For an LLM-facing tool this is a real defect, not a cosmetic one.
6. **Noise.** Non-deterministic output, or needless reformatting of untouched code.

Every test layer below points at one or more of these. A bug in classes 1 or 2 found after release becomes a regression fixture in the same PR as its fix, with no exceptions.

## 2. Principles

- **Test at the pipeline seams.** The design has pure intermediate artefacts: model → outline text → model′ → plan → overlay edits. Most behaviour is tested *without* building a TS Program. That keeps the bulk of the suite fast, in milliseconds per test.
- **Oracles over hand-written expectations wherever possible.** The type checker, runtime output and the outline closure property (§4.1) all judge results with no human-maintained "expected" file.
- **Golden files for what humans must review.** Expected plans, after-trees and error messages are checked in, and changes to them show up in PR diffs.
- **Deterministic.** No timestamps, no absolute paths, no map-ordering dependence in any output. Tests run on Linux and Windows-style paths.

---

## 3. Test layers

| Layer | Scope | Runs | Speed target |
|---|---|---|---|
| L1 Unit | single module, synthetic inputs | every save (`vitest --watch`) | < 5 s total |
| L2 Property | round-trip and invariants over generated input | every push | < 30 s |
| L3 Fixture (golden) | full pipeline on small project trees | every push | < 2 min |
| L4 Oracle checks | run inside every L3 fixture: tsc, runtime equivalence, closure | every push | included in L3 |
| L5 CLI end-to-end | built binary in temp git repos | every push | < 1 min |
| L6 Real-world corpus + refactor monkey | pinned OSS repos, random refactors | nightly / manual | minutes to hours |
| L7 Performance | benchmarks with budgets | nightly; on demand in PRs | — |
| L8 LLM evaluation | LLM tasks: success rate and tokens | before releases | — |

### L1 — Unit tests

Per module, table-driven with Vitest `test.each`.

- **`extract`.** One small source snippet per construct, with the expected `Decl` as an inline snapshot. Covers:
  - every row of the printing table (§3.2);
  - `evalClass` and `evalDeps` for each class boundary case (§6.1);
  - doc attachment rules (`jsdoc` vs `jsdoc+line`, comments that are *not* attached, e.g. those separated by a blank line or a license header);
  - multi-binding declarations, `export { a as b }` lists, `export default` forms, `declare module`;
  - `.js`/`.jsx`/`.tsx`/`.mts`/`.cts` script kinds.
- **`print`.**
  - Snapshot per construct.
  - Elision thresholds exactly at `maxInitChars` and at ±1.
  - Layout policies: the same model under `per-file` / `per-dir` / `packed` / `single`, with the file → section mapping asserted.
  - Determinism: printing twice gives identical bytes, and shuffling the input map order gives identical bytes.
- **`parse`.**
  - *Marker pre-pass:*
    - `[was x]` on declarations, members, params;
    - the qualified form;
    - markers inside strings/comments/templates are *not* markers;
    - `Foo[was]` (a valid indexed access type) is not a marker;
    - offsets are preserved (assert that every token after a marker keeps its column).
  - *Elision pre-pass:* `{…}`, `[…]`, `(…)` and bare `…` all parse; elided flags are recorded.
  - *Error mapping:* a syntax error on line N of the 3rd section reports `file.husk:N:col`.
  - *Section headers:* malformed header, missing hash (new file), duplicate `@file` for the same path, `[was]` on a file.
  - Stray `import` lines → warning, ignored.
  - Edited `@reexports` → error.
- **`diff`.** Built entirely from hand-built `Model` pairs, no text needed. One test per row of §5.1 and §5.2, plus:
  - the "two `foo`s, move one" example from §5.1;
  - chains and swaps via `was` (`a→b`, `b→a`; `a→b`, `b→c`);
  - `was` pointing at a symbol that was also matched exactly → `duplicate-claim`;
  - a symbol renamed *and* moved *and* reordered in one edit;
  - members (rename, reorder, cross-parent move → error);
  - params by index, per overload; `was-mismatch`; count change → `signature-change-unsupported`;
  - normalization: whitespace-only and doc-only changes are *not* `unsupported-edit`; a type change *is*;
  - the export toggle.
- **`check`.**
  - *Eval-order rules R1–R4:* one passing and one failing arrangement each, including the transitive hoisted-function case for R1.
  - *Consistency table (§5.6):* every row.
  - *Conflict detection inputs:* the scope-resolution logic itself is tested at L3, because it needs the checker.
- **`plan`.** JSON round-trip, text rendering snapshot, stable ordering.
- **`config`.** Defaults, validation errors with readable messages, glob resolution.

### L2 — Property tests (fast-check)

Generators produce random `Model`s:
- random declaration kinds, names (incl. unicode identifiers, `$`, `_`), docs (incl. `*/`-adjacent edge text), members, params, overloads;
- elided and verbatim initializers.

Properties:

| # | Property |
|---|---|
| P1 | `parse(print(m)) ≡ m`, modulo `origin`. The round-trip. |
| P2 | `print(parse(print(m))) === print(m)`, byte-identical. The printer is stable. |
| P3 | `diff(m, m)` is the empty plan. |
| P4 | Inserting random valid `[was]` markers for a random renaming `ρ` into `print(m)` → `diff` yields exactly the renames in `ρ`. Nothing else is produced, whatever the name overlaps (swaps, chains). |
| P5 | Random permutation of declarations within/between sections, without markers, where names are globally unique → `diff` yields exactly the corresponding moves and reorders. |
| P6 | Removing any declaration from the edited text → `delete-unsupported`, never a plan. (Safety: vanishing ≠ deletion.) |
| P7 | The marker pre-pass on text containing no marker is the identity. |
| P8 | Real-source variant: over every `.ts` file in `node_modules/typescript/lib` and our own `src/`, `extract → print → parse → extract` gives equal models. That's free real-world input. |

### L3 — Fixture tests (the backbone)

#### Fixture layout

```
test/fixtures/<area>/<case-name>/
  README.md            one paragraph: what this case pins down (required)
  before/              a tiny project: tsconfig.json (or jsconfig) + sources
  edit.husk            edited outline sections (see "edit semantics")
   └ or commands.txt   imperative ops instead: `husk mv src/a.ts#foo src/b.ts`
  expected/
    plan.txt           expected text plan (always)
    after/             expected tree after apply        ─┐ exactly one of these
    errors.txt         expected diagnostics, verbatim    ─┘
    report.txt         optional: warnings, residual refs
  run.ts               optional: entry for runtime equivalence (L4)
  case.json            optional: config overrides, flags (--accept-risk…), skip reasons
```

**Edit semantics for fixtures:** `edit.husk` contains *only the sections that change*, each complete. The harness:
1. generates the base outline;
2. replaces the sections named in `edit.husk`;
3. writes the full outline;
4. runs the real `plan`/`apply`.

Fixtures stay small and survive unrelated printer changes. A fixture that wants to test "section missing" behaviour sets `"editMode": "full"` in `case.json`.

**Runner:**
- One Vitest file discovers all fixtures and generates one test per case.
- `HUSK_UPDATE=1 pnpm test` rewrites the `expected/` files. Changed goldens must be reviewed in the PR diff; the update mode never runs in CI.
- Each case runs in a temp copy, so `before/` is never mutated.
- A case that should be supported but isn't yet: `case.json: { "todo": "reason" }`. This is reported as `todo`, not as a silent skip.

#### Case catalogue

This is the minimum set, grouped by area. Each bullet is one fixture or a small family of them. ✱ marks cases expected to exercise a known TS limitation (see spike S1); their outcome decides primary vs fallback mover.

**rename/**
- top-level function, used across files (named import)
- aliased import `import { a as b }`: alias stays, source name changes
- shorthand property `{ foo }` → `{ foo: bar }`; shorthand in destructuring
- re-exported via barrel: `export { foo } from`, `export * from` (consumers of the barrel updated)
- default export with a name; default import names at the use sites are *not* renamed (they're local bindings)
- class, class member, static member, private `#field`, accessor pair (get + set)
- interface member; object type literal member; enum member
- parameter: plain, with `@param` (each row of the consistency table), overloaded (both sub-rules), destructured key (needs `was` + warning), destructured alias (local)
- interface method parameter → propagated to 2 implementations; a third implementation with a different name is skipped and reported
- `{@link oldName}` in docs elsewhere
- swap `a↔b`; chain `a→b→c` (expressed as `b[was a]`, `c[was b]`)
- **conflicts:** new name shadows an import at a use site; new name equals a local variable in a function that references the symbol; new name collides with another rename target → `name-conflict` listing sites
- JS file (untyped), exported function: success; JS object member: `best-effort` flagged
- TSX component rename: JSX opening *and* closing tags renamed

**move/**
- function to existing file; to a new file (section with no hash)
- moved declaration uses a private helper in the source file → helper gets exported + imported (or the plan suggests moving both, per design)
- two declarations that depend on each other, moved together
- the moved declaration is still used by the source file → import back is added
- importer styles:
  - named;
  - aliased;
  - `import type` (stays type-only);
  - namespace `ns.foo` ✱;
  - default ✱;
  - mixed default+named in one import declaration (split correctly);
  - side-effect import untouched
- barrels: symbol re-exported from `index.ts`; the barrel now points to the new file ✱
- path styles:
  - relative;
  - tsconfig `paths` alias ✱;
  - `.js` extensions in ESM TS ✱;
  - `index` resolution (`./dir` vs `./dir/index`)
- moving into a file that already imports from the source (no self-import; existing imports merged)
- creates an import cycle → R3 warning
- `dynamic import("./a")` referencing the moved symbol → residual reference reported
- `vi.mock("./a")` in a test file → residual reference reported
- target file is in `pinnedFiles` / a moved default export out of a pinned file → error
- unused imports left in the source after the move are removed; pre-existing unused imports are untouched

**reorder/**
- inert declarations reordered: no warnings, exact byte layout (doc comments travel with their declarations; blank lines normalized)
- trailing comment on the same line travels; a free-floating comment between declarations stays attached to the following declaration (a pinned decision, documented in the case README)
- member reorder in a class and an interface
- R1 violation (`const b = a + 1` moved above `a`) → error
- R1 through a hoisted function called at eval time → error
- R2 effectful order swap → warning; with `--accept-risk eval-order` → applied
- declarations moved across a pinned `/* stmt */` that reads them → R1 error; one that doesn't → fine

**file/**
- rename a file; importers updated; `git mv` used (history check in L5)
- rename a file and move a symbol into it in the same edit
- rename a file to a path in a new directory
- `.ts` → `.tsx` rename: imports unchanged (extensionless)

**doc/**
- edit JSDoc text: replaced verbatim, re-indented inside a class
- add a doc where none existed; remove a doc
- `jsdoc+line` mode: edit a `//` doc

**errors/** (one per diagnostic code; `expected/errors.txt` pins the *exact message text*, because the message is LLM UX)
- `ambiguous-was`, `ambiguous-move`, `duplicate-claim`, `create-unsupported`, `delete-unsupported`, `unsupported-edit`, `was-mismatch`, `signature-change-unsupported`, `inconsistent-intent`, `name-conflict`, `stale-section`, reexports-edited, syntax error in outline, multi-binding split, cross-package move, CommonJS module move (refused in v1)

**mixed/**
- a realistic "reorganize a feature folder" refactor: 3 file renames, 6 moves, 4 renames, 2 reorders in one plan. This is the closest analogue to real LLM usage.

### L4 — Oracle checks (run automatically on every L3 case that ends in `after/`)

| Oracle | Check | Catches |
|---|---|---|
| **O1 Golden** | The produced tree equals `expected/after/` byte for byte | everything, but needs human review |
| **O2 Type check** | `tsc --noEmit` diagnostics on the produced tree ⊆ diagnostics on `before/`, compared by code and message, positions ignored. Most fixtures have zero diagnostics before. | broken builds, missed references (they usually fail to resolve) |
| **O3 Closure** | `outline(after) == stripMarkers(editedOutline)`, apart from hashes. *Applying an outline edit produces exactly the code whose outline is that edit.* | ops that did too much or too little; lost docs; wrong order; wrong names |
| **O4 Runtime equivalence** | If `run.ts` exists: transpile `before/` and `after/` (TS `transpileModule`, no extra deps) and run both with Node. stdout, stderr and exit code must be identical. `run.ts` logs observable values and the order of side effects. | silent semantic change, eval-order bugs (failure class 1) |
| **O5 Idempotence** | After apply, `husk plan` gives an empty plan, and applying again changes nothing. | leftover state, unstable printing |
| **O6 Reversal** (renames/reorders/file renames only) | Applying the inverse edit restores `before/` byte for byte. | asymmetric edits, formatting drift |
| **O7 Untouched files** | Files not named in the plan's affected set are byte-identical to `before/`. | collateral damage (failure class 6) |

O3 is the strongest generic oracle, and it costs nothing per fixture. O4 is the only way to catch class-1 failures that still type-check, so **every eval-order and move fixture must have a `run.ts`.**

### L5 — CLI end-to-end

Build the package, run `dist/cli.js` in temp git repos (`git init` per test). Each test asserts on stdout, stderr, exit code and the repo state:

- exit codes 0/1/2/3/4 (§8), each triggered once;
- `--json` output validated against a JSON schema checked into the repo (schema changes are reviewed like API changes);
- dirty-tree guard refuses; `--force` proceeds;
- **clobber protection:** `husk outline` with pending edits refuses; `--force` overwrites;
- stale detection: edit a source after outlining → `plan` exits 2, naming the section;
- `--dry-run` writes nothing (assert an unchanged `git status` and mtimes) and prints a unified diff;
- **atomicity:** inject a write failure (env-gated fault-injection hook in the writer) after N files → no file changed on disk, temp files cleaned up;
- file renames show up as renames in `git log --follow`;
- `husk outline --check` in a pre-commit hook blocks a commit with stale outlines; `committed` vs `ephemeral` modes (gitignore entry, output dir);
- imperative commands (`mv`, `rename`, `reorder`) produce the same outline as the equivalent hand edit;
- `husk show file#name` prints exactly the declaration's source range;
- `husk reset` restores outlines.

### L6 — Real-world corpus & refactor monkey

- **Corpus.** 4–6 OSS repos pinned by commit SHA and fetched into a cache directory, not vendored. Chosen for variety:
  - a plain TS library;
  - a React/TSX app;
  - a JS-only (JSDoc-typed) project;
  - a pnpm monorepo with path aliases;
  - an ESM project with `.js` extensions;
  - one large repo for scale.

  Candidates get picked during spike S2/S4.
- **Corpus checks:**
  1. outline the whole repo, with property P1 for every file;
  2. outline size vs source size (token estimate), tracked over time;
  3. no-op apply: an empty plan writes nothing.
- **Refactor monkey.** A seeded generator:
  1. picks K random operations on the corpus (rename an exported symbol to a fresh name, move a declaration to another file in the same package, reorder a file, rename a file);
  2. expresses them as outline edits;
  3. runs plan + apply;
  4. checks:
     - O2 (type check), O3 (closure), O7 (untouched files);
     - the repo's own test suite if it is fast and hermetic (configured per corpus repo);
     - every refusal has a valid diagnostic code (refusing is fine; crashing or corrupting isn't).

  A failing seed is printed with a one-line reproduction command and gets shrunk to a minimal fixture by hand before it is fixed.

### L7 — Performance

- **Benchmarks** (Vitest `bench` or a small script): outline of the large corpus repo (cold and incremental), `plan` (parse-only), `apply` of 1 / 10 / 100 renames, a 10-move plan.
- **Budgets**, initial numbers to be set from spike S2:
  - `husk outline --check` on an unchanged repo < 1 s per 1k files (pre-commit must feel instant);
  - `husk plan` < 2 s on the large repo.

  Regressions > 20 % fail the nightly job.
- Peak memory is recorded for `apply`.

### L8 — LLM evaluation (proves the premise)

The project's claim is "cheaper and as reliable as direct edits". That claim is tested too, at least before each release:

- A task set of about 15 refactoring instructions on the corpus repos, e.g. "move all date helpers into `src/util/date.ts` and rename `fmt*` to `format*`".
- Two arms:
  - (a) the LLM gets the outline + husk CLI;
  - (b) the baseline: plain file editing.
- Metrics:
  - task success (O2 + O3-style checks + a human spot check);
  - total tokens;
  - wall time;
  - number of husk errors hit, and whether the LLM recovered from each using only the error message.
- That last metric is the direct test of error-message quality. Any error the LLM fails to recover from gets its message rewritten, and the `errors/` fixture is updated.

---

## 4. Tooling & CI

- **Vitest** for L1–L5 (projects: `unit`, `fixtures`, `e2e`). **fast-check** for L2.
- `typescript` is pinned in `devDependencies`. The CI matrix also runs L3 against the **oldest supported** and the **latest** TS version, so behaviour changes in TS's rename/move refactors surface immediately. The S1 spike matrix is kept as a test file for exactly this purpose.
- Node matrix: 22, 24 (Node ≥ 22 required). OS: Linux + Windows (path separators, CRLF in sources: one fixture family with CRLF line endings, which must be preserved).
- CI jobs:
  - `lint+typecheck`;
  - `unit+property`;
  - `fixtures`;
  - `e2e`;
  - nightly: `corpus+monkey`, `bench`.
- **Coverage:** not a gate. The fixture catalogue is the real coverage map. Each new diagnostic code or design-table row must have a fixture; a small script checks that every diagnostic code in `src/` appears in at least one `errors/` fixture.

---

## 5. What gates each milestone

| Milestone (02 §12) | Must be green |
|---|---|
| M1 outline | L1 extract/print/parse; P1, P2, P7, P8; S4 round-trip on the corpus |
| M2 plan | L1 diff; P3–P6; all `errors/` fixtures that are reachable without the engine |
| M3 engine basics | `rename/`, `reorder/` (minus eval-order), `file/`, `doc/` fixtures with O1–O3, O5–O7; L5 basics (dry-run, guard, atomicity) |
| M4 moves | `move/` fixtures incl. ✱ cases (pass or explicit `todo`) with O4 |
| M5 check | eval-order fixtures with O4, consistency fixtures, propagation fixtures |
| M6 CLI complete | full L5; L6 monkey runs 1k seeds clean; L7 budgets set |
| Release | L8 run, results recorded in `docs/` |

---

## 6. Open questions

1. **Free-floating comments between declarations** on reorder: attach them to the next declaration (proposed), or keep them in place? The answer is pinned by a fixture either way.
2. **Corpus repos:** any codebases you want in there, maybe one of your own AI-heavy projects? That is exactly the target audience.
3. **L8** costs real LLM tokens per run. Is "before each release" the right frequency?
