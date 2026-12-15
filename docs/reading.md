# Reading code with husk

Most of the time spent on a codebase goes into *reading* it, not changing it. Usually you need to know what a file or directory offers before you can decide what to do. Implementation details mostly get in the way of that.

A husk outline shows exactly that layer: every top-level declaration, with its signature as written and its documentation, and none of the bodies. That makes it the fastest way to get an overview of unfamiliar code, for a person or an AI agent.

## One file per directory

With the default `packed` layout, husk writes one outline file per directory:

```text
husk/
  src.dir.husk               ← everything directly in src/
  src/api.dir.husk           ← everything in src/api/
  src/api/handlers.ts.husk   ← one large file gets its own outline
  src/db.dir.husk
```

Open `src/api.dir.husk` and you see, in a single file, every function, class, type and constant that `src/api/` defines, with doc comments and exact signatures. On husk's own source, the `src/apply/` directory (9 files, 2,061 lines) reads as one 344-line outline.

What you see, and what you don't:

| Shown | Not shown |
|---|---|
| Function and method signatures, exactly as written (generics, overloads, return types) | Function and method bodies (`{…}`) |
| Classes with all their members | Long initializers (`{…}`, `[…]`, `call(…)`) |
| Interfaces, type aliases and enums, in full | Imports |
| JSDoc/TSDoc comments on declarations and members | Comments that aren't doc comments |
| Exported and non-exported declarations alike | |
| `export … from` re-exports (one `// @reexports` line) | |
| Top-level statements, briefly (`app.use(router);`) | |

To see one implementation, use `husk show`:

```sh
husk show src/api/users.ts#createUser
husk show src/db/repo.ts#Repo.find
```

## Choosing a layout for reading

Which layout suits you depends on how you read (see [Configuration](configuration.md#layout)):

- **`packed`** (default): one file per directory, with very large files split out. A good balance for browsing.
- **`per-dir`**: strictly one file per directory, however large.
- **`per-file`**: mirrors the source tree one-to-one; easiest to jump between source and outline.
- **`single`**: the whole codebase in one file, convenient to hand to an AI agent in one go for small and medium projects.

## Keeping outlines readable on GitHub

In `committed` mode (the default), outlines live in `husk/` and are committed with the code. A CI step or pre-commit hook running `husk outline --check` guarantees they're current. Anyone can then browse the structure of your codebase on GitHub, or review how a pull request changes the structure, by reading the diff of the outline files.

To get syntax highlighting for `.husk` files, see [Editor setup](editors.md).

## For AI agents

An outline is the cheapest way for an agent to understand a codebase before it changes anything:

- **Small.** On real-world projects, outlines are roughly 10 to 25% of the size of the code. They're smaller still for implementation-heavy code.
- **Complete about the interface.** Exact signatures and types mean the agent can write code that uses a module correctly without reading its internals.
- **Navigable.** One `.dir.husk` per directory lets an agent read the parts of the codebase it needs, and `husk show` fetches a single body when the details matter.

Point your agent at the outlines in its instructions, for example in `CLAUDE.md` or `AGENTS.md`:

```markdown
## Understanding the codebase
`husk/` holds outlines of all source code: signatures and doc comments, no bodies, one
`<dir>.dir.husk` file per directory. Read the outline of a directory before reading its
source files. To read one implementation, run `npx husk show <file>#<name>`.
```

The full instructions, including how to restructure code through husk, are in [Using husk with AI agents](ai-agents.md).

## Current limitations for reading

- **File-level doc comments** (a module overview at the very top of a file, before the imports) aren't shown yet. Only comments attached to declarations are.
- **Comments that aren't doc comments** (`//` and `/* */`) aren't shown, except in signatures that span several lines.
- **Long initializers** are summarized by shape. A large configuration object shows as `{…}`; use `husk show` to see it.
