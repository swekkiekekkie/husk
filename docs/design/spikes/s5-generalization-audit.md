# Spike S5 — What breaks when husk is generalized

Date: 2026-12-17. Code examined: `1d737ce` (0.1.0).
Method: all experiments ran on a scratch copy of the repository. Baseline in that copy: typecheck clean, 720 tests passing. No source file was changed.

> **Before pushing this file:** §2 describes bugs in released code, including writes outside the project root (F9). F1, F2, F7, F9–F11 and F13 are fixed in N0, which is not released yet. The others are open. The repository is public: release the fix first.

## 1. Summary

1. **husk is more TypeScript-bound than its module boundaries suggest.** 3,950 of 6,290 source lines (63%) are in files that import `typescript`. The files that don't still encode TypeScript: `diff.ts` knows `export`, JSDoc tags, accessor pairs and JS identifier rules.
2. **Several v1 invariants don't hold, even for TypeScript** (§2). Most share four root causes, and each would get worse with every language added:

   | Root cause | Findings | What the architecture does about it |
   |---|---|---|
   | A declaration is identified by its name | F1, F2, F3 | identity by node, bindings separate (06 §5) |
   | Correctness checks are specific to each operation, and none checks the result | F1–F6, F8 | three universal result checks (06 §9) |
   | "What was edited?" has three different answers | F13, F14, F15 | one accounting rule (06 §6) |
   | The engine writes whatever path and bytes it computed | F7, F9–F12 | the core owns every write (06 §10) |

3. **The outline syntax generalizes, but the argument for it doesn't.** v1 relies on `[was x]` and `…` never being valid code. That is false for Go, Ruby and PHP (§3).
4. **Ordinary TypeScript-safe refactors change behaviour in other languages** (§4).
5. **The two riskiest ideas in the new design were prototyped and work** on what they were tested on. A third, reusing the closure oracle as a runtime check, turned out to be **insufficient alone** (§5).

## 2. Findings in the current code

Each was reproduced through the CLI on a minimal project. "Exit 0" means husk reported success.

### A. Wrong code or lost code

| # | Reproduction | Result |
|---|---|---|
| **F1** | `type Color = "r"`, `const other = 1`, `const Color = {…}`, `function z(){}` (all exported). In the outline, move `z` to the top. | Exit 0. **`type Color` is deleted and `const Color` appears twice.** The same happens to interface members: with non-adjacent overloads of `get`, reordering another member deletes one overload and duplicates the other. Cause: `rearrange()` keys content by name. |
| **F2** | `type Color` and `const Color` in `a.ts`. Move only the const to `b.ts`. | Exit 0. **The type moves and the const stays.** Likewise a doc added to the const is written on the type. Renaming the const is impossible: `ambiguous-was` suggests a qualifier that is equally ambiguous. |
| **F3** | `export const one = 1, two = 2;`, with `c.ts` importing `two`. Move the statement. | Exit 0. `c.ts` still imports from the old file. Only `--verify` catches it. Cause: references are collected for the first binding only. |
| **F4** | `home()` uses the global `URL`. Move it into a file that declares its own `class URL`. | Exit 0, **also with `--verify`**. Executed output changes from `https://h.test/` to `fake`. |
| **F5** | Move an exported `parseInt` into a file whose `port()` uses the global `parseInt`. | Exit 0, **also with `--verify`**. Executed output changes from `80` to `42`. |
| **F6** | Move `load() { return import("./impl") }` into `sub/`, where another `impl.ts` exists. | Exit 0, **also with `--verify`**. It now loads the other module. |
| **F7** | A Latin-1 source file with `café` in a comment. Rename anything in it. | Exit 0. The byte `e9` becomes `ef bf bd` (U+FFFD). |
| **F8** | A solution `tsconfig.json` (`files: []` plus `references`), with path aliases in the referenced config. Rename an exported function. | Exit 0, **also with `--verify`**. The importer is not updated. Control: with the same alias in the root tsconfig it is updated. |

### B. Writing

