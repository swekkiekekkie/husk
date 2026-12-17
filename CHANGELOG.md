# Changelog

All notable changes to husk are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and husk uses [semantic versioning](https://semver.org/).

## [0.2.2] - 2026-12-17

Edits of declarations whose name repeats, outline edits that went unnoticed, and checks that the result matches the edit before anything is written. Internally, husk is now a core that knows no language plus one backend per language, TypeScript and JavaScript being the first. (0.2.1 was tagged but never published; its changes are here.)

### Fixed

- Edits of a declaration or member whose name repeats work, where 0.2.0 refused them: docs, `export`, members, parameters, moves and their order. Plans name declarations by identity, not by name.
- Moving `const a = 1, b = 2` rewired importers of the first name only.
- Moving a declaration into the file it imports from was refused as a name conflict.
- Renaming a declaration, member or parameter whose name is also a keyword (`get`, `type`, `delete`, …) was refused as an unsupported edit.
- A rewritten file lost its executable bit, and lines husk added to a CRLF file used LF. A byte order mark could end up after an added import.
- A source file that is a link was replaced by a copy, leaving the file it points to unchanged. That is now refused.
- Outline edits went unnoticed, and could be erased by the next refresh or apply: text after `${…}` in a template containing `//`, inside a regular expression, comments, and indentation inside a doc comment. Comment edits are refused now, and doc indentation is applied.
- A comment written in an outline between two declarations was ignored, and erased by the next refresh. It is refused now, like any edit husk can't apply.
- A file with a space in its path, a file that isn't UTF-8, or a line of code starting with `// @file` made `husk outline` fail for the whole project. Paths are quoted where needed, and a file husk can't outline gets an `// @unreadable` line.
- A move out of a section you left out of the outline was undone by `husk outline`.
- A section that was out of date but held no edits blocked every plan (`stale-section`). It is left out now, until `husk outline` refreshes it.
- After `husk apply`, a `postApply` formatter left the outlines out of date, and `postOutline` ran without being asked for.
- Moving the first declaration of a file below a file header comment, when the file still used it, failed with `internal-edit-conflict`.
- An import husk added to a file that had none used no file extension, even where the project's other imports have one and its module resolution requires it.

### Changed

- `husk plan --json`: each op carries `node` (or `nodes` for reorders), the id of the declaration it changes, and `rename` its `binding` index.
- A rename or move that would split declarations TypeScript treats as one symbol is refused (`merged-declaration`, `move-merged-declaration`). `duplicate-name` is gone.
- `[was path:name~2]` names the second declaration of a name in a file.
- `husk apply` refuses to edit files that aren't husk's source files, such as excluded tests that use a renamed name (`excluded-file`). `--allow-guarded`, a new flag for what husk refuses because it is rarely meant, allows it.
- A section counts as edited whenever its text differs from what husk printed, whitespace included, and is then kept by `husk outline` like any other edit.
- Comments next to a member move with it when members are reordered, and can't be edited in the outline.
- `postOutline` no longer runs when `husk apply` regenerates the outlines.
- Before writing, `husk apply` checks that outlining the result gives the edited outline (`closure-mismatch`), that a reorder only reorders and a doc edit only edits the doc (`unexplained-edit`), and that no file changed on disk in the meantime (`changed-during-apply`).
- `husk.config.json` accepts `languages`, with a block of options per language. Without it the project is TypeScript, as before.
- An outline section for a file no backend reads (`// @file notes.md`) is refused as `no-backend`.
- Outlines are byte-identical to those of 0.2.0 for files 0.2.0 could outline.

## [0.2.0] - 2026-12-17

Fixes for lost code, lost edits and writes outside the project. **Upgrading is recommended, and changes the outline format.**

### Upgrading

- Outlines get a second hash in each header (`#<source>.<body>`). husk reads 0.1.0 outlines; 0.1.0 refuses new ones, so upgrade everyone and CI together.
- Apply pending edits and run `husk outline` **before** upgrading. Afterwards run `husk outline` once and commit the result; until then `husk outline --check` reports every outline as stale. A 0.1.0 section that is already stale is kept as a `section-conflict`; `husk reset` clears them all.

### Security

- Section headers, links and config could make husk write, overwrite or delete files outside the project, in `.git` and in `node_modules`, including on a plain `husk outline`. A crafted header could also put code into import statements, and a file name could run a command through a hook that puts quotes around `{files}`.

### Fixed

- Reordering deleted or duplicated code where a name repeats, and could fuse or comment out code where separators or comments didn't survive the new order (notably enum members).
- Edits of a declaration or member whose name repeats were applied to another one.
- Files that aren't UTF-8 were corrupted.
- A write that failed partway left files changed while reporting that nothing was.
- `husk outline` discarded edits in sections whose source or options had changed or whose file was gone.
- Outlines under dot directories were written and never read.
- A `@param` rename inside a class or interface silently dropped the other edits to it.
- The evaluation-order check missed reads of a value that shares its name with a type.

### Changed

- New refusals: `duplicate-name`, `unsafe-path`, `not-utf8`, and `cannot-reorder` for orders that would break code. A few edits that happened to work before are now refused, such as renaming or moving a declaration whose name repeats.
- Projects whose refactors edit files above the root need to run husk from a root that contains them.
- When moved code needs a name that a file declares more than once, every declaration of it is exported (reported as `export-added`).
- Hooks that use `{files}` are skipped for file names with shell syntax.
- `outlineDir` can no longer be the project root or inside `node_modules`.
- New diagnostics: `section-conflict`, `outline-write-failed`.
- `husk rename`, `mv` and `reorder` no longer save edits into stale sections.

### Known issues

- Some bugs are still open, including ones that can change behavior without a warning. See [known bugs](https://github.com/swekkiekekkie/husk/blob/master/docs/limitations.md#known-bugs).

## [0.1.0] - 2026-12-15

First release.

### Added

- **Outlines:** a compact way to read a codebase. `husk outline` generates body-free outlines of a JS/TS codebase, keeping signatures exactly as written plus doc comments. Four layouts (`packed`, `per-dir`, `per-file`, `single`), committed or ephemeral mode, and `--check` for CI and hooks.
- **Plans:** `husk plan` turns edited outlines into operations:
  - renames of declarations, members and parameters (`[was]` markers);
  - moves between files and into new files;
  - reorders of declarations and members;
  - file renames;
  - doc edits;
  - export toggles.

  Edits that aren't safe or expressible are refused, with a concrete fix.
- **Apply:** `husk apply` carries the plan into the code with the TypeScript language service:
  - imports, re-exports and barrels rewired;
  - specifier style preserved;
  - code moved byte for byte;
  - atomic writes, `git mv` for file renames;
  - `--dry-run`, and a dirty-tree guard.
- **Safety:**
  - name-clash detection;
  - evaluation-order checks (temporal dead zone, side-effect order, new import cycles, side effects moved between modules) with `--accept-risk`;
  - `--verify` type-checking;
  - residual-reference warnings.
- **Consistency:** `@param` tags and parameter names stay in sync; parameter renames propagate to interface implementations and overload implementations.
- **Commands:** `husk rename`, `husk mv` and `husk reorder` as outline edits; `husk show`; `husk init` with an optional pre-commit hook; `husk reset`.
- **Configuration:** `husk.config.json` with `pinnedFiles`, safety levels and hooks (`postApply`, `postOutline`), e.g. to regenerate API documentation.

[0.2.2]: https://github.com/swekkiekekkie/husk/releases/tag/v0.2.2
[0.2.0]: https://github.com/swekkiekekkie/husk/releases/tag/v0.2.0
[0.1.0]: https://github.com/swekkiekekkie/husk/releases/tag/v0.1.0
