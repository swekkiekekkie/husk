# 07 — Language selection

Status: **proposal, needs the owner's decision** before part 2 starts.

## 1. Proposal

**Python, Go, Rust, C/C++ and Java**, next to the existing TypeScript/JavaScript. C# is first reserve.

Five languages is enough that every assumption in `06` §2 gets challenged by at least one, and few enough to research each properly.

| | Why it's in | What it tests in the architecture | Expected difficulty | Design first up to |
|---|---|---|---|---|
| **Python** | decided; the largest audience for agent-driven refactoring after TS | significant whitespace, docs inside bodies, nothing hoisted, parameter names as API, weak static resolution | medium to high | L2 |
| **Go** | large audience, uniform projects, official analysis libraries | package = directory, visibility = name, marker collision, file order affects init, cycles illegal | **low** | L2 |
| **Rust** | large and growing audience, users who value a tool that refuses over guessing | `mod` tree apart from files, `impl` away from the type, macros, `cfg` contexts, code execution during analysis | medium to high | L2 |
| **C/C++** (one backend) | named in the brief, and where moving code by hand hurts most | declaration and definition in two files, order everywhere, build systems, contexts, preprocessor | **very high** | L2 on paper, expect L1 first |
| **Java** | very large enterprise codebases | file name follows class, package follows directory, class-level init order, build tools that execute code | medium | L2, see §3 |

## 2. How they were chosen

1. **Does it break an assumption nobody else breaks?** Languages that only repeat another's challenges wait.
2. **Is husk useful there within its scope?** That scope is top-level declarations, reorganizing.
3. **Is there something to build on?** An existing parser and an existing resolver, since we write neither.
4. **Audience.**

### What each assumption is tested by

| Assumption under test | Python | Go | Rust | C/C++ | Java |
|---|---|---|---|---|---|
| Token significance and layout | ● | | | ● | |
| Duplicate names in a scope | ● | ● | | ● | ● |
| Nesting and detached owners | ● | ● | ● | ● | ● |
| Visibility that isn't a keyword | ● | ● | | ● | |
| Coupling that isn't import = file | | ● | ● | ● | ● |
| Ops that imply other ops | | ● | ● | ● | ● |
| Ordering and effect domains | ● | ● | | ● | ● |
| Several contexts per file | | ● | ● | ● | |
| Build files to edit | | | ● | ● | ● |
| Analysis that executes code | | | ● | ● | ● |
| Binding check under weak resolution | ● | | | ● | |

## 3. A scope problem with Java and C#

In both, nearly all code is class members, and a file usually holds one top-level type. Under v1's scope (only top-level declarations move) husk would be **a class and package mover with renames**. Moving a method to another class is the refactor users would expect, and it is a different operation: receivers and call sites change, not just imports.

The model in `06` allows it later, and the diff refuses it for now. I suggest the Java design covers today's scope and records what member moves would need, without designing them.

## 4. Not now

| Language | Why not now |
|---|---|
| **C#** (reserve) | Roslyn is probably the best refactoring API of any language, so it is cheap to add later. Most of what it would teach us comes from Java and C++ (partial classes, MSBuild). Swap it for Java if that is your audience. |
| Kotlin | Belongs in a JVM family with Java (Q10). Worth a section in the Java design so that backend isn't built Java-only. |
| Swift | Argument labels are already in the contract. The tooling is centred on Apple platforms. |
| PHP | A plausible later addition. `…` is a valid identifier, which the format handles. Autoloading by path resembles Java. |
| Ruby | The weakest static resolution of those considered, and both outline tokens collide. Likely L0 only. |
| Vue, Svelte, other embedded formats | A file with several languages breaks "one owner per file". That needs its own design. |

## 5. What appears to exist to build on

This is a first look to make sure that no proposed language is a dead end. It is **not** part 2's investigation: candidates marked † come from memory and weren't checked today.

| Language | Syntax candidates | Semantic candidates | First concern |
|---|---|---|---|
| Python | CPython `ast` and `tokenize` (tested in S5), tree-sitter†, LibCST† | [Pyrefly](https://pyrefly.org/en/docs/IDE-features/) (1.0 in May 2026; rename, import updates on file move), ty (beta), Pyright, Rope† | which can be driven as a batch over an overlay and answer "what does every occurrence bind to" |
| Go | `go/parser`†, tree-sitter† | `go/packages` and `go/types`†, gopls ([transformations](https://tip.golang.org/gopls/features/transformation), including extract to new file) | gopls internals aren't importable†, so probably our own helper over the libraries |
| Rust | `ra_ap_syntax`†, tree-sitter† | [rust-analyzer as crates](https://docs.rs/crate/ra_ap_ide/latest) | the crates are versioned as frequent 0.0.x snapshots. Macros and `build.rs` need `execute` trust |
| C/C++ | tree-sitter†, Clang† | clangd†, Clang LibTooling†, [clang-move](https://clang.llvm.org/extra/doxygen/Move_8h_source.html) | needs compile commands. The preprocessor limits L0 fidelity as well |
| Java | tree-sitter†, JavaParser†, JDT† | Eclipse JDT and JDT LS†, [OpenRewrite](https://docs.openrewrite.org/recipes/java/changetype) | whether move refactorings run headless |

Q13 (reading needs no toolchain) pulls every frontend towards a bundled parser. Whether one shared tree-sitter helper can serve several frontends is worth answering once, across all five, at the start of part 2.

## 6. How part 2 would run

- **One document per language**, `docs/design/languages/<language>.md`, following the 13 questions in `06` §14.
- **Requirements before tools,** as the brief says. Questions 1–10 are finished before 11 is opened, so the tool survey doesn't shape the requirements.
- **In parallel**, since the languages don't depend on each other. Only question 13 depends on your review of part 1.
- **Depth:** Python to implementation-ready, with spikes. C/C++ next in depth, because it is the likeliest to force a contract change, and that is cheapest to learn now. Go, Rust and Java to a reviewed design with the tool choice spiked.

Suggested implementation order, which is separate from design order: **Python, Go, Rust, Java, C/C++**. Go second is deliberate: it is the cheapest proof that the interface isn't just "TypeScript and Python".

## 7. Decision needed

**Q17:** Is this the set (Python, Go, Rust, C/C++, Java), or do you want to swap any?
