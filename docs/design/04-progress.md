# 04 — Implementation progress

A running log of what's built and what was decided while building it. Newest entries first.

## 2026-12-17 — N4: the TS syntax frontend, registry and config (released as 0.2.2; the 0.2.1 tag was deleted, message 33)

- Owner (messages 31, 32): head start on N4 with husk doing the restructuring; v0.2.1 was tagged and pushed, but the npm publish needs the owner's 2FA and the owner decided to **skip 0.2.1 and publish N4 as 0.2.2**. husk 0.2.1 was installed from a local `npm pack` of the tag, and later from a worktree of HEAD, to restructure this repository.
- **Done by husk** (commits say so): 19 file moves into `src/core/` and `src/backends/typescript/syntax/` (53 files rewired); the tokenizer, extractor and doc placement split out of core files; the model into `backend-api/` with `NodeId`; the frontend's data types into `backend-api/syntax.ts`; the safety level types into core config. By hand: three prose/test path references and one dynamic `import()` husk reported but doesn't rewrite.
- **By hand:** `backend-api/{syntax,backend}.ts` (`SyntaxFrontend`: fingerprint, render, opaqueSpans, standIn, parse, tokenize; `Backend`, `Language`); the TS frontend and backend objects; `core/project/registry.ts`, which backends register with from `src/backends/index.ts` (imported by the CLI, the commands and the test setup), since core may not import them; the pre-pass in core, over the frontend's opaque spans; `sectionHash(text, fingerprint)` in core; the `languages` config block and schema; `no-backend` for sections of files no backend reads.
- **Gate:** the outlines of the four corpus repositories (398 files) are byte-identical, hashes included, between 0.2.1 and N4. `test/architecture.test.ts`: `backend-api` imports nothing outside itself; `core` imports only `core`, `backend-api` and Node.
- **Found by using husk on itself, fixed with regression tests:** untouched stale sections blocked plans; a comment written between declarations was dropped (06 §6.1 gap left by N3); a move that cuts the first declaration below a file header, when the file still uses it, conflicted (`internal-edit-conflict`); an import added to a file without imports had no extension, which `nodenext` rejects. Also: the evaluation-order check calls `new Set([...])` of constants a side effect (accepted as a risk here; a false-positive class to look at).
- **Decisions for the review:**
  - **The frontend returns the outline model** (`Item`, `Member`), now in `backend-api/model.ts`, not 06a's `SyntaxNode` with bindings, spaces and `allows`. The core still branches on TS item kinds in a few places (pinned kinds, quoted modules, accessors). Rewriting the model is its own step; it must happen before N7's gate ("core diff has no Python branch").
  - **`placeDoc` is not in the contract yet:** doc placement moved to the TS frontend, but apply (TS engine, N5) calls it directly.
  - **Not done:** the per-language header comment token and printing `@wiring` (they change nothing until a second language), and moving fixtures to `test/fixtures/<backend>/`.
  - The registry is a module-level list set at start-up, not a parameter threaded through core.

## 2026-12-17 — N3: format v2, edit accounting, refresh (owner: "the code looks good", message 30; released as 0.2.1)

- Owner (message 29): proceed to N3. The second hash and most of the refresh table were already in 0.2.0 (N0).
- **Accounting (06 §6.1, F15).** The tokenizer now gives the scanner the context it lacks: `}` closing a `${` is rescanned as template text, `/` where an operand is expected as a regular expression. Comments are tokens, compared exactly apart from trailing whitespace and the indentation their continuation lines share (`normalizeComment`), and so are docs: a doc whose inner indentation changed is a doc edit, and `reindentDoc` keeps that indentation instead of flattening it.
- **Comments next to members belong to the member**, as they already did for arrange: those directly above it and those on its last line leave the container's shell, travel with the member (`Member.comments`), and an edit to them is `unsupported-edit`. Before, moving a member without its comment was caught by the N2 closure check as a "husk bug".
- **Edited means the body hash doesn't match.** `model-compare.ts` and `normalizeCode` are gone; with the source unchanged, a section is untouched only if its body is as husk printed it or as it would print it now.
- **Refresh:** a section left out of the outlines isn't added back while a pending move takes a declaration out of it (F14; the plan is computed for this). After `apply`, `postApply` runs first and the outlines are regenerated after it (F17), and that refresh runs no `postOutline` hook (F20).
- **Format:** paths with whitespace, brackets, quotes or `#` are JSON-quoted in headers (F16). A file husk can't outline (not UTF-8, a line that reads as `// @file …`, or a render it can't read back) gets a header and a read-only `// @unreadable <reason>` line instead of failing the project (F21); editing that section is `unreadable-file`, and closure skips it. `// @wiring` is read like `// @reexports`.
- **Gate:** property test over three files, five kinds of section edit and six kinds of project change, two refreshes each: every section whose body hash says it was edited survives byte for byte (120 runs). Checked against a deliberately broken refresh, which it rejects.
- **Decisions for the review:**
  - **A whitespace-only edit is an edit** now, as 06 §6.1 says: refresh keeps the section (it plans to nothing), and if its source then changes it becomes a `section-conflict`. Before, whitespace didn't count.
  - **F21 is handled per file, not per item** as 06 §4 describes: the whole file goes read-only. Simpler, equally safe; per item can come with the frontend in N4.
  - **Not done here, left to N4** (they belong to the frontend and registry): the per-language header comment token, and printing `@wiring` instead of `@reexports`. No `RENDER_VERSION` bump was needed: outlines of files that worked before print the same.
