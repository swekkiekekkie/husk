# Limitations and FAQ

## What husk doesn't do (yet)

husk restructures existing code. It deliberately doesn't write code:

- **No creating or deleting declarations, members or parameters.** Deletion is planned, but only when everything being deleted is unused.
- **No signature changes:** types, parameter lists and return types stay as they are.
- **Top-level statements stay in place.** Statements such as `app.use(router);` keep their position; declarations can move around them, subject to the [evaluation-order checks](safety.md#evaluation-order).
- **No function extraction or inlining.**
- **Only top-level declarations move.** Members can be renamed and reordered within their class, but not moved to another class.

Known gaps:

- **Emptied files are left in place.** When every declaration moves out of a file, the file remains, empty or with only imports. Delete it yourself.
- **CommonJS** (`require` / `module.exports`) isn't understood as imports and exports. husk is built for ES modules.
- **Moves across packages** in a monorepo aren't specially handled: imports are written as paths, and `package.json` dependencies aren't updated. Use `--verify`, and prefer moving within a package.
- **Docs of a second overload** can't be edited through the outline yet (only the first overload's doc is editable).
- **Destructured parameters** (`{ a, b }: Opts`) can't be renamed inside the pattern.
- **Renaming an interface or type-literal member** can't always reach object literals that match the type only through inference. husk detects this by type-checking automatically and refuses; rename those by hand.
- **Renaming onto a name a subclass already uses** (which creates an accidental override) is only caught by `--verify`. Renaming a method itself does carry over to overrides and interface implementations.
- **File-level doc comments** (a module overview at the top of a file, before the imports) don't appear in outlines yet.
- **husk uses its own TypeScript (6.0)** to parse and analyse code. Syntax newer than that isn't supported yet.

## Known bugs

husk doesn't detect these yet, so check the diff for them:

- **Name capture on moves.** Moved code can bind to a different thing of the same name in its new file (a local `class URL` in place of the global), and a moved declaration can capture uses in its target. `--verify` doesn't catch either when the types fit.
- **Relative `import("./x")`** inside moved code isn't rewritten, and can load another module.
- **Moving `const a = 1, b = 2`** rewires importers of the first name only. Use `--verify`.
- **Moving code that uses its file's default export** can write an invalid import. Use `--verify`.
- **Solution-style tsconfigs** (`references`) hide importers that use path aliases.
- **Reordering enum members** without explicit values changes their values.
- **Directives** such as `"use client"` can be reordered below code, where they stop working.
- **File mode, links and CRLF:** a rewritten file loses its executable bit, a linked source file is replaced by a regular one, and inserted lines use LF.
- **Comments inside import and export lists** that husk rewrites are dropped.
- **Some outline edits go unnoticed:** whitespace inside strings and doc comments, and text in some templates and regexes. Refreshing can revert them.
- **A moved declaration can return to its section** when you deleted that whole section and run `husk outline`.
- **A doc added to a declaration that shares its line** with the previous one doesn't attach to it.
- **Parameters that trade names** (`f(a, b)` to `f(b, a)`) are read as two renames.
- **A file path with a space,** or a verbatim line starting with `// @file`, fails `husk outline` for the whole project.

## FAQ

**Does husk reformat my code?**
No. Moved code is copied as written, and only the lines that must change are touched: renamed identifiers, rewired imports. If you use a formatter, running it after `husk apply` is harmless but usually unnecessary.

**Should I commit the outlines?**
Your choice. See [committed or ephemeral outlines](configuration.md#committed-or-ephemeral-outlines). Committed outlines are a handy, always-current overview of your codebase, and agents can read them without running anything.

**Can I edit outlines and code at the same time?**
Edit the code, then run `husk outline`. Sections you've already edited are kept; the others are refreshed. If you changed a file whose section you had also edited, husk keeps that section and reports a `section-conflict`, and you'll need to redo those edits in a fresh one.

**What happens to my outline edits after `apply`?**
They're applied, and the outlines are regenerated to describe the new code. The `[was …]` markers disappear because their job is done.

**Does it work with JavaScript?**
Yes: `.js`, `.jsx`, `.mjs` and `.cjs` files with ES module syntax. Renames of exported declarations are as precise as in TypeScript. Renames of object properties depend on how much TypeScript can infer.

**Does it work with React / JSX?**
Yes. Components are functions like any other; renaming one renames its JSX tags.

**How big a codebase can it handle?**
`husk outline` and `husk plan` only parse files, so they're fast. `husk apply` builds a TypeScript program once per run, the same cost as type-checking your project, and applies all operations in that one run.

**Why is the package called `husk-refactor`?**
The name `husk` was already taken on npm. The command is still `husk`.

**Is my code sent anywhere?**
No. husk runs entirely locally and makes no network requests.
