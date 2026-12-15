# Changelog

All notable changes to husk are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and husk uses [semantic versioning](https://semver.org/).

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

[0.1.0]: https://github.com/swekkiekekkie/husk/releases/tag/v0.1.0
