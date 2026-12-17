# Safety

A refactoring tool that's right 99% of the time is a tool you have to double-check 100% of the time. husk is designed never to lose code, never to do something other than your edit, to refuse what it knows is unsafe, and to list what it can't know. It doesn't fully get there yet: read [known bugs](limitations.md#known-bugs), and review the diff.

This page explains what husk checks and how to read its warnings.

- [Before anything is written](#before-anything-is-written)
- [Name clashes](#name-clashes)
- [Evaluation order](#evaluation-order)
- [Accepting risks](#accepting-risks)
- [Type checking with `--verify`](#type-checking-with---verify)
- [Residual references](#residual-references)
- [What husk cannot see](#what-husk-cannot-see)

## Before anything is written

- **Edits are explicit.** A renamed declaration needs a `[was]` marker. A declaration missing from the outline is an error, never a deletion. An edit husk can't apply exactly (a changed type, a filled-in body) is refused.
- **Outlines must be current.** If a file changed after its outline was generated, edits in that section are refused (`stale-section`).
- **Your work in progress is protected.** `husk apply` refuses to modify files with uncommitted changes (`dirty-tree`), so every refactor is a single diff you can review or revert. `--force` overrides this.
- **All or nothing.** Every change is computed in memory first. If a write fails, what was already written is put back. Should that fail too, the message says what is left changed and where husk kept the originals (`*.husk-bak-*`). This doesn't cover a process that is killed while it writes.
- **Writes stay in the project.** husk refuses to write outside the project root (also through links), into `.git` or `node_modules`, or to a new path that is taken or isn't a source file of the project (`unsafe-path`). Outline files and config come with a repository, so husk doesn't trust the paths in them. [Hooks](configuration.md#hooks) are the exception: they are commands from the repository's config, and husk runs them.
- **Only UTF-8 is rewritten.** A file in another encoding is never changed. A refactor that would have to change one is refused (`not-utf8`).
- **Only husk's own source files are edited.** A rename that would reach a file outside `include`, or excluded, is refused (`excluded-file`), unless you pass `--allow-guarded`.
- **Files keep their form.** Line endings (LF or CRLF), a byte order mark and the file's mode stay as they were. A source file that is a link is never replaced by a copy; a refactor that would rewrite one is refused (`unsafe-path`).
- **Nothing changes under husk's feet.** If a file changes on disk while husk applies, nothing is written (`changed-during-apply`).
- **The result is checked against your edit.** Before writing, husk outlines the result and compares it with the edited outline: the same declarations and members, in the same order, with the same names, `export` and docs. Code may differ only where a rename or a move had to change it. Anything else is a husk bug, and nothing is written (`closure-mismatch`).
- **A reorder is a permutation.** If putting declarations or members in the new order would merge, swallow or lose any of them, it is refused (`cannot-reorder`). husk also checks that the result is exactly the old code in another order, and that a doc edit changes only the doc (`unexplained-edit`).
- **`--dry-run`** shows the exact diff without writing.

## Name clashes

The TypeScript language service can rename symbols, but it doesn't check whether the new name collides with something. husk does, in every file the rename touches:

- a different declaration with that name is already visible at one of the references (`name-conflict`);
- two renames would end up with the same name in one file;
- a class, interface or enum already has a member with that name (including inherited members);
- a moved declaration, or a name it brings along, would land in a file that already declares that name (`move-name-conflict`).

husk also refuses changes that can't be carried out completely:

- **renaming a member that implements or overrides something outside the project**, e.g. a class's `name` overriding `Error.name`, even through your own base classes, because the other side can't be renamed;
- **moving a `let` that other code reassigns**, because it would become an assignment to an import;
- **moving JSX into a `.ts` file.**

**Renaming members of interfaces and type literals** is checked automatically. TypeScript can't follow every object literal that matches a type only structurally, e.g. one returned through a generic function. So after such a rename, husk type-checks the affected files even without `--verify`, and refuses if a literal was missed, naming it.

## Evaluation order

Moving or reordering top-level code can change what happens when a module loads, even though every function still exists and every import resolves. husk analyses what each top-level declaration reads *while the module loads*. That analysis follows calls to functions in the same module and `new` on same-module classes, and ignores function bodies that only run later. husk then compares the module before and after the refactor. Only problems your refactor *introduces* are reported.

**Reading a variable before it's initialized: always an error.**

```ts
export const total = 100 * (1 + rate);   // moved above `rate`
export const rate = 0.2;
```

```console
src/a.ts error eval-tdz: total reads rate while src/a.ts loads, but rate would now be declared after it
  fix: keep rate above total in the outline
```

This also catches indirect reads, such as `config = load()` where `load` reads a constant declared further down (`config reads defaults (through load())`). Function declarations are hoisted, so reordering them is always fine.

**Risks: warnings that must be accepted** (configurable, see [Safety levels](configuration.md#safety-levels)):

| Warning | What changed | Why it can matter |
|---|---|---|
| `eval-effect-order` | Two declarations with side effects while the module loads (`const a = register("a")`) swapped order. | The side effects now happen in the other order. |
| `import-cycle` | The refactor created a new import cycle between modules. Type-only imports don't count. | In a cycle, one module can see the other's exports before they're initialized. |
| `eval-side-effect-moved` | A declaration with a side effect moved to another module. | The side effect now happens when *that* module is first imported, or never, if nothing imports it. |

## Accepting risks

With `"strict": true` (the default), any of these warnings stops `husk apply`:

```console
src/a.ts warning eval-effect-order: src/a.ts: second now runs before first; both have side effects when the module loads, so their order may matter
  fix: keep first above second in the outline, or accept the risk
error risk-not-accepted: 1 evaluation-order risk(s) above could change how the code behaves; nothing was written
```

Review what's reported (`husk apply --dry-run` shows the full diff). If it's what you intended, run:

```sh
husk apply --accept-risk
```

Import cycles created by moves are the most common case. They're often harmless, but it's worth thinking about them for a moment rather than discovering them at runtime.

## Type checking with `--verify`

```sh
husk apply --verify          # changed files and the files importing them
husk apply --verify=full     # the whole project
```

husk type-checks the result in memory and compares it with the type errors that existed before. New errors stop the refactor (exit code `3`) and nothing is written.

husk's own checks are designed to make this rare, but `--verify` is a cheap second line of defence. It's recommended whenever an agent drives husk. One thing it catches that husk's name-clash check doesn't: renaming a base-class method onto a name a subclass already uses, which creates an incompatible override.

## Residual references

Some references are invisible to the type checker. husk lists the ones it can find as `residual-reference` warnings. It never edits them:

- string literals containing an old name, such as dependency-injection tokens, reflection or test names;
- `vi.mock("./old")`, `jest.mock(…)`, `import("./old")` and `require("./old")` pointing at a renamed file, or at a module that declarations were moved out of;
- old names and paths in documentation and configuration files (`.md`, `.json`, `.yml`, `.html`, …).

And when code moves into or out of a file with `// @ts-nocheck`, husk warns (`ts-nocheck-boundary`). That code is now type-checked for the first time, or no longer checked at all.

```console
src/app.test.ts:2:1 warning residual-reference: vi.mock("./user") refers to src/user.ts, which was renamed to src/users.ts; husk does not edit strings, so check it
```

## What husk cannot see

- **Code outside the project.** Consumers of a published package aren't updated when you rename its exports.
- **Dynamic access**, such as `obj[name]` with computed names, `eval`, or string-based lookups that aren't string literals.
- **Untyped JavaScript members.** Renaming a property of an object in plain JavaScript is only as precise as TypeScript's inference.
- **Runtime behaviour beyond module loading.** husk keeps what runs when a module loads safe, but it doesn't run your tests. Run them after every refactor, as you would after any change.
