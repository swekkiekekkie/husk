# Configuration

husk reads `husk.config.json` from the project root: the nearest directory, upward from where you run husk, that contains one. All options are optional. Unknown options are rejected, so typos don't go unnoticed.

`husk init` adds a `$schema` reference, so editors such as VS Code offer completion and validation for every option:

```jsonc
{
  "$schema": "./node_modules/husk-refactor/schema.json",
  "mode": "committed",          // or "ephemeral"
  "outlineDir": "husk",         // default: "husk" (committed) or ".husk" (ephemeral)
  "layout": "packed",           // "per-file" | "per-dir" | "packed" | "single"
  "packed": { "maxSectionsPerFile": 30, "maxLinesPerFile": 400, "soloAboveLines": 150 },
  "tsconfig": "tsconfig.json",
  "include": ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
  "exclude": [],
  "maxInitChars": 60,
  "maxStmtChars": 80,
  "pinnedFiles": [],
  "evalOrder": { "effectOrder": "warn", "crossModule": "warn" },
  "strict": true,
  "hooks": { "postApply": [], "postOutline": [] }
}
```

## Committed or ephemeral outlines

| | `"mode": "committed"` (default) | `"mode": "ephemeral"` |
|---|---|---|
| Outline directory (`outlineDir`) | `husk/`, tracked by git | `.husk/`, git-ignored |
| Kept fresh by | `husk outline --check` in CI or a pre-commit hook | regenerating when you need them (`husk outline`) |
| Good for | outlines as browsable documentation of the code's structure; agents can read them without running anything | keeping the repository free of generated files |

The two modes are deliberately exclusive. Committing outlines without keeping them fresh would make them misleading. Whichever you choose, `husk apply` regenerates outlines after every refactor.

## Layout

How sections are grouped into outline files. It's purely about convenience: husk reads all outline files together, and sections can be moved between them freely.

| Layout | Files |
|---|---|
| `packed` (default) | One file per directory (`src/api.dir.husk`). Large directories are split into parts (`src/api.1.dir.husk`, …), and large source files get their own outline (`src/big.ts.husk`). |
| `per-dir` | One file per directory, never split. The project root's files go into `_root.dir.husk`. |
| `per-file` | One outline file per source file (`src/a.ts.husk`). |
| `single` | Everything in `outline.husk`. Convenient for small projects and for agents. |

`packed` limits, measured in outline lines:
- `maxSectionsPerFile`: at most this many sections per outline file;
- `maxLinesPerFile`: split a directory's outline when it gets longer than this;
- `soloAboveLines`: a source file whose outline is longer than this gets its own outline file.

## Which files

| Option | Default | |
|---|---|---|
| `include` | all `.ts .tsx .mts .cts .js .jsx .mjs .cjs` files | Globs, relative to the root. |
| `exclude` | `[]` | Extra globs to skip. `node_modules`, `dist`, `build`, `coverage`, `.git`, `*.d.ts` and the outline directory are always skipped. New files must match `include` and not `exclude`. `husk apply` refuses to edit other files unless you pass `--allow-guarded`. |
| `tsconfig` | `"tsconfig.json"` | Used for module resolution, path aliases, JSX and compiler options. If it's missing, sensible defaults apply. |
| `languages` | `{ "typescript": {} }` | The languages of the project, each with its own options. TypeScript and JavaScript are the only language for now; `"languages": { "typescript": { "tsconfig": "tsconfig.app.json" } }` takes precedence over the top-level `tsconfig`. Files of a language that isn't listed aren't outlined. |

`outlineDir` must be a directory of its own inside the project: not the root, not in `.git` or `node_modules`, and without links inside it.

## Outline detail

| Option | Default | |
|---|---|---|
| `maxInitChars` | `60` | Initializers longer than this, or spanning several lines, are shown by shape: `{…}`, `[…]`, `call(…)`, `…`. |
| `maxStmtChars` | `80` | Top-level statements longer than this are summarized. |

Changing these makes existing outlines stale, so regenerate them with `husk outline`. Sections with unapplied edits become conflicts, so apply those first.

## Pinned files

```json
{ "pinnedFiles": ["app/**/page.tsx", "app/**/layout.tsx", "pages/**/*.tsx"] }
```

Some file paths carry meaning, for example routes in file-based routing frameworks. For pinned files, husk refuses to:
- rename or move the file;
- move its default export to another file.

It also warns when the default export is renamed.

## Safety levels

```json
{ "evalOrder": { "effectOrder": "warn", "crossModule": "warn" }, "strict": true }
```

| Option | Values | Controls |
|---|---|---|
| `evalOrder.effectOrder` | `"warn"` · `"error"` · `"off"` | Declarations with side effects that change their relative order within a module. |
| `evalOrder.crossModule` | `"warn"` · `"error"` · `"off"` | New import cycles, and side effects that move to another module. |
| `strict` | `true` · `false` | When `true`, warnings from these checks stop `husk apply` until you pass `--accept-risk`. When `false`, they're reported and the refactor is applied. |

Reading a variable before it's initialized (`eval-tdz`) is always an error. See [Safety](safety.md#evaluation-order) for what each check means.

## Hooks

```json
{ "hooks": { "postApply": "npx typedoc", "postOutline": ["…", "…"] } }
```

Shell commands that husk runs after it changes files. Each hook is a command, or an array of commands run in order, in the project root.

| Hook | Runs after |
|---|---|
| `postApply` | `husk apply` has written its changes. The outlines are regenerated after it, so a formatter it runs doesn't leave them out of date |
| `postOutline` | `husk outline` or `husk reset` wrote or removed outline files. Not when `husk apply` regenerates them: husk runs no project hooks for a refresh it does by itself |

- `{files}` in a command is replaced by the changed files, shell-quoted; they're also in `HUSK_FILES`, one per line. Don't put quotes around `{files}`: that undoes husk's quoting. If a file name contains shell syntax (quotes, `;`, `&`, `|`, `<`, `>`, `$(`, `${`), a hook that uses `{files}` is skipped with a `hook-failed` warning; use `HUSK_FILES` for those.
- Hooks run commands from the repository's config. Don't run husk on a repository you don't trust without reading them.
- Hooks don't run for `--dry-run` or `--check`.
- A failing hook is reported as a `hook-failed` warning.

The typical use is regenerating API documentation; see [Documentation with husk](documentation.md).
