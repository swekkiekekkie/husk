# Documentation with husk

Doc comments (JSDoc, TSDoc) are documentation that lives in the code. That keeps them close to what they describe, but makes them tedious to work on: to review or rewrite the documentation of a module, you scroll through every function body in between.

A husk outline puts every doc comment directly next to the signature it describes, with the implementation stripped away. That makes the outline a comfortable place to write, review and revise API documentation. When you're done, `husk apply` writes your changes back into the source, and a hook can regenerate your documentation site.

## Editing doc comments in the outline

In the outline, a doc comment sits above its declaration or member, exactly as in the source:

```ts
// @file src/users.ts #3f9c1a7e.91b2c0de
/** Loads a user. */
export async function getUser(db: Db, id: string): Promise<User> {…}

export class UserService {
  /** Paged listing. */
  list(page?: number): Promise<User[]> {…}
}
```

Change it the way you want the documentation to read:

```ts
/**
 * Loads a user by id.
 *
 * @param db - The database to read from.
 * @param id - The user's id.
 * @returns The user.
 * @throws {NotFoundError} When no user has that id.
 */
export async function getUser(db: Db, id: string): Promise<User> {…}

export class UserService {
  /**
   * Lists users, 50 per page.
   * @param page - Zero-based page number. Defaults to the first page.
   */
  list(page?: number): Promise<User[]> {…}
}
```

```console
$ husk plan
husk plan: 2 ops, 0 errors, 0 warnings
  doc          src/users.ts:getUser
  doc          src/users.ts:UserService#list
```

`husk apply` writes the comments into the source, indented to fit, and touches nothing else. You can:

- **edit, add or remove** doc comments on top-level declarations and on class, interface and enum members;
- **combine** doc edits with any other edit. A declaration that moves to another file takes its documentation along.

husk keeps documentation consistent with the code:

- **Parameters and `@param` tags stay in sync.** Rename a parameter, and its `@param` tag follows. Rename only the tag, and husk renames the parameter. If you rename both to different names, husk asks you to make them agree.
- **`{@link}` references follow renames.** `{@link parseDate}` becomes `{@link parseISODate}` everywhere when the function is renamed.

Doc comments on the *second and later* overload of a function can't be edited through the outline yet; only the first overload's doc can.

## Regenerating documentation with hooks

husk can run commands after it changes files. Use them to rebuild generated documentation whenever the code or its comments change:

```json
{
  "hooks": {
    "postApply": "npx typedoc"
  }
}
```

| Hook | Runs after |
|---|---|
| `postApply` | `husk apply` has written its changes. The outlines are regenerated after it, so a formatter it runs doesn't leave them out of date |
| `postOutline` | `husk outline` or `husk reset` wrote or removed outline files (not when `husk apply` regenerates them) |

A hook is a shell command, or an array of commands run in order, executed in the project root:

- `{files}` in the command is replaced by the files husk changed (shell-quoted, separated by spaces);
- the same list is in the `HUSK_FILES` environment variable, one per line;
- hook output goes to stderr, so `--json` output stays clean;
- hooks don't run for `--dry-run` or `husk outline --check`;
- a failing hook is reported as a `hook-failed` warning. husk's own changes have already been made at that point.

### TypeDoc

```json
{ "hooks": { "postApply": "npx typedoc --out docs/api src/index.ts" } }
```

### API Extractor and API Documenter

```json
{
  "hooks": {
    "postApply": [
      "npx tsc --emitDeclarationOnly --declaration --outDir temp/types",
      "npx api-extractor run --local",
      "npx api-documenter markdown --input-folder temp --output-folder docs/api"
    ]
  }
}
```

### Formatting changed files

Hooks work for anything that should follow a change. husk changes only the lines it must, but if you want your formatter to have the last word:

```json
{ "hooks": { "postApply": "npx prettier --write {files}" } }
```

## Outlines as lightweight documentation

Even without a documentation generator, committed outlines are useful documentation in their own right. They're always current (with `husk outline --check` in CI), they show the full public and private surface of every directory, and they're readable on GitHub without building anything. See [Reading code with husk](reading.md).

## Writing documentation with an AI agent

Documentation is a natural task for an agent working through husk. It sees signatures, types and existing docs without the noise of implementations, and its edits are applied without touching the code:

> Read `husk/src/api.dir.husk` and write TSDoc for every exported function in `src/api/` that has none. Use `npx husk show` when you need to see what a function does. Then run `npx husk apply`.

If an edit accidentally touches anything other than a comment, such as a type or a signature, `husk plan` refuses it and says what to restore.
