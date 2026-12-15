# Using husk with AI agents

husk was designed for coding agents. Restructuring code by editing files directly is one of the most expensive and error-prone things an agent does: to move a function, it has to re-emit the whole function, then find and fix every importer. With husk, the agent edits a small outline, and the mechanical work is done deterministically.

## Reading before changing

Before an agent changes code, it needs to understand it, and reading source files is expensive. Outlines give an agent the shape of a whole directory in one file (`src/api.dir.husk`): signatures, types and docs, without implementation details. That's usually enough to decide what to do. `husk show <file>#<name>` fetches a single body when the details matter. See [Reading code with husk](reading.md).

## Why it works well for agents

- **The outline is ordinary TypeScript syntax.** Models already read and write it fluently, so no new language needs explaining.
- **Edits are tiny.** Moving a 100-line function is a few lines in the outline. Renaming a symbol used in 40 files is one marker.
- **The outline doubles as a map.** It's a compact view of the whole codebase's structure, about a quarter of the code's size, which is useful context on its own.
- **Errors are written for agents.** Every error says exactly what to write instead, so agents recover from mistakes without guessing.
- **Nothing is destructive by accident.** An outline that was cut short or a misremembered name produces an error, not lost code.

## Instructions for your agent

Copy this into your `CLAUDE.md`, `AGENTS.md`, `.cursor/rules`, `.github/copilot-instructions.md` or equivalent:

````markdown
## Understanding the codebase: read the outlines first

`husk/` holds outlines of all source code: signatures and doc comments, no bodies, one
`<dir>.dir.husk` file per directory. Read the outline of a directory before reading its
source files. To read one implementation, run `npx husk show <file>#<name>`.

## Restructuring code: use husk

To move, rename or reorder top-level declarations, rename class/interface/enum members or
parameters, rename or move files, or edit doc comments, do NOT edit the source files directly.
Use husk instead:

1. Run `npx husk outline` (outlines live in `husk/`, or `.husk/` if git-ignored).
2. Edit the `.husk` outline files. They are TypeScript with bodies shown as `{…}`.
   - Rename: write the new name followed by `[was oldName]`, e.g.
     `export function fetchUser[was getUser](id: string) {…}`. Members too.
     Parameters can be renamed without a marker.
   - Move: cut the declaration (with its doc comment) and paste it into another
     `// @file <path>` section. For a new file, add `// @file <new/path.ts>` (no hash).
   - Rename a file: `// @file <new/path.ts> [was <old/path.ts>] #<keep the hash>`.
   - Reorder: move declarations within their section.
   - Never change types, bodies or initializers, and never delete declarations:
     husk refuses those edits.
   - Don't write imports: husk manages them.
   For single operations you can use commands instead of editing:
   `npx husk mv <file>#<name>[,<name>] <toFile>`, `npx husk rename <file>#<name> <newName>`,
   `npx husk reorder <file> <name> --before <name>`.
3. Run `npx husk plan` and fix any errors it reports (each error says how).
4. Run `npx husk apply --verify`. If it reports evaluation-order risks, explain them to me
   before re-running with `--accept-risk`.
5. Report any `residual-reference` warnings: husk does not edit strings or docs.

Use `npx husk show <file>#<name>` to read the source of a single declaration.
````

## Recommended workflow

1. **Start from a clean working tree.** husk refuses to modify files with uncommitted changes, and a clean tree makes the refactor one reviewable diff.
2. **Let the agent read the outline first.** For a "reorganize this module" task, the outline is usually all the context the agent needs. When it needs a specific function body, `husk show` prints just that.
3. **Plan, then apply.** `husk plan` is cheap; agents can iterate on the outline until the plan is what they intend.
4. **Use `--verify`** when an agent drives husk.
5. **Keep refactors focused.** Several smaller refactors, each committed, are easier to review than one big one.

## Example prompts

> Use husk to split `src/utils.ts` into modules by topic under `src/lib/`. Keep names, but rename any functions with abbreviated names to full words.

> Use husk to move everything that touches the database out of `src/routes/*.ts` into `src/db/`, one file per table.

> Our naming is inconsistent: some fetchers are `getX`, some `loadX`, some `fetchX`. Use husk to rename all of them to `fetchX`.

> Read `husk/src/api.dir.husk` and add TSDoc to every exported function that has none. Then apply with husk.

## Machine-readable output

`husk outline`, `plan`, `apply`, `reset` and the edit commands (`rename`, `mv`, `reorder`) accept `--json`. `husk plan --json` returns `{ ops, diagnostics }`. Each diagnostic has:
- `severity` and `code`;
- `message` and `fix`;
- `file`, `line` and `col`.

The exit codes are listed in the [command reference](commands.md).
