# Command reference

```text
husk init      create a configuration and the first outlines
husk outline   generate or refresh outlines
husk plan      show what the edited outlines would change
husk apply     carry the outline edits into the code
husk reset     discard unapplied outline edits

husk rename    rename a declaration or member (an outline edit)
husk mv        move declarations to another file (an outline edit)
husk reorder   move a declaration before or after another (an outline edit)
husk show      print the source of one declaration
husk --version print the installed version
```

husk looks for `husk.config.json` in the current directory and its parents. That directory is the project root, and all paths are relative to it. Without a config file, the current directory is the root and the defaults apply.

**Exit codes**

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Errors: in the outline, the plan, or while applying. Nothing was written, unless the message says otherwise (`write-failed` that could not be undone, `outline-write-failed`). |
| `2` | Outlines are stale (`husk outline --check`) |
| `3` | `--verify` found new type errors. Nothing was written. |
| `4` | Usage error (unknown command or flag, invalid configuration) |

Every diagnostic has the form `file:line:col severity code: message`, followed by `fix: …`. The [diagnostics reference](diagnostics.md) explains each code.

---

## `husk init`

```sh
husk init [--mode committed|ephemeral] [--layout per-file|per-dir|packed|single] [--hook]
```

Writes `husk.config.json` and generates the outlines.

| Option | |
|---|---|
| `--mode committed` (default) | Outlines go to `husk/` and are meant to be committed. |
| `--mode ephemeral` | Outlines go to `.husk/`, which is added to `.gitignore`. |
| `--layout <layout>` | How sections are grouped into outline files. See [Configuration](configuration.md#layout). Default: `packed`. |
| `--hook` | Committed mode only: installs a git pre-commit hook running `husk outline --check`. The hook lets commits through, with a note, when husk isn't installed. An existing hook is never overwritten. |

## `husk outline`

```sh
husk outline [--check] [--force] [--json]
```

Generates outlines for all source files, or refreshes them.

- Sections that hold **edits not yet applied** are kept exactly as they are; everything else is regenerated. An edited section whose source changed or disappeared is kept too, and reported as `section-conflict`, because its edits can no longer be applied as they are. See [stale sections](outline-format.md#stale-sections).
- The `postOutline` [hook](configuration.md#hooks) runs when outline files changed (by `husk outline` or `husk reset`, not by `husk apply`).
- If an outline file can't be read (it has syntax errors), `husk outline` stops, because it can't tell which sections hold edits. Fix the errors (`husk plan` lists them) or use `--force`.

| Option | |
|---|---|
| `--check` | Write nothing. Exit with `2` when any outline file is missing, stale or superfluous. Use this in CI or a pre-commit hook. |
| `--force` | Regenerate everything, discarding unapplied edits. Same as `husk reset`. |
| `--json` | Machine-readable result: files written, removed and unchanged, stale files, kept sections. |

## `husk plan`

```sh
husk plan [--json]
```

Compares the outlines with the code and prints the operations `husk apply` would perform, or the errors that prevent them:

```console
husk plan: 3 ops, 0 errors, 0 warnings
  file         src/user.ts → src/users/service.ts
  rename       src/users/service.ts:getUser → fetchUser
  move         src/users/service.ts:normalize → src/util/text.ts
```

Operations name their subject by its original file and name. Members are written `Class#member` (instance), `Class.member` (static) or `Class.#member` (private).

`husk plan` only parses, so it is fast. Checks that need the type checker (name clashes, `--verify`) happen in `husk apply`, which also runs them on `--dry-run`.

| Option | |
|---|---|
| `--json` | The plan as JSON: `{ ops: [...], diagnostics: [...] }` |

## `husk apply`

```sh
husk apply [--dry-run] [--verify[=full]] [--accept-risk] [--force] [--allow-guarded] [--json]
```

Carries the outline edits into the code, then regenerates the outlines.

1. The plan is computed; if it has errors, nothing happens.
2. All operations are carried out in memory: file renames, renames, moves, export changes, reorders, docs.
3. Safety checks run: name clashes, [evaluation order](safety.md#evaluation-order), residual references, and type errors with `--verify`.
4. All files are written. If a write fails, the ones already written are restored.
5. Outlines are regenerated, and the `postApply` [hook](configuration.md#hooks) runs, if configured.

| Option | |
|---|---|
| `--dry-run` | Print the unified diff of every change, and write nothing. |
| `--verify` | Type-check the changed files and the files importing them, before and after. Refuse (exit `3`) if the refactor would introduce type errors. |
| `--verify=full` | Like `--verify`, for the whole project. |
| `--accept-risk` | Apply even though there are evaluation-order risk warnings. See [Safety](safety.md#accepting-risks). |
| `--force` | Apply even when files husk would change have uncommitted modifications. |
| `--allow-guarded` | Allow what husk refuses because it is rarely meant: editing files that aren't husk's source files, such as excluded tests that use a renamed name. Each is still reported as a warning. Writing into `.git`, `node_modules`, the outline directory or the config is never allowed. |
| `--json` | The full result as JSON: plan, applied operations, diff, files written and renamed, diagnostics. |

husk uses `git mv` for renamed files that git tracks, so history follows them.

## `husk reset`

```sh
husk reset [--json]
```

Discards all unapplied outline edits by regenerating every outline from the code.

## `husk rename`

```sh
husk rename <file>#<name> <newName>
husk rename <file>#<Class>.<member> <newName>
```

Edits the outline: writes `newName[was name]` at the declaration or member, then prints the resulting plan. Nothing is applied.

- Renaming an already renamed declaration keeps the original old name.
- Like `mv` and `reorder`, it refuses to edit a stale section (run `husk outline` first), and a name that the file declares more than once.
- A getter and setter pair is renamed together.

```sh
husk rename src/user.ts#getUser fetchUser
husk rename src/repo.ts#Repo.find findById
```

## `husk mv`

```sh
husk mv <file>#<name>[,<name>…] <toFile> [--after <name>]
```

Edits the outline: cuts the declarations (with their doc comments) and pastes them into `toFile`'s section, at the end or after `--after <name>`. If `toFile` has no section yet, it becomes a new file. Prints the resulting plan.

```sh
husk mv src/utils.ts#slugify,capitalize src/lib/text.ts
husk mv src/utils.ts#formatDate src/lib/date.ts --after parseDate
```

## `husk reorder`

```sh
husk reorder <file> <name> --before <name>
husk reorder <file> <name> --after <name>
```

Edits the outline: moves a declaration before or after another one in the same file. Prints the resulting plan.

## `husk show`

```sh
husk show <file>#<name>
husk show <file>#<Class>.<member>
```

Prints the real source of one declaration (including its doc comment, overloads and implementation), preceded by its location. It's the quickest way for you or an agent to read one function body while working from the outline.

```console
$ husk show src/lib/date.ts#formatDate
// src/lib/date.ts:1
/** Formats a date as YYYY-MM-DD. */
export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
```
