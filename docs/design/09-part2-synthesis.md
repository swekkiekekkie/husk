# 09 — What the language research means

Status: **accepted by the owner (message 21)** Synthesizes the five documents in `languages/`.

This is the one place that collects (a) what part 2 changes about part 1 and (b) every decision it asks of the owner. `06`, `06a`, `07` and S5 are under review and were left untouched: everything below is a proposal against them.

Contents:
1. [The conclusions](#1-the-conclusions)
2. [Per language](#2-per-language)
3. [The safety model has to change](#3-the-safety-model-has-to-change)
4. [Amendments to part 1](#4-amendments-to-part-1)
5. [Statements in part 1 that are wrong](#5-statements-in-part-1-that-are-wrong)
6. [Decisions](#6-decisions)
7. [What to do next](#7-what-to-do-next)
8. [How far to trust this](#8-how-far-to-trust-this)

## 1. The conclusions

1. **The architecture holds in shape and fails in one central claim.** One core, two-part backends, snapshots, core-owned writes and the phase pipeline survived all five languages. The claim that three language-neutral checks make any backend safe (06 A8, §1) **did not survive any of them.**
2. **Safety is mostly per-language work.** The core can compare whatever a backend reports, but knowing *what to report and what to refuse* is the real content of each backend. Each language document's refusal catalogue is as important as its tool choice.
3. **No language has a refactoring engine we can use.** All five studies independently end at the same design: use the language's analyzer as a library for "what does this refer to", and write rename and relocate ourselves. That is what husk already does for TypeScript moves. No parsers need writing.
4. **Reading is cheap everywhere, restructuring is not.** L0 is feasible in all five without running project code. L2 ranges from solid with refusals (Go, Python) to a narrow subset (C/C++).
5. **There is no shared frontend.** Each language needs its own parser, loaded the same way (`languages/00-shared-frontend.md`).
6. **Analysis runs project code far more often than expected.** Merely loading a project executes code from it through `cargo metadata`, javac plugins, Pyrefly, Rope, CMake and Gradle. The trust model is a requirement and not a refinement.
7. **Top-level-only is the wrong axis for safety.** Every language has silent behaviour changes at T0. Widening the scope adds problems, but staying at T0 doesn't avoid them (08).

## 2. Per language

| | Python | Go | Java | Rust | C/C++ |
|---|---|---|---|---|---|
| **Frontend** | Pyright's parser + Ruff as validator | `go/parser` as WASM | tree-sitter fork (unrun), else javac | `ra_ap_syntax` as WASM | tree-sitter + guards + macro table |
| **Engine** | Pyright in process | own helper on `go list` + `go/types` | own helper on `jdk.compiler` | own helper on rust-analyzer's crates | own helper on Clang LibTooling |
| **Engine was run** | **yes** | no | **yes** | no | no (libclang as a stand-in) |
| **Build files** | TOML edited, scripts refused | `go.mod`, `go.work` edited | read several, write none | manifest paths edited | read all, write CMake literals first |
| **Needs to apply** | nothing but husk | Go toolchain | JDK | toolchain, native helper, usually consent to execute | native helper, installed compiler |
| **Realistic level** | L2 with refusals; members risk-gated | L2 in two steps | L2 when it compiles with a complete classpath | L2, mostly at `execute` trust | L1; L2 a narrow opt-in subset |
| **Useful at T0** | high | high | **limited: a package restructurer** | high | medium |
| **Tiers within reach** | T1, narrow T2 | T1 (T2 barely exists) | T1, T2 | T1 | T1 |
| **Difficulty in 07** | medium to high | low | medium | medium to high | very high |
| **Difficulty found** | medium to high | **medium to high** | **high** for moves | **high** | very high |
| **Biggest risk** | accuracy and bulk speed on untyped code | meaning carried by files and implicit interfaces | access and override changes on every package move | resolution depends on location; macros | meaning depends on the translation unit |
| **Document** | `languages/python.md` | `languages/go.md` | `languages/java.md` | `languages/rust.md` | `languages/cfamily.md` |

**Implementation order: Python, Go, Java, Rust, C/C++.** Java moves ahead of Rust compared with 07: its engine ran successfully here, needs no native binary and no consent to execute. If Java's narrow T0 product doesn't interest you, put Rust before it.

## 3. The safety model has to change

### 3.1 The evidence

Each study built refactors meant to change behaviour while looking valid. These are **adversarial sets, not failure rates.**

| Language | Cases | Pass the checks of 06 §9 | Of those at T0 | How established |
|---|---|---|---|---|
| Go | 14 | 14 | 13 | predicted from spec and source, not run |
| Python | 26 | 23 pass bindings and type check | | run, checks simulated |
| Java | 48 | 37 | 29 | run, checks simulated |
| C/C++ | 47 | 32 | 29 | run, checks simulated |
| Rust | 59 | 25 | | changes run, checks judged from their definitions |

The causes are the same everywhere, and none of them is a name binding:

| Cause | Examples |
|---|---|
| **relations** | a move makes or breaks an override (Java, C++), an interface is no longer satisfied (Go), an impl disappears (Rust) |
| **environment of the code** | language version (Go), `cfg` and edition (Rust), flags and pragmas (C++), module globals (Python) |
| **implicit references** | constructors (Java), operators and conversions (C++), `Drop` (Rust) |
| **position as meaning** | field order (all five), const groups (Go), macro order (Rust) |
| **reachability** | the import, link member or module that registered something is no longer loaded (Go, Python, C++) |
| **names as data** | reflection, serialization, test discovery, frameworks (all five) |

### 3.2 How much the obvious fix recovers

The obvious fix is to let backends report facts and relations, which the core compares. It was measured where the data allowed:

| Set | Mechanism | Caught |
|---|---|---|
| Java, 29 blind T0 cases | relations, facts and implicit calls | **14** |
| | plus order rules | **17** |
| | left over: names as data, reflection, serialization, anonymous class numbering | 12 |
| C/C++, 32 blind cases | entity identity | 4 |
| | comparing the linked programs before and after | **31** |

So **facts are necessary and recover about half.** The remainder needs per-language refusals, honest residuals, or a stronger oracle. The linked-program result is the most promising lead: for a pure move or rename the compiled artifact should barely change, whatever the language. It was tried on tiny programs only, needs `execute` trust, and flagged 1 of 9 harmless controls.

### 3.3 The proposed model

| Layer | Owner | Trust needed |
|---|---|---|
| 1. Structural: closure, conservation, edit accounting, write boundary | core | parse |
| 2. Bindings, over entities and including implicit references | core compares, backend reports | resolve |
| 3. Facts and relations: an open list per backend | core compares, backend defines | resolve |
| 4. Refusal catalogue: what is known to be undecidable | backend, each rule with a fixture | resolve |
| 5. Residuals and risks: names as data | backend reports, user accepts | resolve |
| 6. Optional: compiler, tests, artifact comparison | `--verify` levels | execute |

Layer 1 is what can still guarantee that husk never loses code and never does something other than the edit (conservation, which it depends on, isn't prototyped yet). Nothing can guarantee that behaviour is unchanged. `docs/safety.md` promises "either correct or refused", and that promise can't be carried over (Q19).

## 4. Amendments to part 1

These replace the five lists of demands in the language documents and absorb B1–B7 of `08`. The last column maps every numbered demand, so none is lost.

**Prio:** *now* = before any interface is implemented; *L1*, *L2* = before that level ships.

| # | Amendment | Changes | Prio | Covers |
|---|---|---|---|---|
| **AM1** | Checks are an open list. Sessions report **facts** (key, value per node) and **relations** (overrides, satisfies, implements), and the core compares them across the edit. Replaces A8. | 06 §9, `Session` | now | Go 2, 3 · Rust 2 · Java 1 · C++ C1 · 08 B6 |
| **AM2** | A target is an **entity** (key, selected declaration, role, linkage), not a span. Occurrences can be implicit (zero width), carry an expansion instance, include binding sites, lie in strings and comments, and be spelled differently under normalization. | `Target`, `Occurrence` | now | Go 10, 14 · Rust 1, 3, 10 · Java 2, 10 · Python C6, C9 · C++ C2 |
| **AM3** | Identity: owner is part of the key at every depth; one binding can have several declarations and several spaces; nameless nodes have a qualifier; markers take signatures and paths; parameters and API names link across declarations. | 06 §5, `Binding` | now | Go 1, 11 · Rust 9, 13 · Python C5, C14 · C++ C14 · 08 B5 |
| **AM4** | Contexts apply to nodes and occurrences. A context may be only known after open (configuration + translation unit). Coverage is per batch, with gaps as spans and the names they could hide. Contexts can depend on each other. | 06 §8.2 | now | Go 15 · Rust 4 · Java 14 · C++ C3, C4 |
| **AM5** | The engine sees **every** op, reorders and docs included, and can refuse or add risks, also on behalf of a parent or neighbour. | `Intent`, `derive`, `placeDoc` | now | Go 8 · Java 4 · Python C4, C7 · C++ C5 |
| **AM6** | Order facts carry context, severity and reason, cover child order, allow partial orders and initialization triggers. Load edges have kinds, cycles are judged one by one, and lost reachability is a rule (R5). | 06 §9.4, `OrderFacts` | now | Go 4 · Rust 5, 14 · Java 13 · Python C2, C3 · C++ C9, C16 |
| **AM7** | Wiring is not inert. It can be created and transferred (`mod`), be add-only and position-sensitive, leave a `pass`, and insert at anchors where nothing was. An emptied file may be deleted. | 06 §8.1, §9.3 | L2 | Rust 7 · Java 5 · Python C10 · C++ C11 |
| **AM8** | Destinations are containers, shown recursively, with transparent containers and barriers that arrange won't cross. Transfers can re-indent, token-aware, and may create an empty enclosing block. | 08 B1–B4, `relocate` | now | Go 7 · Rust 12 · Java 11, 12 · Python C12 · C++ C6, C7 · 08 B1–B4 |
| **AM9** | Change vocabulary: whitespace-only format changes checked against tokens, respell into several bound names, modifier edits, visibility that is part of the name, creates that take a user choice. | `Change` | L1 | Go 5, 12, 13 · Rust 8 · Java 7 |
| **AM10** | Phases are checked only at consistent states. Packages and directories are entities with their own intents. `affected` includes negative dependencies and may answer coarsely. | 06 §8.1, `affected` | now | Java 3, 6, 15 · Rust 15 · Python C11 |
| **AM11** | Trust is about **processes**: *parse*; *inspect* (approved installed toolchains in a hardened invocation, no project code, config read as data); *execute*. Tested with payload repositories in the conformance suite. | 06 §10, `Trust` | now | Go 6 · Java 17 · Python C8 · C++ C12 |
| **AM12** | The core can provide a **materialized copy** of a snapshot, because toolchains read disks. Build edits are verified by reloading the graph, and a build change is a batch naming its target. | `Snapshot`, `BuildSystem` | L2 | Rust 11 · C++ C10 |
| **AM13** | Frontend: strict (no new problems against pristine), dialect per file, options to parse, a render guarantee for stand-ins, pre-blanking, language-translated lexing, malformed-marker collisions, token coverage tests, extents confirmed by the engine. | `SyntaxFrontend` | now | Go 9 · Rust 6 · Java 8, 9 · Python C13, C15 · C++ C8, C13 |
| **AM14** | Support is declared per op, node kind, tier and trust level. | `supports` | now | C++ C15 · 08 B7 |
| **AM15** | Rename accounting by spelling: every same-spelled occurrence is proven related, proven unrelated, or a risk. Public-path loss and artifact occurrences are first-class. | 06 §9.1 rule 5 | L1 | Python C1 · Rust 16 · Java 16 |

`06a` will need a real revision for this. I recommend doing it once, after your review, and proving it with the two engines that already run (TypeScript and Pyright) before a third language depends on it.

## 5. Statements in part 1 that are wrong

Found by testing, listed so you can discount them while reading.

| Where | Says | Actually |
|---|---|---|
| 06 A8, §1 | three checks mean "a backend bug should produce a refusal, not a bad write" | false in all five languages (§3) |
| 06 §5.3, 07 §3 | the model allows moves beyond the top level later | the contract can't express them (08 §3.1) |
| 06 §2, §9.4 | Rust has no order | fields, variants, macros, link sections |
| 06 §9.4 | Go's effect domain is the package | the program |
| 06 §9.4 | C++ import cycles are allowed | a risk |
| 06 §8.1 | "header follows source" as an implied move | unsafe as a default |
| 06 §10 | `resolve` executes nothing | not achievable as defined with `go list`, cargo, GCC include discovery |
| 06 §7, S5 P2 | CPython's `ast` round-trip points to a usable frontend | depends on the user's interpreter version, so it fails Q13 |
| 07 §1 | Go is low difficulty | medium to high |
| 07 §2 | Java edits build files and has one context per file | the opposite |
| 07 §5 | tree-sitter may serve all frontends; gopls only extracts to a new file | no shared frontend; gopls now moves across packages, with a value-changing bug found by reading |

## 6. Decisions

Q10–Q16 are in `06`, Q18 in `08`. New ones follow, with a recommendation each.

### 6.1 Across languages

| # | Question | Recommendation | Needed before |
|---|---|---|---|
| **Q19** | What does husk promise, now that "correct or refused" can't hold? | "Never loses code, never does other than the edit, refuses what it knows to be unsafe, lists what it can't know." Per-language safety pages. | any new backend |
| **Q20** | Accept AM1–AM15 as the basis for revising 06 and 06a? | Yes, after your read. | implementation |
| **Q21** | May the one npm package pull per-platform helper binaries as optional dependencies? It stays one codebase, command and install, but the published artifacts multiply. | Yes, only for languages that need it (Rust, C/C++). It is the only way to those engines. | Rust |
| **Q22** | May apply run installed toolchains without full consent to execute (*inspect*)? | Yes, hardened and tested with payload repositories. | Go |
| **Q23** | May husk make edits the outline didn't show (widen visibility, move methods with their type, edit wiring)? | Only derived edits, listed in the plan. Widening needs `--accept-risk`. Never keep compatibility re-exports. | L2 anywhere |
| **Q24** | May a move delete a file it emptied, or create an empty container to move into? | Yes to both, as narrow exceptions to D5. | Java, C++ |
| **Q25** | Is order that carries meaning (fields, variants, components) an error or an acceptable risk? | Error at first. This is stricter than TypeScript today. | L2 anywhere |
| **Q26** | Implementation order? | Python, Go, Java, Rust, C/C++. | after Python |

### 6.2 Per language

All questions the language documents ask, so that this is the only list.

| Language | Id | Question | Recommendation | Same as |
|---|---|---|---|---|
| **Python** | P-Q1 | vendor a pinned Pyright source build, an internal API? | yes, as D9 does for TypeScript. **Blocks Python** | |
| | P-Q2 | syntax 3.8–3.15 and stubs in; Python 2, notebooks, Cython out? | yes | |
| | P-Q3 | preserve import form, no compatibility re-exports? | yes | Q23 |
| | P-Q4 | member renames with unproven same-name uses need acceptance per op? | yes | |
| | P-Q5 | reordering where order is API: error? | yes | Q25 |
| | P-Q6 | no visibility op at first? | yes | |
| **Go** | D-Go1 | engine built locally or prebuilt? | built by the user's toolchain | Q21 |
| | D-Go2 | implied edits, and may husk export a name? | implied yes, export never | Q23 |
| | D-Go3 | refuse cgo without consent to execute? | yes | Q22 |
| | D-Go4 | group specs movable in the first L2? | no, whole groups first | Q18 |
| **Java** | J1 | a JDK for reading if no grammar proves correct? | fallback only | Q13 |
| | J2 | ship the narrow T0 product? | yes, described as package restructuring | Q18 |
| | J3 | widen visibility? | derived, listed, accepted | Q23 |
| | J4 | Lombok and processors without consent to execute? | refuse L1 and L2 | Q22 |
| | J5 | delete emptied files, rename packages in one edit? | yes | Q24 |
| **Rust** | RQ1 | L1 and L2 need consent to execute in most workspaces? | yes, asked once per repository | Q22 |
| | RQ2 | which cfg contexts? | host, test, default and all features, configured targets | |
| | RQ3 | widen visibility automatically? | minimally, listed, accepted for fields and members | Q23 |
| | RQ4 | keep old public paths with `pub use`? | no | Q23 |
| | RQ5 | toolchain window? | what the pinned crates support, plus one if the corpus passes | |
| **C/C++** | 1 | L2 as a narrow subset, after L0 and L1? | yes | |
| | 2 | native helper of 20–30 MB per platform? | yes | Q21 |
| | 3 | run the installed compiler without full consent? | yes | Q22 |
| | 4 | a per-repository macro table for readable outlines? | yes | |
| | 5 | first build systems? | compile commands for L1, CMake for L2 | |
| | 6 | approve its contract changes? | through AM1–AM15 | Q20 |

## 7. What to do next

1. **You:** finish 06, then read this. Q18, Q19, Q20 and P-Q1 unblock everything for Python.
2. **Revise 06 and 06a** in one pass from your answers.
3. **Python, before implementation:**
   - build Pyright from pinned source;
   - close the bulk speed gap (18 s against a 15 s bar, and two cases below the accuracy bar on that path);
   - prototype AM15 and measure its false-risk rate, as it decides whether member renames are usable.
4. **Testing plan for multi-language,** like `03`: the adversarial sets from the five studies become the conformance fixtures. They currently exist only as tables in the documents.
5. **Spike artifact comparison** (§3.2) on Python code objects and one real C++ project.
6. **Part 3 (UX).** Two findings feed into it: `husk status` must never need more than parse trust, and consent to execute needs a UX of its own.

## 8. How far to trust this

- **Every language document is research, not a validated design.** Each has a "not verified" list and a section of what was re-checked in a second pass.
- **Re-checked:** the most load-bearing claims of each, by re-running or re-reading primary sources. One was false and is corrected (Pyright and PEP 798). The rest of each document was read in part, not re-verified.
- **Never executed:** all of Go (no toolchain), rust-analyzer, Clang LibTooling, clangd, Maven, Gradle, Bazel, Meson, MSBuild, the Java grammar fork.
- **Linux only.** Corpora are mostly standard libraries and system headers, which are unlike application code.
- **AM1–AM15 are not prototyped as an interface.** §3.2 is the only measurement of whether the central one works.
