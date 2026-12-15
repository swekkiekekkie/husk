# Spike S1 — TS "Move to file" refactor, and S3 — TS 7 API status

Date: 2026-12-15.
Script: `spikes/s1-move-to-file.ts`, run with `node spikes/s1-move-to-file.ts` (set `RAW=1` to see the raw edits).
TypeScript **6.0.3**.

## S3 first: TypeScript 7 has no language service in its JS API

- `typescript@latest` on npm is now **7.0.2**, the Go port. Its package exports only `./unstable/{ast,sync,async,fs,proto,…}`. There is no `createLanguageService`, no refactors, no `findRenameLocations`.
- **Decision:** husk depends on `typescript@6.0.3`, the last JS-implemented compiler. It parses every syntax TS 7 accepts for practical purposes.
- The engine interface (design D9) stays, so a TS 7 back end can be added when its API stabilizes.
- Projects that use TS 7 for their own builds are unaffected, because husk brings its own TS.

## S1 results

| # | Case | Result |
|---|---|---|
| 1 | Named / aliased / `type` importers; the moved declaration uses a private helper | ✅ **Imports correct.** Helper gets `export` and is imported into the target, which creates an **a ↔ b cycle** (expected, our R3 warning). The source re-imports `foo` for its remaining use. ⚠ Duplicate `import … from "./b"` lines are not merged. ⚠ Doc comment detached by a blank line. |
| 2 | Namespace import `A.foo()` | ✅ Adds `import * as b from "./b"` and rewrites to `b.foo()`. The namespace name is auto-chosen (collision risk unknown). |
| 3 | Barrels `export { foo } from "./a"` / `export * from "./a"` | ❌ **Not updated.** `index.ts` is left re-exporting a name `./a` no longer has (compile error). `export *` silently loses `foo` (public API change). |
| 4 | Default export moved | ❌ **Broken output:** `import from "./a";` (syntax error), and the remaining named import `x` is lost. |
| 5 | NodeNext `.js` extensions | ✅ Style kept (`"./b.js"`). |
| 6 | tsconfig `paths` alias | ✅ Style kept (`"@/util/b"`). |
| 7 | Move to a **new** file | ✅ Imports carried over, importers updated, source re-imports. |
| 8 | `findRenameLocations` | ✅ Covers `{@link foo}` and `@see foo` in JSDoc. Shorthand `{ foo }` gets `prefixText: "foo: "`. |
| 9, 10 | Formatting fidelity | ❌ **The moved declaration is re-printed, not copied.** `{ id: string }` became `{ id: string; }`. With empty format settings, `x * 2` became `x*2`. The doc comment gets separated by a blank line. ✅ `import type` is preserved; multi-declaration ranges work. |

## Conclusions → design changes

1. **husk's own mover becomes the primary path, not the fallback** (02 §7.2 phase 3).
   - TS re-prints moved code, which violates our fidelity goal: oracle O1/O7, "never touch what you don't have to".
   - It also mishandles barrels and default exports.
   - Declaration text moves verbatim, as a byte range including its doc comment. Import edits are computed by husk with `findReferences` / `getEditsForFileRename`-style logic.
2. **TS's move refactor stays useful as a test oracle and reference.**
   - Its *import* edits for cases 1, 2, 5, 6, 7 and 10 are correct. Our mover's import results should agree with them in those cases. That gives a cheap differential test (testing plan L3).
   - Their "import style" logic (relative vs alias vs `.js`) is worth emulating. It's internal (`moduleSpecifiers`), and we call the LS path-completion behaviour indirectly through `getEditsForFileRename` where possible.
3. Rename via `findRenameLocations` is confirmed sufficient, including JSDoc links and shorthand.
4. Barrels and default exports are explicit work items for our mover, with ✱ fixtures from the testing plan.
5. Import cycles caused by exporting a helper back from the source are real and common. R3 has to be in M4, not later.

---

# Spike S2b: rename semantics (`spikes/s2-rename-options.ts`)

Date: 2026-12-15, during M3.

| Preference | Imports | Shorthand `{ foo }` | Destructuring `{ name } = row` | `export { foo } from` / `export { local }` |
|---|---|---|---|---|
| `providePrefixAndSuffixTextForRename: true` | ✅ renamed, no alias | ✅ `{ foo: bar }` | ✅ `{ title: name }` | ⚠ public name kept: `bar as foo` |
| … plus `useAliasesForRenames: false` | same | same | same | same |
| `providePrefixAndSuffixTextForRename: false` | ✅ | ❌ object shape changes | ❌ **broken code** | ✅ `export { bar }`, but consumers not renamed |

**Rule husk implements:** use prefix/suffix text. Where TS introduces an alias at an export specifier just to keep the old public name (suffix ` as old` or prefix `old as `), emit the plain new name instead, and **cascade**: `findRenameLocations` on that specifier returns the consumers of the re-exported or list-exported name, which are renamed too. Aliases the author wrote (`export { foo as fooAgain }`) are untouched, so the public name `fooAgain` stays.