- Also: the corpus runner now treats bug codes as failures at any severity (`internal-render` is a warning now) and knows the codes N1 and N2 added.

## 2026-12-17 — N2: closure, conservation for arrange and docs, write boundary (accepted by the owner in message 28, with the change below)

- Owner (message 27): N1 accepted, commit and continue with N2.
- **Closure in apply (06 §9.2)**, `check/closure.ts`, run on the applied workspace before anything is shown or written. **Strict:** the declarations and members of each changed or edited file, their order, names, kinds and export (`export` added for moved code allowed). **Content** (code, docs, parameters) may differ from the edited outline only inside a declaration that a file rename, rename, move or export edit wrote into, as the workspace now records per range and phase (`Workspace.reason`, `writtenIn`). That is how the five `closureExempt` cases of the fixture harness pass: shorthand properties, namespace imports, rewired `declare module "./x"` names. Failures are `closure-mismatch`, a husk bug.
- **Conservation (06 §9.3)** for the two changes the core makes itself: arrange checks that its result is the old text cut into pieces, each used exactly once; doc edits may only touch the doc and the whitespace before the node and leave one doc comment. Failures are `unexplained-edit`.
- **Write boundary (06 §10), what was missing after N0:** line endings and BOM kept (`keepForm`), file mode kept, a source file that is a link refused, and the disk compared with the snapshot before the swap (`changed-during-apply`). F12 fixed.
- **Decisions for the review:**
  - **Excluded files are guarded.** First kept editable, as `exclude` meant "not outlined". Owner (message 28): refuse it, and allow it only with a flag. `excluded-file` refuses edits to existing files outside `include` or excluded; `--allow-guarded`, a new catch-all for what husk refuses because it is rarely meant, turns it into a warning. It is separate from `--force` (uncommitted changes) and `--accept-risk` (evaluation-order risks), and never allows writing into `.git`, `node_modules`, the outline directory or the config.
  - Closure is structural plus content where nothing explains a change, not the token comparison of N3. It sees only what outlines show; conservation for backend changes (N6) covers the rest.
  - The fixture harness keeps its own, stricter O3 with its exemptions, as a second opinion.
- Also: `pinnedFiles` found the moved or renamed item by name (missed in N1); it uses the node id now.

## 2026-12-17 — N1: node identity and bindings (branch `multi-language`, accepted by the owner in message 27)

- Owner (message 26): start executing N1–N6, report after each step, use husk for restructuring where possible.
- **Identity (06 §5.2).** Base items and members carry a node id: `path#hash:item[.member]` (`src/identity.ts`). Every op names its subject by id (`node`, `nodes`), `rename` also by binding index. The text plan is unchanged; the JSON gains these fields.
- **Apply finds nothing by name any more.** Before the first phase each item and member of the files in the plan gets an anchor in the workspace (`Anchors` in `engine/workspace.ts`). Every edit carries the anchors along (`applyEditsMapped`), and so do file renames, moves (`Transfer`: where the cut text lands) and arrange (which now returns an offset map). `Identities`, `refuseNamesake`, `findParameter` and the name-keyed arrange are gone. `findTopLevel` stays only for `husk show`. A lost anchor is `internal-lost-node`.
- **Matching (06 §5.3)** for declarations and members of one name: kind, then text, then shell (each modulo renames), pairing only where both sides pick each other uniquely; then relative order if none left the file and their number is unchanged; otherwise ambiguous, with a `~N` qualifier the fix spells out. Docs no longer tell lookalikes apart, so swapped docs are doc edits.
- **`duplicate-name` is gone.** What it refused now works. What is left are TypeScript's merged declarations: renaming one renames all (`merged-declaration`, checked on the rename's edits), and moving one alone splits the symbol (`move-merged-declaration`). Both are refusals; renaming or moving them all together works.
- **F3 fixed:** a move rewires every binding of the moved statement.
- **Decisions made while implementing, for the review:**
  - The kind is the stand-in for the binding space of §5.3. Spaces arrive with the frontend in N4.
  - Members of one name are one symbol for renames: all of them get the same new name, or `inconsistent-intent` (before, only accessor pairs were checked).
  - The id's hash is the section hash, checked for consistency within the plan, not against the disk (apply's dirty and stale checks already cover that).
  - The edit commands (`husk rename`, `mv`, `reorder`) still take names and refuse a repeated one. F19 (binding spans in edit commands) is not done.
