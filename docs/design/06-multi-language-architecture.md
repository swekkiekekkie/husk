# 06 — Multi-language architecture

Status: **accepted by the owner (message 21)**. Part 1 of `05-multi-language-brief.md`.

| Document | What it is | Read it |
|---|---|---|
| this document | the architecture and its reasoning | in full. §0–§2 alone give you the whole shape |
| `06a-backend-contract.md` | the TypeScript interfaces | as reference, next to §7–§9 |
| `spikes/s5-generalization-audit.md` | the evidence: bugs, parser tests, prototypes | when a claim here surprises you. F-numbers point into it |
| `07-language-selection.md` | the proposed language set | before part 2 starts |

Contents:
0. [Decisions and questions](#0-decisions-and-questions)
1. [The shape](#1-the-shape)
2. [What is universal and what is not](#2-what-is-universal-and-what-is-not)
3. [Backends](#3-backends)
4. [Outline format v2](#4-outline-format-v2)
5. [Model and identity](#5-model-and-identity)
6. [Edits and refresh](#6-edits-and-refresh)
7. [The syntax frontend](#7-the-syntax-frontend)
8. [The semantic engine](#8-the-semantic-engine)
9. [Checks on the result](#9-checks-on-the-result)
10. [Writing and trust](#10-writing-and-trust)
11. [Configuration and multi-language projects](#11-configuration-and-multi-language-projects)
12. [From the current code to this](#12-from-the-current-code-to-this)
13. [Alternatives rejected](#13-alternatives-rejected)
14. [What part 2 can rely on](#14-what-part-2-can-rely-on)
15. [What has not been validated](#15-what-has-not-been-validated)

---

## 0. Decisions and questions

### Proposed decisions

| # | Decision | § |
|---|---|---|
| A1 | One package, one command, one core. A backend is a module in this codebase behind one interface. | 3 |
| A2 | A backend has two halves: a parse-only **syntax frontend** and an optional **semantic engine**. `outline`, `plan` and `status` only ever use the first. | 1 |
| A3 | **Backends propose, the core disposes.** Backends return change sets against immutable snapshots. Only the core edits text, cuts and pastes, or touches the disk. | 8 |
| A4 | Declarations are nodes in a tree, identified by position in a snapshot. A node binds zero or more names. No operation looks up its subject by name. | 5 |
| A5 | The core never branches on a language or a declaration kind. A node says what may be done to it. | 5 |
| A6 | Every byte of difference in an edited outline becomes an op, declared-insignificant formatting, or an error. | 6 |
| A7 | Refresh never overwrites an edited section. | 6 |
| A8 | Every apply passes three checks on its result, whatever the language: **bindings preserved**, **outline closure** and **conservation**. | 9 |
| A9 | Evaluation order becomes backend-provided facts judged by core rules. | 9.4 |
| A10 | Build configurations are first-class. A reference husk can't see is an error, not an omission. | 8.2 |
| A11 | Paths in outlines are untrusted. The core owns the write boundary. | 10 |
| A12 | Analysis that executes project code needs the user's consent, stored outside the repository. | 10 |
| A13 | `[was x]` and `…` stay, as *reserved outline syntax*, with collisions detected. | 4 |

### Questions for the owner

Each has a recommendation, and the rest of the document assumes it.

| # | Question | Recommendation |
|---|---|---|
| **Q10** | What is "one language" when languages share symbols (TS and JS, C and C++, Java and Kotlin)? | **One backend per family that resolves symbols together**, as husk already does for TS and JS. Otherwise renaming a C function can't update its C++ callers. |
| **Q11** | May the outline header change? Safe auto-refresh needs a second hash: `#<source>.<body>`. | **Yes**, as format v2. The alternative is a state directory, which gives up stateless plans and breaks on clone. |
| **Q12** | `f(a, b)` edited to `f(b, a)`: two renames (today) or a reorder? | **An error unless both carry `[was]`.** Where parameter names are API, guessing wrong changes callers. |
| **Q13** | What may a backend require on the user's machine? | **Nothing beyond husk for reading** (bundled parsers, identical output everywhere, so `--check` works in CI). **The language's toolchain is acceptable for applying.** |
| **Q14** | May a language ship before it can refactor? | **Yes, in levels** (§3.2). Outlines are useful for reading on their own. |
| **Q15** | Fix the bugs in S5 §2 before or during generalization? | **Before, as a 0.1.x release**, for the code-loss and path-escape ones (F1, F2, F7, F9–F11, F13). The rest fall out of the migration (§12). |
| **Q16** | References across families (FFI, a Python string naming a JS route)? | **Out of scope: reported as residual references, never edited.** |

---

## 1. The shape

```
                           ┌───────────────────── core (no language knowledge) ─────────────────────┐
 source ──▶ registry ──▶   │ render ─▶ print ─▶ .husk ─▶ split ─▶ pre-pass ─▶ model′ ─▶ diff ─▶ plan│
            (file → owner) │    ▲                                    ▲                              │
                           │    │                                    │                              │
                           │ ┌──┴────────────────────────────────────┴──┐   outline, plan, status   │
                           │ │ SYNTAX FRONTEND, one per backend         │   need only this half     │
                           │ │ render · opaque spans · parse · placeDoc │                           │
                           │ └──────────────────────────────────────────┘                           │
                           │                                                                        │
                           │ plan ─▶ coverage ─▶ derive ─▶ paths ─▶ rename ─▶ relocate ─▶ visibility│
                           │            ▲          ▲         ▲        ▲          ▲           ▲      │
                           │ ┌──────────┴──────────┴─────────┴────────┴──────────┴───────────┴────┐ │
                           │ │ SEMANTIC ENGINE, one per backend: returns change sets, never writes│ │
                           │ └────────────────────────────────────────────────────────────────────┘ │
                           │   ─▶ arrange ─▶ docs ─▶ CHECKS: bindings·closure·conservation·order    │
                           │   ─▶ write boundary ─▶ commit ─▶ hooks ─▶ refresh                      │
                           └────────────────────────────────────────────────────────────────────────┘
```

Division of labour:

| The core decides | A backend answers |
|---|---|
| what the edit means (ops) | what is in this file |
| in what order to do it | what text changes would carry out this batch |
| whether the result is acceptable | what each name refers to |
| what gets written, and how | what order matters here |

The consequence is that **a backend bug should produce a refusal, not a bad write.** Today correctness lives inside each operation (`move.ts` has five passes of special cases). With more languages those multiply and the checks must not. The three checks in §9 are written once and judge every backend.

## 2. What is universal and what is not

The v1 design holds up as a pipeline. What doesn't generalize are assumptions inside it.

| v1 assumption | Where it lives | Fails for | Replaced by |
|---|---|---|---|
| A name identifies a declaration in a file | `diff`, `locate`, `arrange`, `edit` | TS itself (F1–F3), overloads, Python redefinitions, Go `init` | node identity (§5) |
| One item binds one name that matters | `move`, `diff` | `const a, b`; Go var blocks; tuple assignment | bindings (§5) |
| Two levels: items and members | `Item.members` | namespaces, `mod`, nested classes | a tree |
| A fixed list of declaration kinds | `ItemKind`, `MemberKind` | every other language | free-form `native` kind plus `allows` |
| Members are written inside their container | `Item.members` | Go methods, Rust `impl`, C++ `A::f` | `owner` path |
| `export` is a leading keyword | `tokens.ts` | Go (the name's case), Python (`__all__`, `_x`), C++ (header or not) | visibility value and spans |
| Docs are `/** */` above the declaration | `syntax`, `decledit`, `diff` | docstrings, `///`, godoc | doc blocks placed by the backend |
| Parameter names are private | `diff` | Python, C#, Kotlin, Swift | `nameIsApi`, `label` |
| Whitespace and trailing commas mean nothing | `tokens.ts`, `normalizeCode` | Python | backend token stream |
| `//` starts a comment | header, banner, tokens | Python, Ruby | per-language comment token |
| `[was x]` and `…` are never valid code | pre-pass | Go, Ruby, PHP | reserved syntax plus collision check |
| A file is a module, and importing couples files | `move`, `imports` | Go and Java packages, C++ includes, Rust `mod` | `relocate` belongs to the backend |
| Moving is cut, paste, fix imports | `move` | C++ (two files), Python (`global`), Java (file name) | transfers plus `derive` |
| Functions are hoisted, values have a TDZ | `evalorder` | Python (nothing hoisted), Rust (no order) | `needs` facts |
| Effects are ordered within a module | `evalorder` | Java class, Go package, C++ program | effect domains |
| An import cycle is a risk | `evalorder` | Go (illegal), C++ | cycle policy from the backend |
| One config describes the project | `Workspace` | TS itself (F8), C++ variants, Rust `cfg` | projects and contexts |
| Type checking catches a bad rewire | `verify` | TS itself (F4–F6), untyped Python | binding check (§9.1) |
| Reading a project runs nothing from it | implicit | CMake, Gradle, `build.rs` | trust levels |

What **is** universal, and stays:

- edit a projection, diff statelessly against the source, apply a batch;
- outlines made only by replacing source ranges, never by printing syntax;
- one extractor for base and edited models (`parse(print(render(x)))`);
- `@file` sections as the unit, with outline file names carrying no meaning;
- vanishing is never deletion;
- husk owns the wiring;
- one snapshot per phase;
- all or nothing;
- errors that say what to write.

## 3. Backends

### 3.1 What one is

A backend covers one **family**: the languages whose files can refer to each other's symbols through one resolver (Q10).

| Backend | Languages |
|---|---|
| `typescript` | ts, tsx, js, jsx |
| `python` | py, pyi |
| `cfamily` (if selected) | C, C++ and their headers |

It lives in `src/backends/<id>/` and exports one `Backend` object. A static registry lists them. There is no plugin loading: external plugins would freeze the interface before it has met three languages.

A backend may be written partly in its own language. That is private to it: the interface is TypeScript, asynchronous and batched, so in-process and helper-process backends look the same. Rules for helpers:

- started at most once per command (19 ms for Python, so this is cheap);
- started **isolated**: not importing from the project directory, or a repository's own `json.py` would run when husk reads it;
- no network; a versioned handshake;
- a crash is an error for the whole plan, never a partial result.

Toolchains and analyzers load lazily. A TypeScript-only user never pays for Python, and the other way around.

### 3.2 Levels

A level is a promise to users, listed per language in the docs (Q14).

| Level | Needs | Works |
|---|---|---|
| **L0 Read** | frontend | `outline`, `show`, `plan`, doc edits |
| **L1 Rename** | + session, `occurrences`, rename | renames of declarations, members and parameters |
| **L2 Restructure** | + paths, relocate, visibility, order facts | moves, reorders, file renames, visibility |

Reorder is L2 although the core does the text work, because only semantics can tell that it is safe (in C++ it can select a different overload). An op above the backend's level is refused at plan time with `unsupported-by-backend`.

## 4. Outline format v2

```python
# husk outline v2. Edit freely; apply with `husk apply`. Imports are managed by husk.

# @file app/users.py #3f9c1a7e.91b2c0de
def fetch_user[was get_user](db: Db, user_id: str) -> User:
    """Load a user by id."""
    …

class Repo:
    table: str = "users"

    def find(self, id: str) -> Row:
        …
```

Changes from v1:

1. **Header comment token.** The header, banner and read-only lines use the language's line comment. The splitter recognizes the registered tokens at column 0, then requires the one that belongs to that path's language. This is line splitting, as today, and no parser.
2. **Two hashes** (§6.2, Q11). `source` covers the source bytes, `body` covers the section's text as husk printed it.
3. **Quoted paths** when they contain whitespace or brackets: `// @file "src/my file.ts" #…` (F16).
4. **`@reexports` generalizes** to read-only `@wiring` lines, whose content the backend supplies. `@reexports` is still accepted when reading.
5. **An unreadable file doesn't block the project.** Its section becomes a header plus a read-only problem line, and edits to it are refused.

### Markers and placeholders (A13)

The syntax stays, because the owner's syntax is good and works in every language. Its justification changes from "can never be valid code" to "is reserved inside outlines":

- **The core finds markers and `…`**, once, for all languages, outside the opaque spans (strings and comments) that the backend's lexer reports.
- **It blanks markers with spaces and replaces each `…`** with the backend's one-unit stand-in. Offsets are unchanged. Backends whose parsers count bytes or code points convert on their side.
- **Collisions are detected when rendering.** Pristine output must contain no markers and only husk's own placeholders. An item that violates this, say a Go generic whose type parameter is named `was`, is shown read-only with the reason.
- **The same holds for husk's own lines.** A pristine item with a line that would read as an `@file` or `@wiring` line (F21) is shown elided and read-only, so it can't split its section.
- **A marker is never recognized by "the parser failed here".** In Go it wouldn't fail.

## 5. Model and identity

### 5.1 Nodes

```
Node
  category       display only
  native         the language's word for it
  bindings[]     0..n of { name, space, span }
  owner?         container path, when declared outside it
  docs[]         { span, text, references }
  signatures[]   parameters, each saying whether its name is API
  visibility?    { value, spans of the tokens that express it }
  allows[]       rename | move | reorder | doc | visibility
  restriction?   why not, quoted in the refusal
  children[]     nodes
```

- **`allows` replaces kinds in core logic** (A5). A pinned statement is a node that allows nothing. `init` in Go is a node that can't be renamed.
- **Language and engine are separate limits.** `allows` is what the language permits, `SemanticEngine.supports` is what is implemented. Refusals say which one applied.
- **The comparable "shell" is computed by the core** from spans: the node minus children, docs, visibility marks and markers, with binding names as slots. This replaces `shell`, `ignoreExport` and the per-kind cutting.
- **Grouping is the backend's.** Overloads with a hidden implementation are one node with several signatures.

### 5.2 Identity (A4)

| | Is | Used for |
|---|---|---|
| **Node id** | file, source hash, child index path | every op, every internal map |
| **Binding id** | node id, binding index | renames |
| **Display** | `src/repo.ts:Repo#find` | messages, the CLI, `[was]` |

An id is meaningful only against one base snapshot, which is all a stateless plan needs. Before each phase the core converts ids into spans in the current snapshot, carrying them through the edits it applied itself. `Identities`, `findTopLevel(name)` and name-keyed reordering all disappear. Backends receive spans.

### 5.3 Matching

v1's four passes stay. Where a pass finds several candidates with the same display name:

1. the same binding space (`type Color` is not `const Color`);
2. then an equal shell, modulo renames (tells overloads apart);
3. then, only if none of them left its section and their number is unchanged, their relative order;
4. otherwise `ambiguous-…`, with a qualifier that works: `[was src/a.ts:Color~2]`, the second `Color` in that file.

**Never the first one found.**

Matching recurses into children. Moving a child to another parent stays unsupported for now, but as a rule in the diff and no longer a limit of the model. Java and C# will want it (07 §3).

### 5.4 Ops

The op list keeps its vocabulary, loses its special member forms, and gains ids:

| v1 | v2 |
|---|---|
| `rename`, `renameMember` | `rename(binding, to)` |
| `renameParam` | `renameParam(node, signature, index, to)` |
| `move` | `move(node, toFile, position)` |
| `reorder`, `reorderMembers` | `reorder(parent, order: node[])` |
| `setExport` | `setVisibility(node, value)` |
| `renameFile` | `renamePath(from, to)` |
| `doc` | `doc(node, block, text)` |

`plan --json` carries both id and display, plus the language. The text format is unchanged.

## 6. Edits and refresh

### 6.1 One definition of "edited" (A6)

v1 has three: token comparison in `diff`, `normalizeCode` in refresh, byte equality in `--check`. They disagree, and edits fall between them (F15).

v2:

- **Edited** means the body hash doesn't match. Nothing subtler.
- **An edited section must be fully accounted for.** Each difference is an op, formatting, or an error.
- **Formatting is what the backend's token stream leaves out**, and nothing else. Comments are tokens. Python emits indent and dedent, and keeps the comma in `(1,)`. A backend that is unsure keeps the token: a false refusal is class 5 in the testing plan, a lost edit is class 2.
- **Docs compare exactly**, apart from uniform indentation and trailing whitespace. References follow renames at the spans the backend marks, so the core's JSDoc regexes go away.

### 6.2 Refresh (A7)

The second hash lets husk tell, without any state, whether a section was edited and whether its source changed:

| | Body untouched | Body edited |
|---|---|---|
| **Source unchanged** | nothing to do | keep, and plan it |
| **Source changed, or render fingerprint changed** | regenerate | **keep**, report `conflict` |
| **Source gone** | remove | **keep**, report `conflict` |

One rule needs the plan: a section that is absent from the outlines and is the **source of a pending move** is not added back (F14).

A v1 section has no body hash. It counts as untouched only if it equals the fresh rendering, and otherwise as edited.

This is what makes the owner's `husk status` possible. Automatic refresh on today's rules would silently discard work (F13). With these rules `status` is refresh plus plan, both parse-only.

Two small consequences:

- refresh runs no project hooks when invoked implicitly (F20);
- after `apply`, refresh runs **after** `postApply`, so formatters don't leave outlines stale (F17).

## 7. The syntax frontend

| Member | Replaces |
|---|---|
| `fingerprint` | `RENDER_VERSION`, `sectionHash` inputs |
| `render` | `render.ts` |
| `opaqueSpans` | the scanner loop in `prepass.ts` |
| `standIn` | the space-or-`0` rule in `prepass.ts` |
| `parse` → nodes, tokens | `parse.ts` extractor, `tokenize`, `paramTags`, `normDoc`, `isIdentifier` |
| `placeDoc` | `decledit.docEdits` |

Requirements:

- **Parse-only and deterministic across machines** (Q13). Output must not depend on which toolchain version happens to be installed, or committed outlines fail `--check` in CI.
- **Replacement-only rendering.** For Python this was tested: 753 of 753 standard library files round-trip (S5 P2).
- **Parses its own outlines**, after the pre-pass, with the same code as real source.
- **Existing parsers and lexers only.**
- **Fast enough for hooks.** Today's frontend does hono's 268 files in under half a second. That is the bar.

A multi-language frontend library may be shared as a helper between backends. Whether one is used is decided per language in part 2.

## 8. The semantic engine

### 8.1 Phases and change sets (A3)

| Phase | Done by | Notes |
|---|---|---|
| 0. derive | backend | implied intents: parameters propagated to implementations, file follows public class, header follows source. Shown as notes. Runs to a fixed point. |
| 1. paths | backend | all path renames in one batch, so directory and package renames work |
| 2. rename | backend | swaps and chains in one batch |
| 3. relocate | backend | the batch may create files and edit build files |
| 4. visibility | backend | |
| 5. arrange | **core** | by node extents, no language needed |
| 6. docs | **core**, via `placeDoc` | |

A change set has five kinds of change:

| Change | Meaning | Why it is separate |
|---|---|---|
| `respell` | the same occurrence, spelled differently | the binding check follows it |
| `replace` | new wiring text, stating what its names bind to | the check verifies the statement |
| `transfer` | this span moves there, with these edits inside | the core cuts and pastes, so "byte for byte" is structural, and it knows where every moved occurrence went |
| `create` | a new file with a preamble | package clause, include guard, `__init__.py` |
| `move-path` | a file moves | |

There is no delete. Text can leave a file only by transfer, or by a replace that the conservation check accepts (§9.3).

**Why this granularity.** Finer ports (`findReferences`, `addImport`) would put a move algorithm in the core, and there is no common one: Go often needs no wiring, Java may need a file rename, C++ moves two spans in two files and edits a build file. A coarser port (`apply(plan) → files`) would make every backend reimplement phases, atomicity and safety. Batched intents in and structured changes out is the level at which the languages agree.

### 8.2 Projects, contexts and coverage (A10)

- A **project** is what a manifest defines: a tsconfig, a pyproject, a Cargo package, a CMake tree.
- A **context** is one way of resolving it: a referenced tsconfig, a build variant, a platform, a `cfg` set. A file may be in several.
- A backend computes changes over the **union** of contexts. Where contexts disagree about what a span should become, it's an error.
- `coverage()` reports what the session can't see: a source file in no context, an unparsed configuration, a missing compile command. **A gap that could hold references to an edited symbol blocks the op**, with the remedy in the message. Today it is silently skipped (F8).

### 8.3 Build systems

The brief expects some languages to need several build systems, read and write. That is a port *inside* those backends (`BuildSystem` in 06a), because the core has no use for build graphs, only for projects, contexts and changes.

- Each adapter declares the trust it needs to load, and can answer a change with `unneeded`, `edit` or `manual`.
- **`manual` is a refusal with instructions.** Build files that are programs (CMake with computed lists, `setup.py`, Gradle scripts) are not edited on a guess.
- An artifact that can only be read, such as `compile_commands.json`, allows L1. L2 additionally needs `edit` or `unneeded` for the change at hand.
- Build file edits are ordinary changes: same write boundary, same transaction, same diff in `--dry-run`.

## 9. Checks on the result

### 9.1 Bindings preserved

> Every occurrence that survives a phase refers to the same entity afterwards.

The core can verify this for any language, because it applied the edits and so can map every position exactly. It asks the backend only for `occurrences()` before and after, on affected files.

1. Map each earlier occurrence, and its target, through the edits and transfers.
2. The target must be equal in every context. Resolved becoming unresolved is a failure.
3. New text must bind to what its `binds` claims.
4. Unresolved becoming resolved is a risk: something got captured.
5. After a rename, unresolved occurrences spelled like the old name are a risk (`x.find` on an untyped `x`), requiring `--accept-risk`.

It runs after every semantic phase and after arrange. The prototype flags all four bugs it was given that today's checks miss, with no false positives on the move fixtures (S5 P1).

### 9.2 Outline closure

> Outlining the result gives exactly the edited outline, up to the declared renames and derived changes.

This is oracle O3 from the testing plan, promoted from the fixture harness into `apply`. It is parse-only, language-independent, and stops wrong-declaration bugs like F1 and F2 regardless of their cause.

It can't be promoted as it is (S5 P3):

- it must compare under §6.1. Today's version shares the tokenizer's blind spots and misses F15;
- it sees only what an outline shows. A damaged body passes, which is what §9.3 is for.

### 9.3 Conservation

> Code changes only where a change had a reason to change it.

The core applies the changes, so it can hold each one to a narrow footprint:

| Change | May remove |
|---|---|
| `respell` | exactly one occurrence |
| `replace` in source | text within a wiring span (imports, includes, package and export lists), within a node's visibility marks, or within one occurrence including its qualifier (`ns.f` → `f`) |
| `replace` in an artifact | anything. It is shown in the diff, and only declared read-write artifacts qualify |
| `transfer` | nothing. The text must arrive unchanged apart from its inner changes |
| arrange | nothing. The result is a permutation of the node extents |
| docs | only the doc's span |

Anything else is refused as `unexplained-edit`. The frontend supplies the wiring spans and the engine the occurrence extents. This rule has not been prototyped.

### 9.4 Order

The backend supplies facts and the core keeps v1's four rules, reporting only what is new:

| v1 rule | Generalized | TS | Python | C++ | Go | Rust |
|---|---|---|---|---|---|---|
| R1 TDZ | a `needs` pair is out of order | TDZ | everything read at load | declare before use, bodies too | none | none |
| R2 effect order | effects in one domain changed sequence | module | module | program, partly unspecified | package, depends on file order | none by default |
| R3 cycles | a new cycle in `loads`, judged by `cycles` | risk | risk or error | allowed | error | allowed within a crate |
| R4 effect relocation | an effect changed domain | module | module | translation unit | package | none by default |

The per-language columns are illustrations. Pinning them down is part 2.

### 9.5 What these checks cannot catch

This has to be explicit, because it is the part each backend's design must cover by refusals or residual reports:

| Not caught | Example | Handled by |
|---|---|---|
| same binding, different meaning | `global n` after a move | backend refusal |
| identity visible at run time | `__name__`, pickles, reflection | backend `residual` |
| patchability | `mock.patch("util.now")` | backend's choice of import form, `residual` |
| names inside strings | dependency injection, routes | core residual scan |
| what was never resolvable | dynamic dispatch, macros | risk rules 4 and 5, coverage |
| wrong answers from the analyzer itself | | `--verify`, corpus testing |

### 9.6 Which mechanism handles which finding

| Finding | Prevented by | Backstop |
|---|---|---|
| F1, F2 | identity | closure, conservation |
| F3 | intents carry every binding | bindings |
| F4, F5, F6 | backend conflict checks | bindings |
| F7, F9–F12 | write boundary | |
| F8 | contexts | coverage |
| F13, F14 | refresh rules | |
| F15 | edit accounting | closure, once it uses the same accounting |
| F16 | quoted paths | per-file problems |
| F21 | collision detection | per-file problems |
| F17, F20 | hook ordering and rules | |
| F18 | Q12 | |
| F19 | edit commands use binding spans | |

## 10. Writing and trust

### Write boundary (A11)

Every change passes through the core before commit:

- **Path:** canonical, inside the root with symlinks resolved, not under `.git`, not the outline directory, not husk's config.
- **Ownership:** a source file belongs to the backend changing it and is not excluded; any other file must be a declared read-write artifact.
- **Bytes:** encoding and BOM detected and preserved. A file that can't be decoded losslessly is read-only.
- **Form:** the file's line endings and mode are kept. Symlinks are refused.
- **Transaction:** temporary files, then a journal of originals for the rename step, so a failure there rolls back. The snapshot is compared with the disk before writing, so a file changed during apply aborts it.

### Trust (A12)

| Level | Allows | Used by |
|---|---|---|
| `parse` | reading files | `outline`, `plan`, `status`, `show` |
| `resolve` | also configuration and installed dependencies, executing nothing | `apply`, by default where possible |
| `execute` | running project code: CMake configure, `build.rs`, proc macros, Gradle | `apply`, only with consent |

Consent is per repository and stored in user-level state or given as a flag. A repository can't grant it to itself through `husk.config.json`.

## 11. Configuration and multi-language projects

This section covers only what the interfaces need. The UX is part 3.

```jsonc
{
  "mode": "committed",
  "layout": "packed",
  "languages": {
    "typescript": { "tsconfig": "tsconfig.json" },
    "python": { "include": ["services/**/*.py"] }
  }
}
```

- **Languages are listed, not detected at run time.** `husk init` detects and writes the list. Otherwise upgrading husk would add outlines and fail `--check` in CI.
- **A config without `languages` means `typescript`**, and today's top-level TS options keep working.
- **Common options stay at the top.** Each backend contributes a schema for its own block, and `schema.json` is assembled from them.
- **Each file has exactly one owner.** Overlaps are a configuration error, settled by `include`.
- **One plan spans all languages and is one transaction.** Each backend gets its own intents. A move between families is refused.
- **An outline file holds one language**, so editors can highlight it and the banner has one comment syntax. Sections may still be pasted anywhere, as today. The proposed name keeps `.dir.husk`: `src.py.dir.husk`, with per-file outlines already reading `a.py.husk`. The naming can wait for part 3.

## 12. From the current code to this

### Target layout

```
src/
  backend-api/     the contract; imports nothing
  core/
    outline/       split, pre-pass, print, layout
    model/         nodes, identity, shells
    diff/          matching, accounting
    apply/         phases, change application, position mapping, arrange
    checks/        bindings, closure, conservation, order
    write/         boundary, transaction
    project/       config, registry, scan, hooks
  backends/
    typescript/{syntax,semantics}/
    python/{syntax,semantics,helper}/
  commands/  cli/
```

A test enforces the direction: `core` imports neither `backends` nor `typescript`.

### Every current file

| File | Goes to |
|---|---|
| `model.ts` | core, rewritten as nodes |
| `model-compare.ts` | deleted, replaced by the body hash |
| `plan/plan.ts`, `plan/format.ts` | core, ids added. Member notation comes from display strings |
| `project/base.ts` | core, calls the frontend |
| `project/config.ts`, `project/scan.ts` | core, plus the registry |
| `project/hooks.ts` | core |
| `outline/syntax.ts` | backend: TS |
| `outline/render.ts` | backend: TS syntax |
| `outline/prepass.ts` | split: marker logic to core, lexer to TS |
| `outline/parse.ts` | split: sections to core, extractor to TS |
| `outline/print.ts` | core, comment token added |
| `diff/diff.ts` | core. JSDoc, export, accessor and identifier rules leave |
| `diff/tokens.ts` | split: comparison to core, scanner to TS |
| `engine/workspace.ts` | split: overlay to core, language service to TS |
| `engine/locate.ts` | backend: TS, span lookup in place of name lookup |
| `apply/apply.ts` | split: phases to core. Propagation and external contracts become TS `derive` |
| `apply/rename.ts` | backend: TS rename phase |
| `apply/move.ts`, `apply/imports.ts` | backend: TS relocate. Cut and paste leaves |
| `apply/arrange.ts` | core, by spans |
| `apply/decledit.ts` | split: docs to TS `placeDoc`, export to TS visibility |
| `apply/residual.ts` | split: text scan to core, string and specifier scan to TS |
| `apply/verify.ts` | split: before/after comparison to core, checker to TS |
| `apply/commit.ts` | core write |
| `check/evalorder.ts` | split: rules R1–R4 to core, analysis to TS |
| `commands/outline.ts`, `commands/plan.ts`, `commands/apply.ts`, `commands/init.ts` | stay, language-free |
| `commands/edit.ts` | stays, edits by binding span |
| `commands/show.ts` | stays, uses node extents |
| `util/text.ts`, `util/unidiff.ts` | core |
| `cli/main.ts`, `cli/bin.ts` | stay |

Diagnostic codes keep their names where the core owns the concept. Codes that only make sense for TypeScript get a prefix: `typescript/move-jsx-target`, `typescript/move-namespace-conflict`, `typescript/ts-nocheck-boundary`, `typescript/namespace-reexport`. `eval-tdz` becomes `order-violation`, and `export-in-use`, `cannot-export` and `export-added` become their `visibility` equivalents, with the old names documented as aliases for one release.

### Order of migration

TypeScript is migrated completely before Python gets an engine, so the existing 720 tests judge the refactor.

| Step | Content | Gate |
|---|---|---|
| **N0** | 0.1.x fixes (Q15), each with a fixture from S5 | existing tests plus the new fixtures |
| **N1** | node identity and bindings, inside the current structure | goldens unchanged apart from ids in JSON |
| **N2** | closure check in `apply`; conservation for arrange and docs; write boundary | goldens unchanged |
| **N3** | format v2: hashes, accounting, refresh | property: refresh never changes an edited section |
| **N4** | extract the TS syntax frontend; registry and config | round-trip corpus identical; import-direction test |
| **N5** | extract the TS engine: snapshots, change sets, contexts | fixtures and refactor monkey clean |
| **N6** | binding check; conservation for backend changes; order facts | no false positives on fixtures and corpus |
| **N7** | Python L0 | round-trip on the stdlib and a corpus; core diff has no Python branch |
| then | Python L1, L2 | per its part 2 design |

N7 only depends on N1–N4, so Python reading can ship while N5 and N6 are underway.

### Testing

- Fixtures move to `test/fixtures/<backend>/<area>/<case>`, and the harness stays one.
- A **conformance suite** runs against every backend: round-trip, no-op plan, duplicate names, refresh properties, write boundary, CRLF and encodings.
- O4 (runtime equivalence) and the refactor monkey take a per-backend "how to run" and "how to check".
- The monkey must **generate** what the corpus lacks: duplicate names, multi-binding declarations, capturing moves.

### Fate of the v1 decisions

| | |
|---|---|
| D1 Node and TypeScript | stays, for the core |
| D2 all top-level declarations | stays, recursively for containers |
| D3 two modes | stays |
| D4 imports hidden | stays, as "wiring is hidden" |
| D5 no create or delete | stays, and closure plus conservation enforce it |
| D6 safety model | stays, generalized in §9.4 |
| D7 propagation and consistency | stays. Semantic propagation becomes `derive`; parameter and doc reconciliation stays in core |
| D8 name and `.husk` | stays |
| D9 TS language service, pinned 6.0.3 | stays, inside the TS backend. The [7.1 RC](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/) of 2026-12-04 documents program, checker and file system APIs, and no rename or references API |

## 13. Alternatives rejected

| Alternative | Why not |
|---|---|
| One package or command per language | Owner's decision. It would also make one transaction over a mixed repository impossible. |
| LSP as the backend interface | No relocate, no batch against a snapshot, no order or coverage, and uneven quality between servers. A backend may use a language server internally. |
| One generic syntactic backend for all languages | Can't resolve names, so it can do L0 at most. It is a candidate helper for frontends. |
| A common semantic model or index that the core refactors over | It would be a compiler front end per language, flattened to the common denominator. The core needs only occurrences and targets. |
| A language-neutral outline syntax | Loses "models already write it fluently", highlighting and replacement-only rendering. |
| A different marker per language | More to teach. Collisions are rare and detectable. |
| Hidden ids in the outline | Rejected in 01 §3.1 for reasons that still hold. Ids here are never printed. |
| A state directory of pristine outlines | Breaks statelessness and clones. It would enable three-way merge, so it can be revisited for that. |
| A backend plugin API now | Freezes the interface too early. |

## 14. What part 2 can rely on

Part 2 can start before this review ends, because most of it is about the languages and not about husk.

**Independent of this document:** semantics, coupling rules, build systems, the refusal list, the tool survey.

**Depends on it, and may move with the review:** how findings map onto `allows`, phases, `needs`/`effects` and levels. Each language document keeps that mapping in its last section, so a change here touches one section there.

Each language document answers the same questions:

1. **Scope:** versions, dialects, file types, what is excluded.
2. **Declarations:** what is a node, what it binds and in which spaces, duplicates, nesting, owners.
3. **Names:** scoping, resolution, shadowing, which names are API.
4. **Coupling:** modules, imports and exports, re-exports, visibility, what a file's path means.
5. **Project artifacts:** manifests and build systems, which are read, which written, which execute code.
6. **Order:** what must precede what, effect domains, cycles.
7. **Each op:** exact semantics, required rewiring, refusals, risks, residuals.
8. **What can't be known statically,** and what husk does about it.
9. **Docs:** attachment, reference syntax.
10. **Formatting:** which tokens are significant.
11. **Options to build on,** per artifact, evaluated against 1–10: capability, license, maintenance, runtime, distribution, with a spike for the favourite.
12. **Test oracles:** checker, runner, corpus.
13. **Mapping onto the contract,** and any change it demands here.

## 15. What has not been validated

- **No part of this is implemented.** The contract type-checks, including an exercise that expresses the hard cases from S5. That shows expressibility, not that it works.
- **The binding check** was prototyped for TypeScript moves only. Its false-positive rate on renames, on large refactors and in dynamically typed code is unknown, and so is its cost with an analyzer slower than TypeScript's.
- **Python** was tested for format and offsets only.
- **C++ is the least certain fit:** contexts, one logical declaration in two files, templates and macros. If one language forces a change to the contract, expect it to be this one.
- **Conservation, refresh rules and matching rule 3** are reasoned, not prototyped.
- **Go** was checked against its specification and never executed.
