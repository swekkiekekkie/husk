# 04 — Implementation progress

A running log of what's built and what was decided while building it. Newest entries first.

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
- M2: `diff` → plan (symbol matching §5.1, comparisons §5.2–5.5), `husk plan`.
- Constructor parameter properties (`constructor(private db: Db)`) aren't modelled as class members yet. Needed for member renames.
- Doc edits on the 2nd+ overload of a function are only visible as a text change (the item has one `doc`); that will be refined in M2.
- `evalClass` / `evalDeps` (design §6) aren't computed yet (M5).
