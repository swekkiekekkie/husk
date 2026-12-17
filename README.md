# husk

[![npm](https://img.shields.io/npm/v/husk-refactor)](https://www.npmjs.com/package/husk-refactor)
[![CI](https://github.com/swekkiekekkie/husk/actions/workflows/ci.yml/badge.svg)](https://github.com/swekkiekekkie/husk/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/husk-refactor)](https://nodejs.org)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Read, restructure and document JavaScript and TypeScript codebases through a compact outline.**

husk turns your code into an *outline*: every top-level declaration with its signature and its doc comments, and none of the implementation. That one artifact serves three purposes:

- **A map of your codebase.** See what a file, or a whole directory of files, provides in a single short read, without wading through function bodies. It works the same for people and for AI agents.
- **A refactoring tool.** Move declarations between files, rename symbols, reorder, rename files, all by editing the outline. `husk apply` carries every change into the real code, with imports rewired, references renamed and moved code copied as written.
- **A documentation editor.** Your JSDoc/TSDoc comments sit right next to the signatures they describe, with nothing in between. Edit them there, and regenerate your API docs automatically after every change.

## Read a whole directory in one file

Outlines are grouped per directory: `src/api.dir.husk` describes every file in `src/api/`. Reading one file tells you what an entire directory provides: its functions, classes, types and their documentation, without implementation details.

For husk's own `src/apply/` directory, 9 files and 2,061 lines of code become one 344-line `apply.dir.husk`. An excerpt:

```ts
// @file src/apply/decledit.ts #de13eeb7.4b7a0c12
export class DeclEditError extends Error {}
function indentAt(text: string, pos: number): string {…}

/** Re-indent a JSDoc block so its continuation lines align under `indent`. */
export function reindentDoc(doc: string, indent: string): string {…}

/** Edits that replace, add or remove the doc comment of `node`. */
export function docEdits(sf: ts.SourceFile, node: ts.Node, doc: string | null): TextEdit[] {…}

// … (two private helpers)

/** Edits that change how the given statements (one item, possibly an overload group) are exported. */
export function exportEdits(sf: ts.SourceFile, statements: ts.Statement[], from: ExportKind, to: ExportKind): TextEdit[] {…}

// @file src/apply/verify.ts #50d65d5f.e83f19a6
export type VerifyMode = "affected" | "full";

/** Type errors of one file as "TS<code> <message>" strings (positions dropped). */
function errorsOf(ws: Workspace, file: string): string[] {…}

export function verifyTypes(after: Workspace, opts: { tsconfig: string; sources: string[]; mode: VerifyMode }): Diagnostic[] {…}
```

Signatures are exactly as written in the source, and types and interfaces are shown in full. When you need one body, `husk show src/apply/verify.ts#verifyTypes` prints it.

Committed to your repository, outlines stay current and are browsable on GitHub like any other file. For an AI agent, they're the cheapest way to understand a codebase before changing it: on real-world projects, an outline is roughly a tenth to a quarter of the size of the code. See [Reading code with husk](docs/reading.md).

## Restructure by editing the outline

```ts
// @file src/utils.ts
/** Formats a date as YYYY-MM-DD. */
export function fmtDate(d: Date): string {…}

export function slugify(s: string): string {…}
```

Moving `fmtDate` to its own module and renaming it is a cut, a paste, and one marker:

```ts
// @file src/lib/date.ts
/** Formats a date as YYYY-MM-DD. */
export function formatDate[was fmtDate](d: Date): string {…}
```

```console
$ husk apply
rename  src/utils.ts:fmtDate → formatDate (3 references)
move    src/utils.ts:fmtDate → src/lib/date.ts
applied: 3 file(s) written, 0 renamed; outlines regenerated
```

## Edit documentation without the code in the way

Because outlines keep every doc comment next to its signature, they are the most comfortable place to write and revise API documentation: one screen shows a whole module's documented surface. Edit a `/** … */` comment in the outline, and `husk apply` writes it back into the source. husk keeps `@param` tags in sync with renamed parameters, and `{@link}` references follow renames.

Add a hook to regenerate your documentation site after every change:

```json
{ "hooks": { "postApply": "npx typedoc" } }
```

See [Documentation with husk](docs/documentation.md) for TypeDoc, API Extractor and other generators.

## Why husk

Large codebases, especially ones written quickly or mostly by AI, rarely end up structured the way you'd like. Helpers land in grab-bag `utils.ts` files, names drift, files grow in arbitrary order. The fix is semantically simple, but expensive to carry out:

- **By hand**, moving one function means editing its file, its new file, and every importer.
- **With an AI agent**, it's worse. The agent has to read and re-emit every affected line. Moving a 100-line function costs roughly 100 lines to delete, 100 lines to write, and an edit per importer. All of it goes through tokens, and any one of those edits can introduce a mistake.

Understanding the code costs tokens too: to find out what a module offers, an agent reads every function body in it.

With husk, the agent *reads* and edits an outline that is a fraction of the code's size. Moving that 100-line function is a few lines in the outline, whatever its length. husk does the mechanical part deterministically, using the TypeScript language service for every rename and import.

In the [example below](#a-complete-example), a 12-line outline edit replaces 42 changed lines across 5 files. On husk's own source code, the outline is about a quarter of the size of the code.

## Features

- **Outlines** of every top-level declaration: signatures exactly as written, doc comments, full type definitions, no bodies. They're grouped per directory (`*.dir.husk`) or per file, and kept current with a CI check or regenerated on demand.
- **Move** top-level declarations between files, or into new files. Doc comments move with them, and the code is copied as written. husk rewires:
  - every importer: named, aliased, `import type`, default, and namespace imports (`ns.fn()`);
  - re-export barrels, including `export *`;
  - the imports the moved code needs itself.
- **Rename** declarations, class/interface/enum members and parameters everywhere they are used. That includes imports, re-exports, JSX tags, `{@link}` references, subclass overrides and interface implementations. Object shapes are preserved (`{ id }` becomes `{ id: userId }`).
- **Reorder** declarations within a file and members within a class or interface.
- **Rename and move files.** Every import specifier is updated, and history is preserved with `git mv`.
- **Edit docs** (JSDoc/TSDoc) in the outline and have them written back. Hooks can regenerate your documentation afterwards.
- **Keeps your conventions:**
  - relative imports or tsconfig path aliases;
  - `.js` extensions under NodeNext;
  - `import type`;
  - quote style;
  - formatting. Only the lines that must change, change.
- **TypeScript, JavaScript, TSX and JSX.**

## Safety

husk is designed so that a refactor is either right or refused:

- **Nothing is ever guessed.** An outline edit husk can't express as a safe operation, such as a changed type, a filled-in body or a declaration that disappeared, is refused with an error explaining what to write instead. A declaration missing from the outline is never treated as a deletion.
- **Name clashes are caught before anything is written:** a new name that would shadow or collide with an existing one, in any file.
- **Evaluation order is checked.** Moving or reordering code can change what runs when a module loads. husk refuses changes that would read a variable before it's initialized. Riskier changes (reordered side effects, new import cycles, side effects moved to another module) are listed and must be accepted explicitly.
- **`--verify` type-checks the result** before writing it, and refuses to introduce new type errors. Renames of interface and type members are always type-checked, because TypeScript can't follow every structural use.
- **Writes are atomic.** Either every file is written, or none is. husk also refuses to touch files with uncommitted changes, so every refactor is one reviewable diff.
- **Leftovers are reported:** old names in strings, `vi.mock("./old-path")`, mentions in docs. husk never edits them silently.

## Installation

Requires Node.js 22 or newer.

```sh
npm install --save-dev husk-refactor
```

The command is `husk`. Run it with `npx husk …`, or install globally with `npm install -g husk-refactor`.

## Quick start

```sh
npx husk init          # writes husk.config.json and the first outlines (in husk/)
```

Open the outlines in `husk/` and change what you want. Then:

```sh
npx husk plan          # what will happen
npx husk apply --dry-run --verify   # the exact diff, type-checked
npx husk apply         # do it
```

After `apply`, the outlines are regenerated to match the new code. The full walkthrough is in [Getting started](docs/getting-started.md).

## A complete example

A typical grab-bag module:

```ts
// src/utils.ts
import type { User } from "./types";

/** Formats a date as YYYY-MM-DD. */
export function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function slugify(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, "-");
}

/** Days between two dates, rounded down. */
export function daysBetween(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / 86_400_000);
}

export function displayName(u: User): string {
  return u.nickname ?? `${u.first} ${u.last}`;
}
```

Its outline section, as generated by husk:

```ts
// @file src/utils.ts #01fbe948.7c20d5b3
/** Formats a date as YYYY-MM-DD. */
export function fmtDate(d: Date): string {…}

export function slugify(s: string): string {…}

/** Days between two dates, rounded down. */
export function daysBetween(a: Date, b: Date): number {…}

export function displayName(u: User): string {…}
```

Replace it with the structure you want:

```ts
// @file src/lib/date.ts
/** Formats a date as YYYY-MM-DD. */
export function formatDate[was fmtDate](d: Date): string {…}

/** Days between two dates, rounded down. */
export function daysBetween(a: Date, b: Date): number {…}

// @file src/lib/text.ts
export function slugify(s: string): string {…}

// @file src/user.ts
export function displayName(u: User): string {…}
```

`husk plan` shows what that means:

```console
$ husk plan
husk plan: 5 ops, 0 errors, 0 warnings
  rename       src/utils.ts:fmtDate → formatDate
  move         src/utils.ts:fmtDate → src/lib/date.ts
  move         src/utils.ts:daysBetween → src/lib/date.ts
  move         src/utils.ts:slugify → src/lib/text.ts
  move         src/utils.ts:displayName → src/user.ts
```

And `husk apply` produces this in the file that used them:

```diff
-import { daysBetween, displayName, fmtDate, slugify } from "./utils";
 import type { User } from "./types";
+import { formatDate, daysBetween } from "./lib/date";
+import { slugify } from "./lib/text";
+import { displayName } from "./user";

 export function profileCard(u: User, today: Date) {
   return {
     url: `/u/${slugify(displayName(u))}`,
     title: displayName(u),
-    since: fmtDate(u.joined),
+    since: formatDate(u.joined),
     days: daysBetween(u.joined, today),
   };
 }
```

The three new modules contain the functions verbatim, with their doc comments. `src/user.ts` gets the `import type { User }` that `displayName` needs.

## Using husk with AI agents

husk is built to be driven by coding agents (Claude Code, Cursor, Copilot, Aider, …). For reading, outlines give an agent the shape of a directory in one file. For restructuring:

- the outline is ordinary TypeScript syntax, so models read and write it fluently;
- every error message ends with a concrete fix;
- `--json` output is available on `plan`, `apply` and the other outline commands.

Add the snippet from [Using husk with AI agents](docs/ai-agents.md) to your `CLAUDE.md`, `AGENTS.md` or rules file, and ask your agent to restructure things *through husk*.

For single operations there are commands that edit the outline for you:

```sh
husk mv src/utils.ts#slugify,capitalize src/lib/text.ts
husk rename src/user.ts#getUser fetchUser
husk rename src/repo.ts#Repo.find findById
husk reorder src/api.ts handler --before router
husk show src/user.ts#getUser          # print one declaration's real source
```

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, first outline, first refactor |
| [Reading code with husk](docs/reading.md) | Outlines as a compact map of a codebase, for people and agents |
| [The outline format](docs/outline-format.md) | What's in an outline, what you can edit, the `[was]` marker |
| [Command reference](docs/commands.md) | Every command and flag |
| [Configuration](docs/configuration.md) | `husk.config.json`: layouts, committed or generated outlines, safety levels |
| [Safety](docs/safety.md) | What husk checks, evaluation order, `--verify`, residual references |
| [Documentation with husk](docs/documentation.md) | Editing JSDoc/TSDoc in outlines, regenerating docs with hooks |
| [Using husk with AI agents](docs/ai-agents.md) | Instructions to give your agent, recommended workflow |
| [Diagnostics reference](docs/diagnostics.md) | Every error and warning, and what to do about it |
| [Editor setup](docs/editors.md) | Syntax highlighting for `.husk` files |
| [Limitations and FAQ](docs/limitations.md) | What husk does not do (yet) |

## Status

husk is new. The core (outlines, plan, apply with moves, renames, reorders, docs and file renames) is complete and extensively tested:
- ~650 tests, including fixture projects;
- an oracle that re-runs the code before and after a refactor to check its behaviour is unchanged.

It is also tested against real open-source codebases by a "refactor monkey": random renames, moves, reorders and file renames, each checked for new type errors and a clean follow-up plan. It runs on [ky](https://github.com/sindresorhus/ky), [zustand](https://github.com/pmndrs/zustand), [hono](https://github.com/honojs/hono) and [ufo](https://github.com/unjs/ufo).

It doesn't yet create or delete declarations, change signatures or move top-level statements. See [Limitations](docs/limitations.md). Feedback and bug reports are very welcome.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The design documents behind husk, from the original brief to the technical design and testing plan, are in [docs/design](docs/design/).

## License

[MIT](LICENSE)
