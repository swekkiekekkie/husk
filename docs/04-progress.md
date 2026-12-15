# 04 — Implementation progress

A running log of what's built and what was decided while building it. Newest entries first.

## 2026-12-15 — M2 (diff → plan), branch `m2-diff-plan`

**Built**
- `src/diff/diff.ts`: edited outline + base model → plan.
  - Section matching: file renames, new files, stale/unknown/duplicate sections, read-only `@reexports`.
  - Symbol matching in the four passes of design §5.1: `[was]` claims (bare or `path:name`), exact claims, unique-name move claims, then leftovers become `create-unsupported` / `delete-unsupported`.
  - Pairs produce `rename` (positional over multi-name statements), `move`, `setExport`, `doc`, `renameParam` (by position, `[was]` optional but checked), and member ops: `renameMember` (getter/setter pairs renamed together), `reorderMembers`, member `doc`.
  - Anything else must be token-identical modulo renames, or it's `unsupported-edit`. The message names the first differing tokens, and the fix quotes the original text.
  - `reorder` is emitted only when the final order differs from what the moves alone imply (moved-in items are appended).
- `src/diff/tokens.ts`: token comparison modulo renames. It ignores whitespace, ordinary comments and trailing commas. It *does* compare JSDoc text, so a doc edit that has no op (e.g. on a 2nd overload) is refused instead of silently lost.
- `src/plan/*`: op types (identity convention: ops name subjects by their original file and name; `reorder*` and `move.to` use final paths and names), phase ordering, text format.
- `husk plan [--json]`.
- Parser additions: outline locations on sections, items and members (diagnostics point into the `.husk` file); `Member.text`; `Item.shell`, a container's text with its members cut out, so classes and interfaces compare independently of member order.

**Decisions made while implementing**
- **Pinned items** are `stmt`, `export-list` and `export-default` (`export default X;`). They're compared per section in order, modulo renames, so renaming `X` and updating `export default X;` is fine, but changing, adding, removing or moving a statement is `stmt-edited`.
- **A section left out of the outlines means "untouched"**, not "deleted". Its declarations can still be moved out by pasting them elsewhere. A declaration missing from a section that *is* present is `delete-unsupported`.
- **`husk outline` no longer refuses when edits are pending** (changes design §4.1). It keeps sections with unapplied edits verbatim and refreshes everything else. Otherwise a stale section elsewhere would deadlock: `husk plan` says "refresh it", and `husk outline` says "can't, edits pending". It still refuses if an outline file is unreadable, because then it can't tell which sections hold edits. `husk outline --force` / `husk reset` discard all edits.
- Ops within a phase are listed in outline order.
- Destructured parameters: renames inside patterns are refused for now (`unsupported-edit`). The design's "needs `[was]` + warning" is deferred.
- Not yet: un-exporting a symbol that still has importers is only detectable with the engine (M3/M5). The plan lists the `setExport` op unconditionally for now.

**Tests:** 327 passing.
- ~36 diff cases covering every row of design §5.1/§5.2 plus member, parameter and file cases.
- **Properties:**
  - P3 on the full real-code corpus: an unedited outline gives an empty plan;
  - P4: random renamings including swaps and chains produce exactly those renames;
  - P5: random redistribution across files produces exactly the moves;
  - P6: removing any declaration is refused.
- `husk plan` and outline command tests, and CLI end-to-end.

**Dogfood check:** on this repo, renaming `lineCol` and moving `normalizeWs` into a new `src/util/whitespace.ts` section gives a two-op plan, and `husk reset` cleans up.

## 2026-12-15 — M0 + M1 (outline round-trip)

**Built**
- Scaffold: Node ≥ 22, ESM, TypeScript with `erasableSyntaxOnly` (the sources run directly with `node src/cli/main.ts`; `pnpm build` emits `dist/`), pnpm, Vitest, fast-check. Zero runtime dependencies besides `typescript@6.0.3`.
- `src/outline/prepass.ts`: finds `[was …]` markers and `…` placeholders with the real TS scanner, so strings, comments, templates and regexes are skipped. Offsets are preserved.
- `src/outline/render.ts`: source → outline text per item. **Rendering only replaces ranges in the source text**, so signatures stay byte-identical to the author's formatting. Elision rules from design §3.2, including call-chain elision (`z.object(…).strict()`), overload implementation hiding (top level and in classes), export-list folding, and statement summaries.
- `src/outline/parse.ts`: outline → model (names, members, params, docs, `[was]` attachment) with `.husk` line/col diagnostics.
- `src/outline/print.ts`: deterministic printer and the four layouts (`per-file`, `per-dir`, `packed`, `single`).
- `src/project/*`: config (`husk.config.json`), source scanning, and the base model.
- `husk outline [--check] [--force]`, `husk reset`, with clobber protection for unapplied edits.
- This repo dogfoods husk in `ephemeral` mode (`.husk/`, gitignored).

**Decisions made while implementing** (consistent with the design, but more specific)
- **The base model is `parse(print(render(source)))`.** Structure is extracted in exactly one place, so base and edited models cannot disagree because of extractor differences. Source origins are attached afterwards by position. The round-trip test asserts the item counts match.
- Item text in the model keeps `…` placeholders and drops `[was]` markers. Markers are stored separately (`Item.was`, `Member.was`, `Param.was`).
- Pending-edit detection compares sections canonically: names, docs (whitespace-normalized), and code with whitespace ignored next to punctuation. Unparseable outline files always count as edited, because husk never writes one.
- A **stale** section (source changed since outlining) is regenerated even if it was edited. Its edits could not be applied anyway. This is the one case where `husk outline` discards outline edits; to revisit if it bites.
- **Section hashes cover the renderer, not just the source.** Dogfooding found this: after a renderer fix, unchanged sources produced different outline text, so the old outline looked "edited" and `husk outline` refused to run. The hash is now `sha256(RENDER_VERSION, maxInitChars, maxStmtChars, source)`. A husk upgrade or a render-option change makes sections **stale** rather than pending. Bump `RENDER_VERSION` in `render.ts` whenever output changes. (This refines design §4.1.)
- Spike results (S1, S3) are in `docs/spikes/s1-move-to-file.md`: husk's own mover becomes primary, and TS is pinned to 6.0.3.

**Tests:** 279 passing (`pnpm test`, ~3 s).
- Pre-pass, including property P7.
- Renderer and parser unit tests.
- **Round-trip P1/P2/P8 over ~200 real files:** our own source, fast-check, vitest's bundled JS, the TypeScript lib `.d.ts` files and `@types/node`.
- `husk outline` command tests in temp dirs, and CLI exit codes.

**Known gaps / next**
- ~~M2: `diff` → plan~~ (done, see above).
- Constructor parameter properties (`constructor(private db: Db)`) aren't modelled as class members yet. Needed for member renames.
- Doc edits on the 2nd+ overload of a function are only visible as a text change (the item has one `doc`); that will be refined in M2.
- `evalClass` / `evalDeps` (design §6) aren't computed yet (M5).
