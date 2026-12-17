# Getting started

This guide takes you from installation to your first applied refactor. It takes about five minutes.

## 1. Install

husk needs **Node.js 22 or newer**. Add it to your project:

```sh
npm install --save-dev husk-refactor
```

The command is `husk`; inside a project run it as `npx husk`. The examples below write just `husk`.

husk brings its own TypeScript (it does not use your project's version), and reads your `tsconfig.json` for module resolution, path aliases and JSX settings. Plain JavaScript projects work too; no `tsconfig.json` is needed.

## 2. Initialize

Start from a clean working tree (commit or stash your changes), then run:

```sh
husk init
```

```console
wrote husk.config.json
outlines: 12 written to husk/
```

That creates `husk.config.json` and a `husk/` directory with outline files. By default, outlines are meant to be committed alongside the code. They're readable documentation of your codebase's structure, and a CI check can keep them fresh.

If you'd rather generate outlines only when you need them:

```sh
husk init --mode ephemeral      # outlines go to .husk/, which is added to .gitignore
```

See [Configuration](configuration.md#committed-or-ephemeral-outlines) for the trade-off.

## 3. Read an outline

Outlines are useful before you change anything: they're the quickest way to see what a codebase contains. See [Reading code with husk](reading.md).

Outline files are named after what they cover:

| File | Covers |
|---|---|
| `husk/src/api.dir.husk` | all files directly in `src/api/` |
| `husk/src/big-module.ts.husk` | one large file |
| `husk/outline.husk` | everything (the `single` layout) |

Open one. Each source file is a *section*:

```ts
// @file src/user.ts #3f9c1a7e.91b2c0de
/** Loads a user by id. Throws if missing. */
export async function getUser(db: Db, id: string): Promise<User> {…}

export const DEFAULT_PAGE_SIZE = 50;

export class UserService {
  constructor(private db: Db) {…}
  /** Paged listing. */
  list(page?: number): Promise<User[]> {…}
}
```

One `.dir.husk` file shows everything a directory provides: every function, class and type, with its documentation and exact signature. That's often all you need to understand a part of the codebase, or to point an AI agent at. When you need one implementation, `husk show src/user.ts#getUser` prints it.

The outline is TypeScript syntax with two additions:
- **`{…}`** marks a stripped body or a long initializer;
- **`[was …]`** marks a rename.

Imports aren't shown, because husk manages them. The two hashes after the path let husk tell whether the file changed since the outline was written, and whether the section was edited.

## 4. Edit

Change the outline the way you want the code to be. A few examples:

**Rename**: write the new name followed by `[was oldName]`:

```ts
export async function fetchUser[was getUser](db: Db, id: string): Promise<User> {…}
```

**Move**: cut a declaration (with its doc comment) and paste it into another section. To create a new file, add a section header without a hash:

```ts
// @file src/config/paging.ts
export const DEFAULT_PAGE_SIZE = 50;
```

**Reorder**: move declarations up or down within a section, or members within a class.

**Rename a file**: put `[was <old path>]` in its section header:

```ts
// @file src/users/service.ts [was src/user.ts] #3f9c1a7e.91b2c0de
```

**Edit docs**: change the `/** … */` comments.

The [outline format](outline-format.md) page lists everything you can change.

You can also let husk make the edit for you:

```sh
husk rename src/user.ts#getUser fetchUser
husk mv src/user.ts#DEFAULT_PAGE_SIZE src/config/paging.ts
```

## 5. Check the plan

```sh
husk plan
```

```console
husk plan: 2 ops, 0 errors, 0 warnings
  rename       src/user.ts:getUser → fetchUser
  move         src/user.ts:DEFAULT_PAGE_SIZE → src/config/paging.ts
```

If husk can't apply an edit, the plan says why and how to fix it:

```console
husk/src.dir.husk:14:1 error unsupported-edit: getUser was changed in a way husk cannot apply (`string` became `number`); only names, docs, export, position and file can change
  fix: restore the original text: export async function getUser(db: Db, id: string): Promise<User> {…}
```

`husk plan` is fast: it doesn't build a TypeScript program. Run it as often as you like.

## 6. Preview and apply

See the exact changes, type-checked, without writing anything:

```sh
husk apply --dry-run --verify
```

Then apply:

```sh
husk apply
```

```console
rename  src/user.ts:getUser → fetchUser (14 references)
move    src/user.ts:DEFAULT_PAGE_SIZE → src/config/paging.ts
applied: 6 file(s) written, 0 renamed; outlines regenerated
```

husk writes all files at once. It refuses to start if any file it would change has uncommitted modifications, so the refactor is always a single, reviewable diff. Review it with `git diff`, run your tests, and commit.

The outlines are regenerated after `apply`, so they're ready for the next refactor.

## 7. Keep outlines fresh (committed mode)

When you commit outlines, check in CI or a pre-commit hook that they match the code:

```sh
husk outline --check      # exits with code 2 when outlines are stale
```

`husk init --hook` installs a pre-commit hook that does this. It never blocks a commit just because husk isn't installed on that machine.

After changing code by hand, refresh the outlines with:

```sh
husk outline
```

`husk outline` keeps sections with pending edits as they are and refreshes everything else. If the code under an edited section changed, it still keeps the section, and reports a `section-conflict` for you to resolve. To discard pending edits, use `husk reset`.

## Next steps

- [Reading code with husk](reading.md): outlines as a map of your codebase.
- [Documentation with husk](documentation.md): edit JSDoc/TSDoc in outlines, and regenerate your docs with a hook.
- [Using husk with AI agents](ai-agents.md): let your coding agent do the restructuring.
- [Safety](safety.md): what husk checks, and what `--accept-risk` is for.
- [Command reference](commands.md).