- **Found on the way and fixed:** moving a declaration into the file it imports from was refused as a name conflict (now works, or `move-self-import` for aliased and namespace imports); names that are also keywords (`get`, `type`, `delete`) could not be renamed, because the comparison ignored keyword tokens.
- **Gate:** fixture goldens unchanged apart from the two duplicate-name fixtures, which became `doc/second-of-two-namesakes` (works now) and `errors/move-merged-declaration`. 930 tests pass. Corpus and monkey, 30 seeds on the final code: 110 applied, 10 refused, 0 failed; no refusal uses a code N1 added. Moving a `declare module "…"` augmentation now says why it can't move.
- **Not done:** the monkey still doesn't generate duplicate names (06 §12 testing).

## 2026-12-17 — N0: fixes for 0.1.x (not committed, awaiting the owner's review)

- Owner (message 21): design accepted as read (through the Python document), recommendations accepted, N0 may start.
- **Fixed, as scoped by Q15:** F1, F2, F7, F9, F10, F11, F13, with the variants that share their root causes. Regression tests in `test/regressions/`, seven new fixtures, and a fixture harness that compares bytes.
- **Decisions made while implementing, for the review:**
  - **F13 needed the second hash now.** Part of format v2 (Q11) moves from N3 into this release. Quoted paths and `@wiring` did not come along. Since the format changes, 0.2.0 may be the more honest version number; the version is not bumped.
  - **F1 and F2 fail closed.** Identity is N1. Until then repeated names are refused where lookup by name can't reach the right declaration (`duplicate-name`).
  - **Enum member reorders are mostly refused,** by the check that a reorder keeps every node. Making them work, and the silent value change of implicit members (Q25), are not part of N0.
  - **Writes into `node_modules`, and an `outlineDir` at the root or in `node_modules`, are refused.**
  - Moved code that needs a repeated name gets every declaration of it exported. Exporting only the needed one was tried and wrote code that fails to load.
  - Hooks with `{files}` are skipped for file names with shell syntax, whether outlines or the repository introduced them.
- **Why the tests missed these bugs:** `spikes/s6-why-the-tests-missed.md`.
- **Found on the way and not fixed:** listed under "Known bugs" in `docs/limitations.md`. Also: `husk outline` scans differently on Node 22.14 and later for directory excludes, the dirty guard treats paths as pathspecs, and a UTF-16 importer is invisible to renames.

## 2026-12-17 — Multi-language planning, part 1 (documents only)

- Owner's brief for generalizing husk to many languages (one codebase, one backend per language, Python first): `05-multi-language-brief.md`.
- **Part 1 drafted, awaiting review:** `06-multi-language-architecture.md`, with the interfaces in `06a-backend-contract.md`. Open questions Q10–Q16 are at its top.
- **Language set:** `07-language-selection.md`, approved by the owner (Q17).
- **Spike S5** (`spikes/s5-generalization-audit.md`) found bugs in 0.1.0 while testing the design's assumptions, including lost code, silent behaviour changes and writes outside the project root. **None are fixed yet**: this session changed no code.
- **Part 2 researched** for Python, Go, Rust, C/C++ and Java (Q17 decided): `languages/`, with the shared-parser spike in `languages/00-shared-frontend.md`. The key claims of each were re-checked in a second pass.
- **Beyond top-level** analysed in `08-beyond-top-level.md`, after the owner said the scope might widen.
- **`09-part2-synthesis.md`** is the single list of what part 2 changes about part 1 (AM1–AM15) and of all new decisions (Q19–Q26). Its main result: 06's three safety checks are not sufficient in any of the five languages.
- The S5 bugs are deferred by the owner.
- Not started: revising 06 and 06a (after review), the multi-language testing plan, part 3 (UX, `husk status`).

## 2026-12-15 — Release preparation for 0.1.0, branch `release-0.1.0`

