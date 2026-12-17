# The outline format

An outline is a compact view of your code: every top-level declaration with its signature and documentation, without bodies. You edit the outline; `husk apply` makes the code match it.

This page describes what outlines contain, what you can change, and how husk interprets your edits.

- [Files and sections](#files-and-sections)
- [What an outline shows](#what-an-outline-shows)
- [What you can change](#what-you-can-change)
- [The `[was]` marker](#the-was-marker)
- [How husk matches declarations](#how-husk-matches-declarations)
- [What you cannot change](#what-you-cannot-change)
- [Stale sections](#stale-sections)

## Files and sections

Outline files have the extension `.husk`. Each holds one or more **sections**, one per source file:

```ts
// husk outline v2. Edit freely; apply with `husk apply`. Imports are managed by husk.

// @file src/user/service.ts #3f9c1a7e.91b2c0de
// @reexports * from ./types
export function getUser(id: string): User {…}

// @file src/user/types.ts #a01b22c9.5d0e83f4
export interface User { id: string; email: string }
```

- **`// @file <path> #<source>.<body>`** starts a section. The path is relative to the project root; a path with spaces, brackets, quotes or `#` is written in double quotes: `// @file "src/my file.ts" #…`. The first hash identifies the version of the file the section was generated from. The second covers the section as husk printed it, so husk can tell whether it was edited. Keep both as they are.
- **`// @reexports …`** (optional, read-only) summarizes the file's `export … from` statements. husk keeps re-exports up to date itself, so don't edit this line. husk also reads it spelled `// @wiring`.
- **`// @unreadable <reason>`** takes the place of the code for a file husk can't outline: one that isn't UTF-8, or has a line that would read as one of husk's own (`// @file …`). Its section can't be edited (`unreadable-file`); the rest of the project is outlined as usual.
- Which `.husk` file a section is in doesn't matter. husk reads all outline files together, so you can cut and paste sections between them freely. File names only describe what husk put there:
  - `src/api.dir.husk` is a directory (`src/api.1.dir.husk`, `src/api.2.dir.husk`, … when split);
  - `src/big.ts.husk` is one file;
  - `outline.husk` is everything.

## What an outline shows

| In the source | In the outline |
|---|---|
| `function f(a: A): R { … }` | `function f(a: A): R {…}` (signature kept exactly as written) |
| Overloads plus implementation | All overload signatures; the implementation signature is hidden |
| `class C extends B { … }` | The class header and every member: fields, methods and accessors, with bodies as `{…}` |
| `interface`, `type`, `enum` | Verbatim |
| `const x = <short value>` | Verbatim (60 characters or less, on one line) |
| `const x = <long value>` | By shape: `{…}`, `[…]`, `(a, b) => {…}`, `call(…)`, `z.object(…).strict()`, or `…`. Type annotations are always kept |
| Doc comments (`/** … */`) | Verbatim, above their declaration or member |
| `export { a, b }` lists | Folded into `export` keywords on the declarations |
| Other top-level statements (`app.use(router);`) | Verbatim when short, else summarized: `if (debug) {…}`, `register(…);`, `… /* for (…) */;` |
| Imports | Not shown: husk manages them |

All top-level declarations are shown, exported or not, because reorganizing code means moving private helpers too.

## What you can change

| To… | Edit the outline like this |
|---|---|
| **Rename** a declaration | `newName[was oldName]` |
| **Rename** a class, interface or enum member | `newName[was oldName]` on the member |
| **Rename** a parameter | Just change the name (parameters are matched by position) |
| **Move** a declaration to another file | Cut it, with its doc comment, and paste it into the other file's section |
| **Move** to a new file | Add a section without a hash: `// @file src/new/path.ts`, and paste into it |
| **Reorder** declarations | Move them up or down within the section |
| **Reorder** members | Move them within the class or interface |
| **Rename or move a file** | `// @file src/new/path.ts [was src/old/path.ts] #hash` |
| **Edit, add or remove** a doc comment | Change the `/** … */` above a declaration or member |
| **Export / un-export** | Add or remove `export` (or `export default`) |

You can combine any of these in one edit. A declaration can be renamed, moved to a new file and given a new doc comment at once.

Whitespace, line breaks and trailing commas don't matter, so reformatting the outline is not an edit.

### Parameters and `@param` tags

When a parameter is also named in a `@param` tag, change either one and husk updates the other. If you change both to *different* names, husk refuses, because your intent is unclear.

Renaming a parameter on an interface or abstract method also renames it in every implementation that used the same name. When all overloads of a function rename a parameter the same way, the implementation's parameter follows.

## The `[was]` marker

`[was oldName]` goes directly after the **new** name:

```ts
export function fetchUser[was getUser](id: string): User {…}

export class Repo {
  findById[was find](id: string): Row {…}
}

export enum Color { Crimson[was Red], Green }
```

**When you need it:**

| Renaming | Marker needed? |
|---|---|
| A top-level declaration | **Yes**. Without it, husk would see a new declaration and a missing one. |
| A class, interface or enum member | **Yes** |
| A file (section header) | **Yes**: `// @file new.ts [was old.ts] #hash` |
| A parameter | No. Parameters are matched by position. If you do write `[was …]`, husk checks it. |

**Qualified form.** If two files declare the same name and it's unclear which one you mean, qualify it with the path:

```ts
export function format[was src/legacy/format.ts:format](s: string): string {…}
```

husk tells you when you need this.

**Swaps and chains work:**

```ts
export function max[was min](a: number, b: number): number {…}
export function min[was max](a: number, b: number): number {…}
```

Mentions of a renamed declaration elsewhere in the outline may use either the old or the new name, e.g. `export default UserService;` or `Color.Crimson`.

## How husk matches declarations

husk compares your edited outline with an outline it generates from the current code. Every declaration in your outline is matched to one in the code:

1. **By `[was]` marker.**
2. **By name, in the same file.** It stayed put.
3. **By name, anywhere.** It moved. This needs no marker as long as the name is unique among the declarations that aren't matched yet.

A declaration in your outline that matches nothing is an error (`create-unsupported`). A declaration in the code that's missing from a section you included is also an error (`delete-unsupported`). **husk never deletes code because it's missing from the outline**, so an outline that was cut short can't destroy anything.

**Repeated names.** When a file declares a name more than once (a type and a const, merged interfaces, a getter and setter, overloads apart from each other), husk tells them apart, in this order:

1. by kind: `type Color` is not `const Color`;
2. by text: the one whose code is unchanged, apart from renames;
3. by their order, if all of them stayed in their file.

So docs, `export`, members, parameters and their order work on each of them. If nothing tells them apart, husk asks you to count: `[was src/a.ts:Color~2]` means the second `Color` in that file.

TypeScript treats declarations of one name in one file as **one symbol**, and renaming one renames them all. So rename every one of them, with the same new name, or none (`merged-declaration`). They also move together, to the same file, or not at all (`move-merged-declaration`).

A section you leave out of the outline entirely means *leave this file alone*. You can still move declarations out of it by pasting them elsewhere.

## What you cannot change

husk restructures code. It doesn't write it. These edits are refused with an explanation:

- changing a type, a signature, an initializer or a body (for example, filling in `{…}`);
- adding or removing declarations, members or parameters;
- splitting `const a = 1, b = 2` into two statements;
- changing, adding or moving top-level statements (`app.use(router);`), which keep their place;
- editing the `// @reexports` line;
- editing comments inside a declaration, or comments next to a member (those move with it when you reorder members).

`import` lines you write in an outline are ignored, with a warning.

## Stale sections

If a source file changes after its outline was generated (you edited the code, or pulled), its section's hash no longer matches, and husk refuses edits in it (`stale-section`). Run `husk outline`:

A section counts as **edited** when its text differs from what husk printed, as the second hash records: any change, even one that plans to nothing, like extra whitespace.

| | Section untouched | Section edited |
|---|---|---|
| Source unchanged | nothing to do | kept, and planned |
| Source or outline options changed | regenerated | kept, `section-conflict` |
| Source gone or excluded | removed | kept, `section-conflict` |

A section you left out of the outline isn't added back while a pending edit moves a declaration out of that file.

To resolve a conflict, note your edits, delete that section from the outline, run `husk outline`, and redo them in the fresh section. `husk reset` regenerates every section at once, discarding all edits.

Outlines written by husk 0.1.0 have one hash. husk reads them, but it can't tell whether a stale one was edited, so it reports those as conflicts. If they hold no edits, run `husk reset`.
