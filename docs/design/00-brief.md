# 00 — Project brief

> This captures what the project owner asked for in their own terms. Nothing here is a design decision of mine; my analysis and proposals are in `01-ideation.md` onward. The verbatim source is `input-log.md`, message 1.

## One-line summary

A CLI tool (plus a TUI) that lets AIs, and humans, **reorganize large JavaScript/TypeScript codebases by editing a compact, body-free representation of the code** rather than the code itself. A second command then applies the changes to the real codebase.

## The problem

- Large codebases, especially ones written mostly by AI, are often not structured the way you want:
  - how files are organized,
  - how symbols are ordered inside files,
  - what symbols are called.
- These changes are semantically simple but **expensive for an LLM**. Without a dedicated tool (some MCP servers for this probably exist), the AI has to edit every affected file by hand. Each edit is roughly a diff per file. Moving a 100-line function from file A to file B costs about a 100-line diff for A plus a 100-line diff for B, and then every importer still has to be fixed.

## The envisioned workflow

1. **Analyze.** Extract all exported symbols from each source file.
2. **Produce a compact representation**, something like a header file:
   - function bodies are stripped;
   - JSDoc, TSDoc or whatever documentation system the codebase uses **stays in place**;
   - what is kept or stripped may be customizable.
3. **Generate it with a CLI command.** It has two uses:
   - run in a git hook or in CI, so an up-to-date compact representation always exists;
   - run by hand.
4. **Refactor the compact representation**, not the codebase. The AI (or a human) moves, reorders and renames things there.
   - Renames need one keyword, `was`, to show that a symbol's name changed.
5. **Apply.** When the refactor looks right, a second command turns the changes into edits to the codebase. That mostly means:
   - renaming symbols,
   - rewiring imports and exports,
   - renaming the places where symbols are used.

## Scope

- **In scope for now:** top-level declarations in a file. The tool is mainly for **reorganizing**.
- **Harder, deferred:** extracting functions. A format for it could be invented, but that work may be better done by hand.
  - Local functions defined inside other functions are good candidates for extraction later, since that would be easier.
- **Languages:** JS and TS first. JSX and TSX should be supported too, but not first.

## Renaming syntax

This is the only new syntax the owner expects to need. Insert `[was <oldSymbolName>]` right after the new name.

Before:

```
someFunction(someParam: int)
```

After:

```
newlyNamedFunction[was someFunction](newlyNamedParam[was someParam]: int)
```

- The `[was …]` marker on parameters may not always be needed. Whether it is depends on things like whether the function is currently overloaded. Working out the exact conditions is left to the design.

## Output layout of the compact representation (open)

- One file for the whole codebase: probably not.
- One compact file per source file: also uncertain.
- This should probably be **configurable**.
- A middle option: compress whole directories, especially directories of source files that each have only a few lines or symbols, into a single compact file.

## Human usability: TUI mode

- A TUI mode would make the tool pleasant for humans too.
- It should be fairly simple: set up changes, **"stage"** them, then run them all at once.

## Editor support (raised as missing)

- Some form of syntax highlighting: a vim plugin, a VS Code extension, or maybe an LSP in general. Which one is left to the analysis.

## Future work

- It could grow into a **broader documentation system**, or integrate with one.
  - Integration can largely be left to the user. In practice it means calling the doc framework's regeneration command at the right moments.
  - Docs (JSDoc/TSDoc etc.) are already included in the compact representation, and **edits to docs there should be applied back to the codebase**.
- Function extraction, including a possible format for it (see Scope).

## Owner decisions (message 2, answers to the open questions in 01-ideation)

- **Implementation:** Node + TypeScript.
- **Name:** **husk**.
- **Non-exported declarations:** included in the outline.
- **Committing outlines:** configurable, but only the two consistent modes:
  - commit the outlines and keep them fresh automatically; or
  - ignore them in git and update them only on demand.

  No in-between options, because those lead to staleness.
- **Imports:** not shown in the outline. **The tool owns imports.** Showing them would only lead to mistakes and drift.
- **Deletion:** deferred. When it's built:
  - it needs usage detection;
  - it's only OK if everything planned for deletion, taken together, is unused;
  - otherwise warn heavily: the codebase will be left broken, and the usages need reimplementing or handling;
  - TODO injection at the usages may be the most the tool can do to help.
- **Top-level statements / evaluation order:**
  - the risks must be clearly named;
  - probably configurable;
  - preferably we also support refactoring (moving) them, but that needs very special care;
  - not decided yet.
- **Renaming an interface method's parameter:** propagate it to implementations. That's obviously the intent.
- **Consistency service.** Some refactors can make the outline internally inconsistent, e.g. a parameter named in both JSDoc and the signature.
  - If only one of them was edited, accept it and assume the other should change too.
  - If both were edited and they disagree, error, because the intent isn't clear.
- **Tooling:** pnpm is fine; the owner usually uses npm. Vitest is fine. Final choice delegated.

## Working process the owner set

1. Brief (this document)
2. Ideation and analysis
3. Technical design
4. Testing plan
5. Implementation

The owner's messages are logged verbatim in `docs/input-log.md`.