- Owner decisions: npm name `husk-refactor` (the command is `husk`); repository `swekkiekekkie/husk` (not created yet); LICENSE keeps the git name; **the verbatim input log is not published**. It was removed from the repository and **erased from the entire git history** with `git filter-repo`, verified: no commit or tree contains it, and no unreachable objects remain. A local copy is kept git-ignored.
- Polish audit:
  - no dead code with `--noUnusedLocals/--noUnusedParameters`;
  - no debug leftovers;
  - no machine paths or personal data in tracked files.
- Added:
  - `husk --version`;
  - help text with the reading/restructuring/documenting framing and a docs link;
  - an issue link in internal errors;
  - `schema.json` for `husk.config.json` (`husk init` writes `$schema`; a test keeps schema and loader in sync);
  - package metadata (repository, homepage, bugs, author, files incl. schema and CHANGELOG, `packageManager`);
  - README badges.
- GitHub:
  - CI on Node 22/24: typecheck, tests, build, an `npm publish --dry-run` check that fails on any warning, and a smoke test of the packed CLI;
  - a release workflow on `v*` tags: tag/version check, tests, `npm publish --provenance`, GitHub release notes from CHANGELOG;
  - issue and PR templates;
  - `RELEASE.md`.
- **Caught by `npm publish --dry-run`:** npm would have *removed the `husk` bin* (`./dist/cli/bin.js` is rejected at publish time; `npm pack` keeps it, so the earlier tarball test missed it). Fixed with `npm pkg fix`, and CI now guards it.
- Verified: 720 tests; the packed tarball installed into a fresh project runs `--version`, `init`, `rename`, `apply --verify` and `show`.

## 2026-12-15 — Reading and documentation focus, hooks (M7, part 3), branch `m7-docs`