| # | Reproduction | Result |
|---|---|---|
| **F9** | Section header `// @file ../outside.ts`, or `// @file ../x.anything [was a.ts] #hash`, or a target under `.git/`, or a new-file header naming an existing excluded file. | Exit 0 in all four. husk writes outside the root, into `.git/`, or appends to the excluded file. Outlines are committed and edited by agents, so this is untrusted input. |
| **F10** | A tsconfig that includes `../user.ts`. Rename a symbol it uses. | The file outside the root is edited. |
| **F11** | Make the second final `renameSync` fail. | The first file is already changed, and the message says `nothing was changed`. |
| **F12** | Rename inside an executable file, in a symlinked file, or add a doc in a CRLF file. | Mode 755 becomes 644. The symlink is replaced by a regular file and its target keeps the old code. The CRLF file gets LF lines mixed in. |

### C. Lost outline edits

These matter most for `husk status`, which would regenerate automatically.

| # | Reproduction | Result |
|---|---|---|
| **F13** | Edit a section, then do any of: change its source, change `maxInitChars`, rename its source file. Run `husk outline`. | The edit is discarded without a message. A `RENDER_VERSION` bump takes the same path as the option change. |
| **F14** | Move a declaration out of a section that was left out of the outline (documented as allowed). Run `husk outline`. | A valid plan becomes `create-unsupported`. If the target section is also stale, the move disappears and the plan shows 0 ops. |
| **F15** | Edit text after `${…}` in a template containing `//`, inside a regex like `/[//]x/`, in a comment inside an interface, or the indentation inside a doc comment. | `husk plan` shows 0 ops and no error. The next regeneration or `apply` with another op can erase the edit, and the doc edit is erased by a plain `husk outline`. |

### D. Other

| # | Reproduction | Result |
|---|---|---|
| **F16** | One source file with a space in its path. | `husk outline` fails for the whole project and writes nothing. |
| **F17** | A `postApply` formatter, as the docs recommend. | Outlines are stale right after apply: they are regenerated before the hook runs. |
| **F18** | Change `sub(a, b)` to `sub(b, a)` in the outline. | Read as two parameter renames. `diagnostics.md` says reordering is refused. |
| **F19** | `husk rename` on a class with a decorator on the line above. | Fails: it looks for the name on the item's first line. |
| **F20** | `postOutline` in a repository's config. | Runs on `husk outline`, as designed. If `husk status` inherits this, looking at a cloned repository executes its code. |
| **F21** | A line starting with `// @file` inside a doc comment or other multi-line text that is shown verbatim. | Read as a section header, which fails `husk outline` for the whole project. Docstrings, whose lines often start at column 0, make this likelier in Python. |

### Statements in the user docs that these contradict

- `safety.md`: "either **correct** or **refused**"; "If writing fails partway, nothing is changed" (F1–F8, F11).
- `commands.md`: "Refreshing never loses your work" (F13, F14).
- `getting-started.md`: "never throws away outline edits" (F13).
- `README.md`: "code moved byte for byte" (F7).
- `diagnostics.md`: parameter reordering is refused (F18).

### Why the tests didn't find them

- The four corpus repositories contain **no** duplicate top-level or member names and one multi-binding statement in 398 files, so the refactor monkey could not reach F1–F3.
- The closure oracle (O3) rejects F1 and F2, but only runs inside fixture tests, never in `husk apply`. It does **not** reject F15, because it compares with the same tokenizer and doc normalization that lose those edits (P3).
- Type checking cannot see F4–F6: the result is well-typed and means something else.
- No fixture has CRLF, a non-UTF-8 file, a solution tsconfig or a hostile path.

## 3. Does the outline syntax survive other parsers?

Tested with CPython 3.14.7, GCC 11.4, rustc 1.87, javac 25, PHP 8.4 and Ruby 3.0.

| Language | `[was x]` after a name | Raw `…` | `…` replaced by a stand-in |
|---|---|---|---|
| Python | rejected | rejected | `0` works. A blank is rejected as a function body. |
| C, C++ | rejected (valid only with a contrived macro named `was`) | rejected | blank works in bodies, `0` in initializers (parses, may not type-check) |
| Rust | rejected (valid inside macro token trees) | rejected | works |
| Java | rejected | rejected | works |
| PHP | rejected | **valid** (an identifier) | works |
| Ruby | **valid** in expressions (a method call `was(x)`) | **valid** (an identifier) | works |
| Go | **valid** (a type parameter list) | not tested | not tested |

