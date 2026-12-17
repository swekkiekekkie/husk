# Contributing to husk

Thanks for your interest! Bug reports, especially a small project and outline edit that make husk do the wrong thing, are the most valuable contribution.

## Reporting a bug

Please include:

- the husk version (`npm ls husk-refactor`) and Node.js version;
- a minimal source file or two, the outline edit, and what `husk plan` / `husk apply --dry-run` printed;
- what you expected instead.

If husk printed `internal-render` or `internal-edit-conflict`, the input that triggers it is all we need.

## Development setup

husk is written in TypeScript and runs directly on Node.js 22+ (type stripping), so there's no build step during development.

```sh
pnpm install
pnpm test            # the full suite (~900 tests, under two minutes)
pnpm typecheck
pnpm husk -- plan    # run the CLI from source
```

`pnpm build` compiles to `dist/` for publishing.

## Where things are

| Path | |
|---|---|
| `src/backend-api/` | The contract between the core and a language backend: the outline model, `SyntaxFrontend`, `Backend`. Imports nothing |
| `src/core/` | Everything that knows no language: outline sections, pre-pass and printing (`outline/`), node identity (`model/`), edited outline + current code → plan (`diff/`, `plan/`), the closure check (`checks/`), the write boundary (`write/`), config, scanning, hooks and the backend registry (`project/`). A test keeps it from importing a backend or TypeScript |
| `src/backends/typescript/syntax/` | The TypeScript frontend: rendering, the outline extractor, lexer, tokens, doc placement |
| `src/backends/index.ts` | The list of backends; importing it registers them |
| `src/apply/`, `src/engine/`, `src/check/` | The TypeScript engine, until it moves into its backend: renames, moves and imports, reorders, writing, `--verify`, residual references, the workspace, evaluation order |
| `src/commands/`, `src/cli/` | Commands and the CLI |
| `test/fixtures/` | End-to-end fixture projects (see below) |
| `docs/design/` | The design documents: brief, technical design, testing plan, progress log; `06` is the multi-language architecture |

The [technical design](docs/design/02-technical-design.md) explains the architecture and the reasoning behind it.

## Tests

Most behaviour is covered by **fixtures**: small projects in `test/fixtures/<area>/<case>/`, each with:

- `before/`: the project;
- `edit.husk`: the edited outline sections (`#hash` may be omitted, and the runner fills it in);
- `expected/plan.txt`, plus `expected/after/` (the resulting project) or `expected/errors.txt`;
- optionally `before/run.ts` (the project is run before and after, and its output must match), `case.json`, and `expected/report.txt` (warnings and notes).

Every successful fixture is also checked automatically:
- no new type errors;
- re-outlining the result gives the edited outline;
- `husk plan` is empty afterwards;
- untouched files stay byte-identical.

To add or update fixtures:

```sh
HUSK_UPDATE=1 pnpm vitest run test/fixtures.test.ts
```

Then **review every changed file under `expected/`** before committing. The goldens are only as good as that review.

### The real-world corpus ("refactor monkey")

```sh
pnpm corpus                                  # all repos, 10 seeds each
node test/corpus/run.ts --repo ky --seeds 50 # one repo, more seeds
```

This clones a few open-source repos, pinned by commit in `test/corpus/corpus.json`, into `.corpus-cache/`, without installing their dependencies. It then applies random refactors built with husk's own commands. A run fails on:
- a crash or an internal error;
- a new type error in the affected files;
- a non-empty plan afterwards.

Refusing is fine. Each failure prints a command that reproduces it. Please turn every real finding into a fixture.

## Releases

See [RELEASE.md](RELEASE.md). Pushing a `vX.Y.Z` tag publishes to npm and creates the GitHub release.

## Pull requests

- Keep changes focused, and add a fixture or unit test for every behaviour change.
- `pnpm typecheck` and `pnpm test` must pass.
- husk's error messages are part of its interface, for people and for AI agents: every error should say what to do instead.