- Owner's request: stress that outlines are also a compact way to **read** a codebase (one `.dir.husk` = a whole directory without implementation details), and how outlines help **edit rich documentation**.
- **README** reframed around three roles: map of the codebase, refactoring tool, documentation editor. It includes a real `apply.dir.husk` excerpt (husk's `src/apply/`: 9 files, 2,061 lines → 344 outline lines).
- New guide pages: `docs/reading.md`, `docs/documentation.md`. Getting started, AI agents (the paste-in block now starts with "read the outlines first"), configuration, commands, diagnostics, limitations and the changelog were updated.
- **Hooks implemented** (they existed only in the design): `hooks.postApply` and `hooks.postOutline` in `husk.config.json`.
  - A hook is a command string or an array of commands.
  - `{files}` is replaced by the changed files; they're also in `HUSK_FILES`.
  - Output goes to stderr; hooks are skipped on `--dry-run` and `--check`.
  - A failure is a `hook-failed` warning.

  Four tests.
- The documentation page's example (doc edits on a function and a method, then a `postApply` hook) was run for real, and its output matches the page.
- Found while writing: **file-level doc comments** (a module overview before the imports) aren't shown in outlines. Documented as a limitation; a candidate follow-up.

## 2026-12-15 — Real-world corpus and refactor monkey (M7, part 2), branch `m7-docs`

**Built:** `test/corpus/run.ts` (`pnpm corpus`), testing plan L6. Four open-source repos pinned by commit in `test/corpus/corpus.json`, fetched into `.corpus-cache/` and never `npm install`ed:

| Repo | Files | Character | Outline size vs source |
|---|---|---|---|
| ufo | 21 | small ESM library | 26% |
| ky | 78 | ESM library with `.js` specifiers, `@ts-expect-error`, classes | 13% |
| zustand | 31 | React/TSX, `.ts` specifiers, module augmentation, heavy generics | 9% |
| hono | 268 | large, JSX, many directories | 14% |

Each seed applies three random refactors made with husk's own commands (`rename`, member renames, `mv` to sibling or new files, `reorder`, file renames). It then checks:
- no crash and no internal error (refusals are fine);
- no new type errors in the affected files (missing-dependency errors excluded; unresolvable *names* compared by name, not count);
- an empty plan afterwards.

**Bugs and gaps it found, all fixed, each with a regression fixture** (10 new fixtures, all goldens reviewed):

| Found in | Problem | Fix |
|---|---|---|
| ufo | Imports inserted above a `/* eslint-disable */` + `// @ts-nocheck` header disabled the directive. The mover would also have carried the header along with the first declaration. | Header-aware insertion and item start (`attachedCommentStart`, prologue-aware for `"use client"`) |
| ufo | Two declarations moving in one batch: a copied import pointed at the *old* location of the other moved declaration. | Import dependencies follow moved declarations; no dead re-imports in files that moved everything that used them |
| ufo | Renaming a member that implements a lib interface (`$URL implements URL`) silently broke the contract. | Refuse (`cannot-rename`), through the whole inheritance chain (ky: `HttpError.name` → `KyError` → `Error.name`) |
| ufo | Code moved out of a `@ts-nocheck` file gets type-checked for the first time. | Warning `ts-nocheck-boundary` (both directions) |
| ky | A destructuring shorthand `{ value }` resolved to a *property* symbol, and was treated as a top-level dependency. | Only real top-level declarations count as dependencies |
| ky | A `let` reassigned elsewhere was moved; the assignment became an assignment to an import. | Refuse (`move-mutable-binding`) |
| ky | Moving a declaration that's default-exported via a separate `export default x;` rewired default imports to the new file. | Default imports follow only when the moved declaration *is* the default export |
| zustand | `husk rename` on an overloaded function renamed only the first signature. | Rename every overload line |
| zustand | A moved test helper duplicated `import { vi } from "vitest"`. | Package imports are deduplicated and merged |
| zustand | A moved declaration's dependency clashed with the target's own `Write`. | Clash check covers every dependency (`move-name-conflict`) |
| zustand | **File renames missed `.ts`-extension imports and `declare module` augmentations** (TypeScript's file-rename edits don't cover them). | husk rewrites every remaining module reference itself, keeping each one's style |
| zustand | JSX moved into a `.ts` file. | Refuse (`move-jsx-target`) |
| hono | A move into `.tsx` in a project without JSX. | Same check |
| zustand | **Renaming an interface/type-literal property misses object literals that match only through inference** (generics, Promises), a TypeScript rename limitation. | husk type-checks automatically after structural member renames and refuses, naming the literal |

Style: new imports also mirror `{a}` vs `{ a }` brace spacing.

**Oracle refinements** (noise, not bugs):
- Errors are only compared within affected files (changed files plus their importers): with dependencies missing, TypeScript's reporting in unrelated files varies with checking order.
- Missing names are compared by name.
- Missing-module codes are excluded.

| ky (final sweep) | `husk rename` accepted `declare global { … }` (outline item `global`) and wrote invalid outline syntax; the plan rejected it, so nothing broke | `husk rename` refuses augmentations with a clear message |

**Final numbers with all fixes:** about 600 seeds, 0 unexplained failures.
- Before the final sweep: ufo 60, ky 90, zustand 150, hono 30, all clean.
- Final sweep on fresh seeds: zustand 80 clean, ufo 40 clean, ky 50 with 2 failures. Both were the augmentation case above; those seeds apply cleanly after the fix.

## 2026-12-15 — User docs and package polish (M7, part 1), branch `m7-docs`

- **README** and a user guide in `docs/`:
  - getting started;
  - the outline format;
  - command reference;
  - configuration;
  - safety;
  - using husk with AI agents, including a ready-to-paste instruction block for `CLAUDE.md` / `AGENTS.md`;
  - diagnostics reference, covering every code;
  - editor setup;
  - limitations and FAQ.

  The design documents moved to `docs/design/`.
- **Every example output in the README was produced by running husk** on a demo project (`utils.ts` split by topic: a 12-line outline edit vs 42 changed lines across 5 files), and the opening example was re-run to confirm its exact output. All relative links and anchors were checked by a script.
- **Docs fact-check found one wrong claim, in husk's favour:** renaming a base-class method *does* rename subclass overrides, and an interface member rename reaches implementing classes (TS rename semantics). Fixed in the docs before publishing.
- **Package:**
  - npm name `husk-refactor`, because `husk` is taken on npm (owner to confirm); the command is still `husk`;
  - a dedicated `bin` entry (`src/cli/bin.ts`) that reports internal errors with exit code 70;
  - npm metadata, `files`, `prepublishOnly` (typecheck + tests + build);
  - LICENSE (MIT), CONTRIBUTING, CHANGELOG.

  `npm pack` gives a 70 kB tarball, which was installed into a fresh project and run (`npx husk init`, `plan`).

## 2026-12-15 — M6 (CLI complete), branch `m6-cli`

**Built**
- **`husk apply --verify[=full]`**: type errors after the refactor must be a subset of those before, for the changed files and their importers (or the whole project). It runs in memory before writing, and exits with code 3 when it fails. It catches what husk's own checks can't. The test case: renaming a base-class method onto a name a subclass already uses creates an incompatible override (TS2416). husk's conflict check doesn't look at subclasses; `--verify` refuses the result.
- **Residual references** (warnings, never edited), on apply and dry-run:
  - old symbol names in string literals (DI tokens, test titles);
  - `vi.mock` / `jest.mock` / `import()` / `require` specifiers pointing at a renamed file or a module declarations moved out of;
  - old names and paths in docs and config files (`.md`, `.json`, `.yml`, `.html`, …; lockfiles skipped).

  Capped at 25 reports.
- **`pinnedFiles`** (config globs, e.g. `app/**/page.tsx`): plan errors for renaming a pinned file or moving its default export out; a warning for renaming its default export.
- **Command-line ops as outline edits:**
  - `husk rename <file>#<name>[.<member>] <new>`: writes `new[was old]`; renaming again keeps the original old name; getter and setter are renamed together.
  - `husk mv <file>#<a>[,<b>…] <toFile> [--after <name>]`: cuts the blocks (docs included); creates the `// @file` section for a new file.
  - `husk reorder <file> <name> --before|--after <name>`.

  Each prints the resulting plan; nothing is applied. Unknown names get a message listing what the file does contain.
- **`husk show <file>#<name>[.<member>]`**: prints the real source of one declaration (with its doc and line number), so an LLM can read one body without opening the file.
- **`husk init [--mode] [--layout] [--hook]`**: writes `husk.config.json`, adds the outline dir to `.gitignore` in ephemeral mode, and installs a pre-commit hook in committed mode.

**Findings**
- **The first version of the hook blocked commits** when husk wasn't installed in the project (`npx husk` failed). The hook now runs a project-local or global husk if there is one and otherwise prints a note and lets the commit through. `--hook` is refused in ephemeral mode, because checking gitignored outlines would block commits whenever sources change.
- Moved declarations were always appended with a blank line in between. Spacing now follows the outline style: a blank line next to anything multi-line, none between one-liners.

**Tests:** 658 passing (M6 command tests: `--verify` catching the subclass case and passing a clean refactor, residual references, pinned files, rename/mv/reorder including errors, `show`, `init` (the hook is executed to prove it doesn't block), and CLI flag parsing). **Dogfood:** `husk rename`, `husk mv` and `husk show` on husk itself, then `apply --dry-run --verify`: clean.

**Next (M7, per the design)**
- Editor support: a VS Code TextMate injection for `[was …]` and the file association.
- A README / user guide.
- Testing-plan items still open:
  - L6 real-world corpus and the refactor monkey;
  - L7 performance budgets;
  - L8 LLM evaluation;
  - a JSON schema for `--json` output.

## 2026-12-15 — M5 (safety and consistency), branch `m5-safety`

**Built**
- `src/check/evalorder.ts`: the evaluation-order safety model (design §6), syntax-only.
  - Each top-level item is classified as inert (functions, types, ambient), lazy (declarations whose initializers have no effects) or effectful (calls, `new`, tagged templates, `await`, assignments, decorators, static blocks; statements and namespaces always).
  - For each item it records what it reads while the module loads. It skips function bodies, but follows calls into same-module functions (transitively) and `new` of same-module classes (constructor and instance fields), and treats IIFEs as running immediately.
  - `apply` checkpoints all project files after the rename phase (renames can't change evaluation order) and compares the final texts against that.
  - **Rules:**
    - **R1 `eval-tdz`**: something read during loading would now be declared later. Always an error. The message names the call path.
    - **R2 `eval-effect-order`**: effectful items swapped order.
    - **R3 `import-cycle`**: a new runtime import cycle. Type-only imports don't count.
    - **R4 `eval-side-effect-moved`**: an effectful item now runs in another module.
  - Only problems the change *introduces* are reported; existing ones never are.
  - Config: `evalOrder.effectOrder` (R2) and `evalOrder.crossModule` (R3, R4), each `"warn" | "error" | "off"`. With `strict: true` (the default), any risk warning blocks writing until `husk apply --accept-risk`. The mover's ad-hoc cycle warning is replaced by R3.
- **Consistency service** (design §5.6):
  - In the diff, a parameter and its `@param` tag reconcile. If only the signature was renamed, the tag follows (TS rename updates JSDoc). If only the tag was renamed, the parameter rename is inferred (info `param-renamed-from-doc`). If both were renamed differently, it's `inconsistent-intent`.
  - In apply, parameter renames on interface, type-literal and abstract members propagate to every implementation (classes and object literals) whose parameter had the old name. Others are reported and left alone (info `param-propagated`).
  - When every overload agrees on a parameter's new name, the hidden implementation's parameter follows.
- **O4 runtime oracle** in the fixture harness: when `before/run.ts` exists, the project is transpiled to CommonJS and run with Node before and after the refactor. stdout, stderr and exit code must match. Cases that accept a behaviour-changing risk declare `runtimeMayDiffer` with a reason.
- `expected/report.txt` goldens record warnings and info notes of successful applies; `case.json` `acceptRisk`.

**Findings and fixes**
- **Latent doc-edit bug (found by reviewing a golden):** docs were compared "modulo renames" by mapping *every* word, prose included. Renaming `count`→`total` while changing the prose "the count" → "the total" would have **silently dropped the prose edit**. Only reference positions (`{@link}`, `@param`, `@see`) are mapped now, with regression tests.
- Auto-export notes from the mover sometimes gave the wrong reason ("still uses it"). Reasons are now recorded where each decision is made.
- The closure oracle (O3) now accepts exports husk reports adding, and compares parameters modulo renames, just like text.
- Two of my own fixtures were wrong (they wrote `export { log }` where the outline shows `export const log`). husk refused them correctly with `stmt-edited`.

**Tests:** 639 passing: 30 eval-order unit tests (classification, R1 cases, R2–R4 on before/after pairs) and 50 fixtures (12 new). Run with O4: `reorder/safe-with-runtime`, `move/runtime-equivalence` (class + helper + constant moved and renamed), and existing rename/move fixtures that now carry a `run.ts`. Risk demonstrations: `reorder/effect-order-accepted` and `move/side-effect-moved` show, by running the code, that the behaviour really does change. That's exactly why the warnings exist.

**Not yet / next (M6)**
- `--verify` (type-check before and after) as a CLI option.
- Residual references in strings and non-code files (`vi.mock("./a")`, dynamic `import()`, docs).
- `pinnedFiles` (framework route files).
- The imperative CLI ops (`husk mv`, `rename`, `reorder`), `husk show`, `husk init`.
- Moving statements (`statements: "movable"`) remains future work; the safety model it needs now exists.

## 2026-12-15 — `.dir.husk` naming, branch `dir-husk-naming`

- Owner's idea: outline files that cover a directory are named `<dir>.dir.husk` (parts: `<dir>.<n>.dir.husk`; root: `_root.dir.husk`). Single-file outlines stay `<file>.husk`, and the single layout stays `outline.husk`. What an outline covers is now clear from its name alone.
- No migration needed: every `*.husk` file is read regardless of its name, and the next `husk outline` writes the new names, removes the old ones, and carries pending edits over.

## 2026-12-15 — M4 (moves), branch `m4-moves`

**Built**
- `src/apply/move.ts`: husk's own mover (spike S1 ruled out TypeScript's "Move to file"). **All moves in a plan are computed in one batch against one snapshot**, so declarations that use each other and move together need no imports between them. Declaration text is copied verbatim: doc comments, directly attached comments and trailing comments travel with it. Overloads move together with their implementation.
  - **Dependencies** of moved code, found with the checker: import bindings are replicated in the target, re-pointed from the new location (packages keep their specifier; `import type` stays type-only). Local declarations left behind get `export` (reported as `info export-added`) and are imported. Declarations moving to other files are imported from there.
  - **Importers** (named, aliased, type-only, default, mixed `import d, { x }`) are rewired. Re-export barrels are split (`export { foo, bar } from "./a"` → `{ bar }` from `./a` + `{ foo }` from `./b`). `export * from "./a"` barrels get an explicit re-export, so they keep exporting the moved name. Namespace importers get a named import (`A.foo()` → `foo()`, refused on a name clash).
  - **The source** imports the moved code back if it still uses it, and warns `import-cycle` if that creates a two-way import. Local `export { … }` lists lose the moved name. Imports only the moved code used are removed; pre-existing unused imports are never touched.
  - **Refusals:** the target already has that name or a default export (`move-name-conflict`); anonymous default exports can't be moved.
- `src/apply/imports.ts`: the import editor. It collects every change per file and rewrites each touched import/re-export declaration once; untouched ones keep their exact text. New imports keep the source file's import order and land after the last import (or replace it when that import is deleted).
- **Module specifier style** mirrors what the file already does: relative paths, tsconfig path aliases (`@/util/a` → `@/util/b`), and extensions (`.js` under NodeNext, `.ts` with `allowImportingTsExtensions`). Every computed specifier is checked by resolving it.

**Findings**
- A fixture caught a real overlap bug: a new import was inserted after an import declaration that was being deleted. The new imports now replace the deleted declaration. Atomic writing meant nothing was damaged.
- The fixture harness itself had a hole: update mode wrote `errors.txt` for *any* failing case and counted it as passed, which hid three failures. Update mode now starts from a clean `expected/`, and only cases under `errors/` may fail.
- **Dogfood:** husk moved `normalizeCode` to a new `src/util/code.ts` and renamed `lineCol` in a copy of its own repo. The result typechecks and passes husk's full test suite.

**Tests:** 543 passing, with 38 fixtures. The 13 new move fixtures include all S1 cases (barrels and default exports, where TypeScript's refactor failed), NodeNext `.js`, path aliases, a new file in another directory, moving interdependent declarations together, types, export lists, move + rename, paste position and a self-import. All goldens were reviewed by hand.

**Not yet / next**
- M5: the evaluation-order safety model (R1–R4: TDZ, effect order, cycles, side-effect relocation). Today only a direct two-way import cycle is warned about. Plus the consistency service (`@param` ↔ signature, propagation to implementations and overloads).
- Moves don't yet report residual string references (`vi.mock("./a")`, dynamic `import("./a")`) (M6).
- A file emptied by moves is left in place, possibly with only imports.

## 2026-12-15 — M3 (apply engine), branch `m3-apply-engine`

**Built**
- `src/engine/workspace.ts`: an in-memory overlay over the project plus a TypeScript language service (tsconfig honoured, `allowJs` forced). It tracks original texts and file renames, and nothing touches the disk.
- `src/engine/locate.ts`: finds the declaration, member or parameter an op refers to, using the outline's grouping rules (overload groups, hidden implementations).
- `src/apply/rename.ts`: **batch renames against one snapshot** (so swaps and chains work), plus conflict checks TS doesn't do:
  - the new name visible in scope at any reference (`getSymbolsInScope`), except for swap partners;
  - two renames landing on the same name in one file;
  - a member name already present on the container, including inherited ones.
- `src/apply/arrange.ts`: reorders of top-level items and members. Items fill "slots", and each slot keeps its own leading whitespace. Comments directly above a declaration, and trailing same-line comments, travel with it. File headers, imports, re-exports and folded export lists never move. Overloads move together with their implementation.
- `src/apply/decledit.ts`: doc replace/add/remove, re-indented to the target; `export` / `export default` toggles.
- `src/apply/apply.ts`: the phase orchestrator (file renames → renames → exports → reorders → docs), mapping original identities to current ones.
- `src/apply/commit.ts`: dirty-tree guard, **two-phase atomic write** (all temp files first; any failure removes them and changes nothing), and `git mv` for tracked files.
- `src/util/unidiff.ts`: dependency-free unified diff for `--dry-run`, with a property test that applying the printed hunks reproduces the new text.
- `husk apply [--dry-run] [--force] [--json]`. After writing, outlines are regenerated.

**Findings and decisions**
- **Rename semantics** (spike S2b, in `docs/spikes/s1-move-to-file.md`):
  - Prefix/suffix text is on, so shorthand properties and destructuring keep the object shape (`{ id }` → `{ id: userId }`).
  - Aliases TS adds at export specifiers just to keep the old public name are dropped, and the rename cascades to that export's consumers. A husk rename changes the name everywhere.
  - Aliases the author wrote are kept.
- Default imports whose local name equals the old name follow a rename (TS behaviour); differently named default imports don't.
- `setExport` that would break importers (`export-in-use`) is refused. Changing a declaration exported through an `export { … }` list isn't supported yet.
- Moves are planned but refused at apply time (`move-not-supported-yet`) until M4.
- **Diff improvements found by fixture review:**
  - member renames now count when comparing other outline text (`Color.Red` → `Color.Crimson` elsewhere is accepted);
  - docs are compared modulo renames, so updating `{@link parse}` alongside the rename isn't a separate doc edit.
- Member notation is now TS-like everywhere: `Repo#find` (instance), `Repo.create` (static), `Repo.#rows` (private).

**Tests:** 451 passing.
- **Fixture harness** (`test/fixtures.test.ts`) with 25 cases in `rename/`, `reorder/`, `file/`, `doc/`, `export/`, `errors/`. Each successful case runs these oracles:
  - O1: golden tree;
  - O2: no new type errors;
  - O3: closure, i.e. re-outlining the result gives the edited outline modulo the plan's renames, with documented per-case exemptions (one: the shorthand-key case);
  - O5: idempotence;
  - O7: untouched files stay byte-identical.

  Error cases assert the exact message and that nothing was written. All goldens were reviewed by hand. `HUSK_UPDATE=1` regenerates them.
- **Apply command tests:**
  - dry-run writes nothing;
  - plan errors write nothing;
  - the dirty-tree guard and `--force`;
  - atomicity under an injected write failure (`HUSK_FAULT_AFTER_WRITES`);
  - `git mv` history;
  - CLI output.
- **Dogfood:** a dry run renaming `normalizeWs` finds all 11 references across 5 files of husk itself.

**Not yet / next**
- M4: moves (husk's own mover), import style, unused-import cleanup.
- M5: overload/implementation parameter propagation and `@param` consistency; propagation to interface implementations.
- Renaming a member onto a name a *subclass* already uses (which would create an accidental override) isn't detected yet.
- `--verify` (type-check before and after) is only implemented inside the test harness so far (M6).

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