Go was checked against the [language specification](https://go.dev/ref/spec) (go1.27), not executed, as no toolchain was available. By `TypeParamDecl = IdentifierList TypeConstraint`, both `func G[was F]()` and `type B[was A] struct{}` are well-formed. A rename marker on a Go function is exactly generics syntax.

Two more facts:

- `//` is floor division in Python, so `// @file` cannot be a universal section header.
- Feeding Python to today's TypeScript-scanner pre-pass finds **zero** markers after a comment with a backtick, or after a `//` on the same line.

Feeding Python items to today's `diff()` gives 0 ops and no error for `total // 2` → `total // 3`, for a line dedented out of its class, and for `(1,)` → `(1)`.

## 4. Refactors that are routine in TypeScript and unsafe elsewhere

All executed except the Go row.

| Language | Change | Effect | What the interface needs |
|---|---|---|---|
| Python | move a decorated function above its decorator | `NameError` at import | ordering rules come from the backend; nothing is assumed hoisted |
| Python | rename a parameter | keyword callers fail with `TypeError` | parameters say whether their name is API |
| Python | rewrite `util.now()` to a direct import, as v1 does for namespace imports | `mock.patch("util.now")` stops working (`fake` → `real`) | import form is the backend's decision |
| Python | move a function with `global n`, importing `n` | the counter silently stops updating (1 → 0) | the backend can refuse a relocation |
| Python | v1's "import back into the source" | `ImportError` from the cycle | cycle severity comes from the backend |
| Python | move a class or function | old pickles fail, `__module__` and `__name__` change | residual risks come from the backend |
| C++ | move `f(int)` above a caller that saw only `f(long)` | compiles, prints `int` in place of `long` | binding check on reorders too |
| C++ | change the link order of two translation units | global initializers swap | effect domains larger than a file, with possibly unknown order |
| C++ | a body uses a later declaration | compile error | ordering constraints reach into bodies |
| Rust | constants and bodies use later declarations | fine | ordering constraints can be absent |
| Java | swap two static initializers | `2,1` becomes `1,2` | effect domains smaller than a file |
| Go (spec) | rename a file | can change `init` and variable initialization order, which follow the order files are presented in | effect order can depend on paths |

## 5. Prototypes of the new design's risky parts

### P1. Binding preservation as a universal check

For every identifier and relative module string that survives a move, map its position through the edits and require that it resolves to the correspondingly mapped declaration.

- **4 of 4** bugs flagged: F3, F4, F5, F6. For example: `capture_by: parseInt: ext lib.es5.d.ts → b.ts`.
- **0 false positives** on the 19 existing move fixtures.
- Cost on hono (268 files): resolving all 140,054 identifiers took 3.4 s, after 1.0 s to build the program. This is whole-project; the design checks affected files only.

Limits: tested on the move phase only, on small projects, with TypeScript only. Occurrences that were unresolved before the change are not protected, which will matter in Python. F8 is not caught by this check; it needs the coverage rule (06 §8.2).

### P2. Python outlines with v1's rendering rule

Render by replacing source ranges only (bodies after the docstring, long values), swap `…` for a same-length `0`, parse with CPython's `ast`, and compare structure: nested definitions, names, docstrings, parameters, assignment targets.

- **753 of 753** standard library files round-trip, in 3.1 s.
- The outlines are 34.6% of the source size, docstrings included.
- **22 of those files (2.9%)** define the same function or class name twice in one scope, so F1 and F2 would be common in Python.
- CPython's `tokenize` reads text with raw markers and `…` without failing, so the pre-pass needs no new lexer.
- Starting a Python helper process costs 19 ms, so one helper per command is affordable.

Limits: this shows that the format and offsets work. It is not a backend, and it does not select a parser. It also didn't exercise markers in the round-trip, or input that isn't UTF-8.

### P3. What the closure oracle catches

Findings were turned into fixtures in a scratch copy and run through today's O3, with the type-error oracle switched off for them so that O3 itself was measured.

| Case | O3 |
|---|---|
| F1, items | caught |
| F1, interface members | caught |
| F2, move | caught |
| F2, doc | caught |
| F15, template text, with another op in the same apply | **missed** |
| F15, doc indentation, with another op in the same apply | **missed** |
| An injected engine fault that corrupts the body of another function | **missed**: outlines don't show bodies |

So closure has to compare under the new accounting rule (06 §6.1), and it needs a companion that looks at what outlines hide (06 §9.3, conservation).
