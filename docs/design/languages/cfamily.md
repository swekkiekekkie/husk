# C/C++ backend design (`cfamily`)

Status: **research draft, not reviewed.**

Tags: **[run]** executed for this document (§15.1, E-numbers) · **[doc]** read in a primary source (§15.2, S-numbers) · **[mem]** from memory, unchecked. Untagged lines are design proposals.

## Summary

- **The three checks of 06 §9 don't make C++ safe.** Of 47 adversarial refactors that each compile, link and change what the program prints, **32 pass a prototype binding check and a Clang type check, with conservation holding by construction** (2 more are only flagged as risks). 31 of those 32 add no compiler warning. 29 are within today's scope (moves, reorders, file renames, renames) [run E1].
- **The cause:** in C++ the meaning of code is a function of its text *and* its translation unit: macros, pragmas, flags, language, which types are complete, which templates are visible, link order. None of that is a binding.
- **Frontend (L0):** tree-sitter C and C++ grammars as WASM, with body-hiding guards and a committed macro table. Unguarded, it hid **15% of the declarations** in system headers inside `{…}`, and round-tripping didn't notice. With both measures: 0.02% [run E3].
- **Engine (L1, L2):** our own helper on Clang LibTooling (C++, pinned LLVM), using include-cleaner as a library. clangd, libclang and clang-move each fail a hard requirement (§12.2).
- **Build systems:** read through compile commands plus one adapter per system. Write **CMake literal lists first**, then Bazel, then MSBuild; everything else is `manual`. Every build edit is verified by loading the graph again: a correct-looking CMake edit silently dropped a `-D` [run E7].
- **Feasible:** L0 now. L1 within analysed configurations. L2 only as a restricted, opt-in subset at T0. Design the contract through T1. T3 is not safe with the planned checks.
- **Hardest problems:** 1. context-dependent meaning, 2. configurations and unparsed regions, 3. entities that merge or split at link time (ODR, internal linkage), 4. build systems are programs, 5. a faithful outline without a preprocessor.
- **Decisions needed from the owner:**
  1. Accept that C/C++ L2 is a narrow subset that refuses often, shipped after L0 and L1?
  2. May husk ship a native helper of roughly 20-30 MB per platform (optional npm platform packages)? Without it there is no L1.
  3. May apply run the *installed compiler* without full `execute` consent? Most projects can't be analysed otherwise.
  4. Is a per-repository macro table acceptable as a condition for readable outlines?
  5. Which build systems count for the first release? Proposed: compile commands for L1, CMake for L2.
  6. Approve the contract changes in §14, above all an open list of checks and destination containers at T0.

## 1. Scope

| | In | Out |
|---|---|---|
| C | C89 to C17. C23 once the pinned Clang parses it (18 rejects `constexpr` in C [run E2]) | K&R definitions are read-only |
| C++ | C++11 to C++20 | C++23/26 only as far as the pinned Clang goes. Modules are L0 only (§4.4) |
| Files | `.c` is C. `.cc .cpp .cxx .hh .hpp .hxx .ipp .tcc` are C++. `.h` is parsed as C++ unless configured | `.inc`/`.def` fragments, generated and vendored files are read-only |
| Dialects | GNU and Clang extensions; MSVC as far as Clang's MSVC mode goes [mem] | Objective-C, CUDA, OpenCL, HLSL, C++/CLI |

- One backend for both (Q10 holds): they share headers, and C linkage gives a C function and its `extern "C"` declaration the same identity, `c:@F@f` [run E2].
- **They are not interchangeable.** The same bytes moved from `.c` to `.cpp` change value: `sizeof('a')` is 4, then 1 [run E1-11]. Linkage differs too: `const int k` is external in C and internal in C++ [run E9]. C-to-C++ moves are refused although they are inside one family.
- Compiler: analysis is Clang's. On a GCC project `#ifdef __clang__` gives the analyser a different program from the one built (Clang sees `1`, the binary prints `2`) [run E10], and GCC-only flags are errors [run E2]. The project's compiler is the oracle (§13), and a conditional on compiler identity is a gap (§8).

## 2. Declarations

| Construct | Node | Binds (space) | Can move | From |
|---|---|---|---|---|
| function declaration | one per redeclaration | name (ordinary); parameters per redeclaration | restricted, §7.4 | T0 |
| function definition | one, body elided | same entity as its declarations | restricted, §7.3 | T0 |
| out-of-line member | top-level node with `owner` | member of its class | like a definition | T0 |
| class, struct, union | container, members shown | tag; in C++ also ordinary | with its whole body | T0; members T2-T3 |
| forward declaration | node of its own | same tag | no | T0 |
| enum | container | tag; unscoped enumerators also bind in the enclosing scope | whole; enumerators never reorder | T0 |
| typedef, alias | node | ordinary | yes | T0 |
| `typedef struct S {} S, *P;`, `int a, b;` | one node, several bindings | tag and ordinary | as one | T0 |
| variable | node | ordinary | constant-initialised only | T0 |
| namespace | transparent container, may reopen | namespace | contents move, the block doesn't | **T0** |
| `extern "C" {}` | transparent container | none | contents only to the same linkage | T0 |
| `#if` group | transparent container, one child list per branch | none | no edit crosses its edge | T0 |
| `#pragma` with lasting effect, `#undef`, push/pop | barrier | none | nothing reorders across it | T0 |
| template, specialisation, deduction guide, concept | node | template; specialisations bind no new name | primary only, with all specialisations visible | T0 |
| using-declaration, using-directive, static_assert, top-level macro call | statement | alias or none | no | T0 |
| `#define` | node, replacement list shown | macro (file order, not scope) | no | T0 |
| friend declaration | child | may bind in the enclosing namespace | no | T2 |

- **"Top level" in C++ means namespace scope.** Nearly everything is inside a namespace, so showing and addressing containers is needed at T0 (08 B1, B3), not T1.
- **One logical declaration is N nodes in N files.** The outline shows each where it is written and never merges them:
  - header: `int parse(const char* s);` plus its doc; source: `int parse(const char* s) {…}`;
  - merging needs resolution (typedef'd parameters, lookup of `A::f`, macros), which the frontend doesn't have, and would make an outline depend on other files;
  - the engine links them. Renaming any one renames all (shown as derived); two different new names for one entity are an error;
  - moving one does **not** move the others. The plan lists the companions. "Header follows source" as an implied intent (06 §8.1) is wrong as a default: the two moves have different safety rules.
- Measured on 19 source files of well-known projects: 44% of 2,373 function definitions are written with a qualified name, detached from their owner, and 16% share their display name with another definition in the same file [run E4]. Name-based matching is weak here already at T0.
- Declarations made by macros exist only after expansion: in OpenSSL headers 728 of 733 function definitions have no literal name in the source [run E3]. They are not nodes. An invocation is an opaque statement.

## 3. Names

| Rule | Evidence | Consequence | From |
|---|---|---|---|
| Tags, ordinary names, members, labels and macros are separate spaces; C has no scope for nested tags | [run E9] | spaces per binding; macro names ignore all scopes | T0 |
| Unqualified lookup sees only what is declared before the point of use | [run E1-16] | reorder is semantic | T0 |
| Overload choice includes conversions and implicit operators | [run E1-30, 42] | occurrences without a token | T0 |
| ADL adds the namespaces of argument types | [doc S1 basic.lookup.argdep] | moving into a namespace changes calls that don't mention it [run E1-31] | T1 |
| Two-phase lookup: dependent names resolve per instantiation | [doc S1 temp.dep.candidate] | a template definition has only candidate sets [run E2]; reordering flips the result [run E1-15, 37] | T0 |
| A specialisation must be declared before any use that would instantiate it, in every TU | IFNDR [doc S1 temp.expl.spec] | silent when not [run E1-14, 18] | T0 |
| Differing meanings at two points of instantiation | IFNDR [doc S1 temp.point] | silent | T0 |
| Using-directives are transitive and act from their position | [doc S1 namespace.udir] | capture at the destination [run E1-29] | T0 |
| Default arguments accumulate per declaration and scope | [doc S1 dcl.fct.default] | same function, other value: `1` to `2` [run E1-46] | T0 |
| Parameter names are per redeclaration and not API | their ids differ between declaration and definition [run E2] | linked by position | T0 |
| Completeness changes meaning without changing a name | [run E1-01, 02, 17] | a fact to compare, not a binding | T0 |

**Identity has three layers, and the contract has one.**

1. **Entity:** Clang's USR.
2. **Selected declaration:** which specialisation, pattern or redeclaration was used. An explicit specialisation and an implicit instantiation have the **same USR**, `c:@S@Tr>#I@F@v#S` [run E1-14]. Comparing by USR alone missed cases 14, 41 and 46. Comparing by span alone falsely fails a harmless move onto an equivalent redeclaration (control K9) [run E1].
3. **Linker entity:** internal-linkage names are one entity *per TU*. A `static` in a header has one USR (`c:virt.h@s`) in every includer [run E2], and is N objects.

- USRs of locals and parameters contain byte offsets and change when text moves [run E2]. Never persist them.

## 4. Coupling

### 4.1 Translation units and headers

- A TU is a source file after preprocessing under one command. `#include` pastes text [doc S1 lex.phases, cpp.include]. The unit of meaning is (configuration, TU), and the unit of editing is the file.
- **A header has no meaning of its own.** The same `conv(x)` in one header bound to `conv(int)` from one includer and `z::conv(long)` from another, and didn't parse standalone [run E10]. One occurrence legitimately has different targets per context.
- Compile databases have no header entries (0 of 13) [run E6]. clangd borrows the command of the file with the most similar name, "a filename-based heuristic" that "occasionally goes wrong" [doc S3]. husk analyses every including TU instead. Transitive includes are the norm. Moving a type out of a header breaks every file that got it indirectly. Rewiring adds a direct include to each file that uses it, found through the includer graph.
- Includes are **not inert wiring**:
  - order matters: sorting two includes changed `4` to `64` [run E10];
  - removing an "unused" one deleted a registration, `2` to `1` [run E1-43];
  - adding one can import overloads, macros, pragmas and completeness.
  - So husk only adds includes, after the last one in the main block, and checks. It never sorts or removes (T0).
- Guards: a new header gets the project's style with a unique macro. A reused guard silently hid an overload, `2` to `1` [run E1-36]. A file rename leaves the guard alone unless it follows a verified path convention; `#pragma once` needs nothing.
- `__has_include` makes the *absence* of a file meaningful: renaming an unrelated file to `local.h` flipped a branch with all checks green [run E1-26].

### 4.2 Linkage, visibility and the ODR

| Where it is written | Linkage [doc S1 basic.link] | Moved to another .c/.cpp | Moved to a header |
|---|---|---|---|
| plain function or variable | external | fine | multiple definition at link [run E9] |
| `inline`, templates, class types | external, one definition per TU allowed | users may lose it (template: undefined reference [run E9]) | normal |
| `static`, unnamed namespace, C++ namespace-scope `const` | internal | only together with all users | **silently one copy per TU**: `1` to `0` [run E1-05, 06] |
| module purview | module | attachment and mangled name change | same |

- **ODR violations are silent.** Renaming `scale_a` to `scale`, where an unrelated TU has an inline `scale`, printed `2 2` for `2 10`; with classes `4 64` became `4 9` [run E1-07, 08]. All checks pass, because per TU every name still binds to its own declaration. `-flto -Wodr` reports the class case and not the function case. At `-O2` both print the old output by luck [run E1]. The standard requires no diagnostic [doc S1 basic.def.odr].
- A visibility "marker" is several things: header or not, `static`, unnamed namespace, export attributes and pragmas, export maps. §7.7.

### 4.3 ABI

- Field order is layout (12 against 8 bytes) [run E9], aggregate order and construction order [run E1-22, 24]. Enumerator order is the values [run E1-23]. Virtual declaration order is the vtable [mem].
- Namespace, inline namespace, parameter types and language linkage make the symbol name [run E9]. Renames and T1 moves of external names break prebuilt consumers, whom husk can't see: `cfamily/abi-change` is a risk for anything in a public header.

### 4.4 C++20 modules

- Declarations in a purview are attached to the module [doc S1 module.unit] and get other linkage names (`_ZN2NSW1M3fooEv`); declared in a module and defined outside doesn't link [doc S4]. GCC 11 doesn't mangle attachment into exported names, so the failure depends on the toolchain [run E9].
- tree-sitter-cpp fails on `export module m;` [run E3b], libclang on `import m;` without built interfaces [run E2]. First release: module units are outlined with a problem line, every op touching one is `cfamily/modules-unsupported`.

## 5. Project artifacts

### 5.1 Matrix

| System | Read without executing | Full read, and what it executes | Compile commands | Write | Not editable | Confidence |
|---|---|---|---|---|---|---|
| **compile_commands.json** | all of it. Data, but attacker-controlled (§5.4) | none | itself [doc S5] | never, it is generated | L1 only | high [run] |
| **CMake** | an existing File API reply, if not stale | **configure**: ran a command and wrote into the source tree [run E6] | `CMAKE_EXPORT_COMPILE_COMMANDS`; Make and Ninja generators only, poor with unity builds [doc S6] | **yes, literals**, verified (§5.3) | `manual` | high [run] |
| **Make** | nothing reliable | `make -n` and `-pq` **both execute**: `$(shell)`, remaking included makefiles; `-n` also `+` recipes [run E8] [doc S7] | Bear (GPL-3.0) intercepts a build or parses `make -n` [doc S8] | no | `manual`; `unneeded` only for a proven wildcard | high [run] |
| **Ninja** | `-t compdb`, `-t commands`, `-t query`, `-t graph`: none ran a stale regeneration rule [run E8] | none for those | `ninja -t compdb` [run E8] | no: usually generated | edit the generator | high [run] |
| **Meson** | `meson introspect --targets meson.build`, documented as possibly incomplete or wrong [doc S9] | `meson setup` | written by setup [mem] | later, own literal edit. **Not the rewriter**: it drops comments, re-indents and sorts every list [doc S9] | `manual` | medium [doc] |
| **Bazel** | `buildozer print` on literal attributes [doc S10] | `query` loads packages, `aquery` analyses; loading may fetch, which runs repository rules [doc S10] | extractor over `aquery` [doc S10] | **yes**: `buildozer replace/add/remove` on literal `srcs`, `hdrs`; `glob()` is usually `unneeded` | macros, `select` outside literals: `manual` | medium [doc] |
| **MSBuild vcxproj** | XML of explicit items | evaluation runs property functions, such as `File::ReadAllText` [doc S11]; `-getItem` prints items | none native; extractor or Clang tooling [mem] | **yes**: `Include=` plus `.filters`. The IDE requires one explicit item per file, no wildcards or lists [doc S11] | props imports, macros: `manual` | medium [doc] |
| **Autotools** | literal `_SOURCES` in Makefile.am | autoreconf, configure, make | Bear | literal `_SOURCES` only, later. No wildcards by design; per-target flags [doc S12] | `manual` | low [doc] |
| **Xcode** | pbxproj, and an experimental JSON project format since Xcode 27.2 [doc S13] | xcodebuild [mem] | from a build log [mem] | no in v1. npm `xcode` 4.0.0 parses and rewrites the whole file [doc S13] | `manual` | low [doc] |
| **vcpkg** | `vcpkg.json` [doc S14] | the toolchain file runs `vcpkg install` during configure [doc S14] | through CMake | never | a move that needs a new dependency is refused | medium [doc] |
| **Conan** | `conanfile.txt` [doc S14] | `conanfile.py` is Python; install runs recipes | through the generated toolchain | never | same | medium [doc] |
| **Others**: `.clangd`, export maps, Doxyfile, pkg-config | text | | | never | residual for old names and paths | medium |

### 5.2 CMake, measured

Fixture: 13 sources listed in different ways, two presets, CMake 3.22 [run E6].

| Listed as | Backtrace points at a line with the literal | Edit |
|---|---|---|
| literal in `add_library`, header included | yes | edit |
| literal inside `if()` | yes, but **exists in only one preset** | edit only if every configured preset was loaded |
| literal argument of a wrapper function | yes, at the **parent frame** | edit |
| same literal in two targets | yes, two lines, different flags | edit both |
| `set()` variable, `list(APPEND)`, included .cmake | no: points at `add_library` | `manual` (editing the `set()` works [run E7], but finding it safely needs data flow) |
| `file(GLOB)` | no | `unneeded` plus "reconfigure": a new file was **not built**, exit 0 [run E7] |
| `GLOB CONFIGURE_DEPENDS` | no | `unneeded` (picked up [run E7]); not reliable on all generators [doc S6] |
| generator expression | no | `manual` |
| built in `foreach` | no | `manual` |

- `set_source_files_properties(src/prop.cpp … FAST)` is keyed by path and is in no backtrace. Editing the source list alone configured, built and printed `2` for `1`. **Comparing the reloaded graph caught it**: `['FAST']` became `[]` [run E7].
- `--trace-format=json-v1` gives unexpanded arguments and lines, without columns [run E6]: an explainer, not an editor.
- Presets are contexts. `CMakeUserPresets.json` is per developer [doc S6] and must never influence a committed outline.
- Unity builds: compile commands name only the generated `unity_0_cxx.cxx`, and two `static k()` valid in separate TUs collide in one [run E7]. Unity is a context of its own. husk analyses both.

### 5.3 Editing rule, all systems

1. Load the graph for every configured context.
2. Find the literal from provenance. Exactly one per use, else `cfamily/build-manual`.
3. Find every other mention of the path in build artifacts: properties, install lists, PCH, export lists. One that isn't understood is `manual`.
4. Replace exactly that token. No pretty-printer.
5. Load again on a materialised copy of the result. The graph must equal the old one under the path mapping: targets, languages, defines, flags, order. A difference is a refusal.

- Adding a link dependency is always `manual`. A new file copies its membership from a named target and compile group, not from "a neighbour": a neighbour may be in two targets or have per-file flags.

### 5.4 Trust

- A compile database can name any binary as compiler, pass plugin flags, and read any path: `-include <absolute path>` outside the project was read [run E5].
- libclang 18 didn't load a harmless test plugin through four flag spellings [run E5]. clangd clears plugins explicitly [doc S2]. Our helper must do the same, and confine file reads.
- System include paths of GCC-like compilers come from running them. clangd does that only for allow-listed drivers, "as we're executing otherwise unknown binaries" [doc S3].
- Proposed: never execute `argv[0]` from a repository file. Query only compilers found outside the root and approved by the user (§14 C12).

## 6. Order

- **`needs`:** everything names only what was declared earlier, bodies included [spike S5 §4] [run E1-16]. Member bodies see their whole class [mem]. Templates add instantiation-time needs.
- Order without a name: pragma regions [run E1-04, 35], completeness [run E1-17], candidates of dependent calls [run E1-15], `__LINE__` and `__COUNTER__` [run E1-20, 21], and comments ending in a backslash, which swallow the next line [run E1-45].
- **Effects:**

| Domain | Order | Evidence |
|---|---|---|
| non-template variables in one TU | declaration order | [doc S1 basic.start.dynamic] |
| inline variables | partial | same |
| template static members | unordered | same |
| across TUs | unspecified, in practice link order: renaming `a.cpp` to `z.cpp` printed `B A` for `A B` | [run E1-25] |
| members of a class | declaration order | [doc S1 class.base.init] |
| initialiser moved to another TU | `2` to `0` | [run E1-09] |
| static library | an object nobody needs isn't linked, so moving a *function out* deleted another symbol's effect: `1` to `0` | [run E1-10] |

- **Cycles:** include cycles are a `risk`, not "allowed" as in 06 §9.4: with guards they turn into a missing or incomplete declaration, which §3 shows can be silent.

## 7. Operations

Common preconditions for every op:

| Code | Refuses when |
|---|---|
| `cfamily/no-context` | a file that could reference the subject has no compile command |
| `cfamily/unparsed-context` | a TU involved has a Clang error before the change (recovery drops bindings) |
| `cfamily/opaque-occurrence` | the old name is in an inactive region, macro body, paste or assembler string that can't be resolved |
| `cfamily/outside-root` | an affected declaration is in a dependency or a generated file |
| `cfamily/frontend-mismatch` | Clang's extent of the node differs from the frontend's |
| `cfamily/modules-unsupported` | a module unit is involved |

### 7.1 Rename (L1, T0)

- All redeclarations, the definition, constructors and destructor, overriders and overridden methods (derived), every reference in every TU and context, forward and friend declarations, using-declarations, `@ref` and `\fn` in docs.
- A macro body can be respelled only if **all** its expansions in all contexts resolve to the subject. One body can mean two entities [run E2].
- Refusals: `cfamily/odr-collision` (new name equals an external entity anywhere in the link universe, not just a visible one), `cfamily/rename-unsupported` (namespace, macro, operator, literal operator in v1), `cfamily/dependent-reference` (candidate set holds the subject and others), `cfamily/abstract-use` (`x.old` on a dependent `x`).
- Risks: ABI, concepts and SFINAE probing for a member by name. Residuals: strings, `dlsym`, export maps, assembler, serialised type names.
- Why inactive code is an error: renaming `f(int)` with only the default configuration loaded left `f(1)` in an `#ifdef`, which then silently called `f(long)` [run E1-34]. With that configuration loaded the binding check fails, as intended [run E1-3B].

### 7.2 Rename parameter (L1, T0)

- Linked by position across redeclarations. One that used another name keeps it unless edited. `@param` follows per doc. Capture of a member is caught by bindings. No reordering (Q12 stands).

### 7.3 Move a definition between sources (L2, T0)

All must hold, otherwise the code in brackets:

1. external linkage, or all users move with it [`cfamily/internal-linkage`];
2. same language, and the same compile group in every context: target, flags, defines [`cfamily/context-change`] (E1-11, 12, 13);
3. the same macros for every conditional and expansion inside it, *undefined* included [`cfamily/macro-context`] (E1-03, 28, 39, 40);
4. the same pragma, linkage and visibility regions [`cfamily/region-change`] (E1-04, 27, 35);
5. every type it uses is complete at the destination iff it was [`cfamily/completeness-change`] (E1-01, 02);
6. the same candidates, specialisations, conversions and default arguments for every expression and instantiation [`cfamily/lookup-change`] (E1-14, 15, 18, 46);
7. no location or counter builtins [`cfamily/location-sensitive`, risk] (E1-19, 21);
8. the source object still gets linked if it has effects [`cfamily/link-retention`] (E1-10);
9. no dynamic initialiser [`cfamily/init-order`] (E1-09).

- Rewiring: add includes at the destination, recreate the namespace blocks, change nothing in declarations or at call sites.
- husk adds no `inline`, removes no `static`, writes no forward declaration. Where one is needed the move is refused with that advice.

### 7.4 Move a declaration or header definition (L2, T0)

- Types, aliases, templates, inline functions and constants, header to header.
- Every user gets the new include. Option `keepInclude`: the old header includes the new one, for public headers (as clang-move's `old_depend_on_new` does [doc S15]).
- A template moves with its specialisations and deduction guides or is `cfamily/split-template`.
- Between source and header: only what is valid unchanged (types, `inline`, templates). Otherwise `cfamily/needs-linkage-edit`.
- Conditions 3-6 of §7.3 apply in **every includer** of both headers, so cost is the includer set.

### 7.5 Rename or move a file (L2, T0)

- Update the includes that resolve to it in each context, and build artifacts by §5.3. A pair `x.h` + `x.cpp` is suggested, never derived.
- `cfamily/include-shadow`: the new path would capture another include or a `__has_include` (E1-26). `cfamily/link-order`: a globbed or reordered list changes initialisation order (E1-25).
- Residuals: `__FILE__`, guards, Doxygen `\file`, scripts.

### 7.6 Reorder (L2, T0)

- Never: fields, enumerators, virtual functions, variables with dynamic initialisation [`cfamily/order-is-abi`]. **husk allows member reorder for TypeScript today; here it changes values** (E1-22, 23, 24).
- Never across a barrier of §2 [`cfamily/region-change`].
- Otherwise conditions 3 and 5-7 of §7.3 apply, so reorder needs the engine, although the core does the text.

### 7.7 Visibility

- Not supported [`cfamily/visibility-unsupported`]: `static`, unnamed namespaces, export attributes and header placement each change linkage or ABI, and several need new text.

### 7.8 Docs (L0)

- Comment text only, per redeclaration. A line may not end in a backslash or contain `*/` [`cfamily/doc-unsafe`].

## 8. What can't be known statically

| Unknown | What husk does | From |
|---|---|---|
| configurations not loaded | search inactive regions for affected names; an error unless another loaded context covers the region | T0 |
| conditional whose branch holds only literals | nothing to bind; compared as a macro fact | T0 |
| other compilers' `#ifdef` branches | gap | T0 |
| templates never instantiated | candidate sets; a move or rename touching a candidate is an error | T0 |
| templates instantiated downstream | public header: risk | T0 |
| pasted names, X-macros | `opaque-occurrence` | T0 |
| `dlsym`, strings, assembler, linker scripts | residual scan | T0 |
| generated sources and headers not yet built | gap, remedy "build once" | T0 |
| the link universe (which objects, what order) | from the build adapter; without one, assume one universe and refuse collisions | T0 |
| dispatch through a base in another library | relations, risk | T3 |
| ABI consumers | risk | T0 |

A textual gap rule alone blocks every common name (`size`, `init`). Coverage therefore has to be asked per batch, with spans (§14 C4).

## 9. Docs

- Forms: `/** */`, `/*! */`, `///`, `//!`, and trailing `///<`, `//!<` after members and parameters. `\fn` attaches from anywhere [doc S16].
- A doc belongs to a redeclaration; two may both have one. It may sit above `template<…>`. A licence or file comment is never attached.
- Attachment is the frontend's. Clang's differs: it didn't attach a trailing `///<` to a function, or a doc separated from its declaration by `#ifdef` [run E10].
- References: `@param` / `\param` by position, `@ref`, `\ref`, `\fn` as symbols. Backticked prose is residual.

## 10. Formatting and tokens

- Significant: every preprocessing token, every comment, **newlines that end a directive**, backslash-newlines, spaces inside `#include <…>` and stringized arguments, the space that tells `#define F (x)` from `#define F(x)`. `>>` is one token until the parser says otherwise.
- Not significant: other whitespace. No trailing comma is dropped, because the preprocessor counts arguments.
- Stand-in per context: `;` in a function body, between shown parts of a body (T4) and in a class body; `0` in an initializer [run E3b], and also for enumerator values and default arguments (untested). Macro replacement lists are never elided.
- Collisions: `[was f]` as a macro argument is valid C++ [run E9]. Such an item is read-only (06 §4 covers it). `…` in code was rejected by GCC [run E9].
- `opaqueSpans` **can't be tree-sitter on raw outline text**: it lost 833 of 11,784 string and comment tokens, 815 in one file, against 9 on clean source. Blanking every marker-shaped span and `…` *before* parsing brought it back to 9 [run E4]. (The shared-frontend note's 44 of 44 was too small a sample to show this.) The 9 need a real lexer (Clang's raw lexer) or read-only items.
- Names split by a line splice parse as errors [run E3b] and are read-only.
- Offsets: Clang and tree-sitter count bytes [run E2]; convert in the backend. Indentation is never significant, but raw strings and spliced lines forbid re-indentation (08 B4).

## 11. Beyond the top level

| Tier | In C++ | What breaks | Must be designed now |
|---|---|---|---|
| **T1** namespaces, nested types | changes qualified name, ADL, mangling, specialisation scope, all forward declarations | ADL change passed all checks [run E1-31] | destinations are containers; creating a namespace block is allowed; qualified `owner` respelling |
| **T2** static members | owner qualifier on out-of-line definitions, access, member lookup, templates on the class | SFINAE on `X::size` flipped (binding check caught it in this case) [run E1-32] | two-node members; qualification rewrites inside occurrence extents; access facts |
| **T3** instance members | receiver, layout, vtable, special-member generation, `const` and ref qualifiers | silent override: `1` to `2`, all checks green [run E1-33] | relations (08 B6); layout and special-member facts |
| **T4** locals | storage duration, captures, destructor timing, lambdas have distinct types | lifting `int n` made it persistent: `1` to `2`, all checks green [run E1-44] | partly shown bodies parse [run E3b]; nothing else |
| **T5** extract, inline | argument evaluation, temporaries' lifetime, ADL, copy elision, macros | everything | separate design |

- The recommended stack forecloses none of T1-T3: LibTooling has scopes, overriders, access and layout. The **frontend limits T1-T2**: a container opened by an unknown macro (`BEGIN_NS`) is invisible [run E3b], so it can't be a destination without a macro-table entry.

## 12. What exists to build on

### 12.1 Source, parse-only

| Candidate | Declarations found (747 headers, 48,850 literal declarations) | Hidden inside `{…}` | Distribution | Verdict |
|---|---|---|---|---|
| tree-sitter c 0.24.2 / cpp 0.23.4, plain | 81.6% | **7,267** in 152 files | WASM 0.6 + 3.4 MB + 0.2 MB runtime [doc S17], MIT | not usable plain |
| + guard: hide a body only under an error-free function declarator | 95.0% | 12 | | |
| + macro table (~40 patterns) | **98.9%** | 12 | | **pick** |
| Clang single-file parse without includes | 42.8% (libstdc++ 2.8%, OpenSSL 0.3%) | not measured | 24 MB | loses badly: an unknown macro derails a real parser |
| clang-pseudo | | | removed after LLVM 19 [doc S2] | dead |
| Clang with compile commands | reference | | needs toolchain and configuration | violates Q13 |

All rows [run E3].

- Only 36.6% of headers (52% with the table) and 2 of 19 real source files parse without an error node [run E3, E4]. "Refuse files with parse errors" would refuse C++, so the rule proposed in `languages/00-shared-frontend.md` (a tree from error recovery is never a success) can't hold here, and no strict validator exists without a preprocessor. Proposed instead: **differential strictness**. An edited section may add no error node compared with its pristine rendering, and an item overlapping an error is read-only (untested).
- Two of the 19 files degrade completely: `fmt/format.h` (99% inside one error, no functions found), zlib `inflate.c` (67%). Elsewhere outlines of .c/.cpp are 14-69% of the source [run E4].
- `class API Widget { … };` parses **without any error** as a function named `Widget` with a body [run E3b], hence the guard. Round-trip was stable for 99.9% of files while 15% of declarations were hidden, so closure can't detect misparses [run E3].
- 20.9 MB took 2.2 s of parser time [run E3]. Risk: the C++ grammar's last release is v0.23.4 of 2024-11-11, though the repository is active [doc S17]. There is no parse-only runner-up.

### 12.2 Semantics

Requirements: A every occurrence to entity and selected declaration · B macro bodies, spelling location · C all contexts of a header · D overlay with create and delete · E facts of §7.3 · F batch, no limits · G distribution.

| Candidate | A | B | C | D | E | F | G | Verdict |
|---|---|---|---|---|---|---|---|---|
| **Clang LibTooling** (index + AST visitor + PP callbacks), 23.1.8 | yes, own code | yes, `getSpellingLoc` | yes, per TU | yes, custom VFS | yes | yes | build per platform; API unstable between releases | **pick** [doc S2], unspiked |
| libclang ≥19 (C API) | partial: misses explicit instantiations, attribute arguments, `#undef`, dependent members [run E2] | fixed in 19; 18 returns the expansion [run E2, doc S2] | yes | create yes, **delete no** [run E2] | no: no candidate lookup, pragma or macro-absence facts | yes | 64 MB, 24 MB gzipped [run E11]; stable ABI | **runner-up**, L1 only |
| clangd 23.1 | index only, no dump of all occurrences | **skips them silently** when renaming [doc S2] | no: "our current model keeps only one version of a header file" [doc S2] | open buffers only, stale index otherwise [doc S2] | no | one rename per request; 50-file and 1,000-reference defaults [doc S2] | 17-28 MB per platform [doc S18] | no |
| clang-move | | excluded (`notInMacro`) [doc S15] | one old pair only | no | none | named declarations, one file pair; regenerates guards and namespaces, cleans up around edits [doc S15] | build it | no; read it for lessons |
| clang-rename | | | | | | | **removed after LLVM 19** [doc S2] | dead |
| clang-refactor | | | | | | `local-rename`, WIP extract: "no indexer support" [doc S2] | | no |
| scip-clang 0.4.3 (beta) | index | macro references | per TU | no | no | about 2 MB temp per TU | Apache-2.0 | no: batch indexer over files on disk [doc S19] |
| tree-sitter | no resolution | | | | | | | L0 only |

- clangd rename also rejects namespaces, operators and macros, has no conflict check for functions, and drops references it doesn't consider "spelled" [doc S2]. With LibTooling, the candidates, facts and merging of contexts are ours to write in C++: the bulk of the backend.
- Cost per TU: C 5 ms, common STL 370 ms, heavy STL 934 ms; preamble reparse 35-145 ms; peak 292 MB [run E11]. A widely included header in a 2,000-TU project is on the order of minutes on 8 cores, and needs two passes (before, after).

### 12.3 Includes

- **Pick: include-cleaner** (`walkUsed`: reference to providing headers, main file only) [doc S20], to choose what to add, with Clang's `HeaderIncludes` to find the position, without its sorting.
- Not include-what-you-use 0.27: self-described alpha, tied to one Clang release, weakest on templates and macros [doc S20]. Never use either to *remove* (§4.1).

### 12.4 Build artifacts

- **Compile commands:** Clang's own loader [doc S5].
- **CMake:** File API codemodel v2 to read (BSD-3, CMake 4.5.1) [run E6] [doc S6]; token replacement at a backtrace, verified by reload, to write [run E7]. Runner-up for reading: trace JSON. Parsers lose because reading the language is evaluating it; gersemi (MPL-2.0) is a formatter, cmakelang (GPL-3.0) was last released in 2020 [doc S18].
- **Bazel:** buildozer (Apache-2.0; npm 8.2.1, 45 MB unpacked) [doc S10].
- **Meson:** introspection (Apache-2.0, 1.12.1) [doc S9], never its rewriter.
- **MSBuild:** token edit of the XML, `-getItem` to read [doc S11]. DOM writers reformat [mem].
- **Xcode:** none in v1. npm `xcode` (Apache-2.0) rewrites the whole file.

### 12.5 Shipping to an npm user

- **Frontend:** WASM in the main package, pinned, same output everywhere: about 4.3 MB [doc S17].
- **Engine:** `optionalDependencies`, one package per os/cpu, loaded on first apply, LLVM linked statically with its builtin headers: roughly 20-30 MB compressed by analogy with clangd and libclang [doc S18] [run E11]; not built. One package and one command (A1) holds; building five or six platforms in CI is new work. **The user supplies** system headers and the build tool. **Licence:** Apache-2.0 with LLVM exception, fine next to MIT with notices [doc S2]. The npm packages named `clangd` (0.0.0) and `libclang` (0.0.11, 2013) are unusable [doc S17].

## 13. Test oracles

| Oracle | Catches | Limit |
|---|---|---|
| project's compiler, per context, warnings as diff | type errors, some warnings | 0 of 47 as errors, 1 of 47 as a new warning (01) [run E1] |
| **linked-program comparison at `-O0`**: code per symbol, symbols, strings, init list, exports | **46 of 47**; missed pure link-order (25) | case 12 keeps its `-O2`. 8 of 9 correct controls equal; rename needs a symbol map; 7 of 9 at `-O2` because of inlining [run E1c]. Needs `execute` |
| `-flto -Wodr` | some ODR types | missed the inline function [run E1] |
| O4: tests before and after, sanitizers | behaviour | needs running |
| frontend against Clang on a corpus | misparses that round-trip hides | test time only |

- The linked comparison is the strongest oracle found and should back the refactor monkey and an optional `--verify=build`.
- Monkey corpus: zlib, curl (C), fmt, LevelDB, GoogleTest, CMake. It must generate: duplicate inline names, statics in headers, pragma regions, per-file flags.
- E1's table becomes the conformance fixture: each case is refused or flagged, the 9 controls pass.

## 14. Mapping onto the contract

- **Backend:** one, languages `c` and `cpp`, `//` line comment. **Frontend options:** macro table and language of `.h`, both in `fingerprint`.
- **Contexts:** (preset or configuration, target, TU). **`derive`:** redeclarations, overriders, constructors; never companion moves or file pairs.
- **Order:** `needs` from Clang, effects per §6, `cycles: "risk"`. **`check`:** Clang diagnostics; the real compiler at `execute`.
- **Levels:** L0 T0; L1 for bindings in analysed contexts; L2 the T0 subset of §7.3-7.6; visibility unsupported. `owner` (`A::f`) is display-only until resolved.

Changes this language demands:

| # | Change | Forcing case | |
|---|---|---|---|
| **C1** | Checks and facts are an open list: `facts(files)` returns (span, key, value) that the core compares across the mapping. Minimum keys: language and flags, macro state including undefined, pragma and linkage regions, completeness, candidate sets, instantiation choices, and file lookups including failed ones (`__has_include`). A8's "three checks, whatever the language" is false here. | E1-01, 02, 04, 11-13, 15, 17, 18, 26 | **blocking** |
| **C2** | `Target` is {entity, selected declaration, linkage identity per TU}. New core check: which occurrences share an entity is unchanged. | E1-05..08 pass today and fail with this, with none of the 9 controls failing (prototyped); E1-14, 46 against control K9 | **blocking** |
| **C3** | A context is (configuration, TU), known only after `open`. Targets may differ between contexts; each is compared with itself. Keys need the spelling span plus the expansion chain. | one header, two meanings (E10); macro body with two targets (E2) | **blocking** |
| **C4** | `coverage(batch)` with span-level gaps and the names they could hold, in place of file-level `coverage()`. | every header has `#ifdef`; E1-34 | **blocking** |
| **C5** | Reorder reaches the engine: a `reorder` intent in `derive`, before arrange. Today `Intent` has none and the engine can't refuse. | E1-15, 17, 22-24 | **blocking** |
| **C6** | Transparent containers and barriers in the syntax tree; arrange permutes only between barriers. | E1-04, 27, 35 | **blocking** |
| **C7** | Destinations are containers **at T0**, and a relocation may create namespace blocks. This is an exception to D5, checked by conservation and closure. | moving `app::f` into a new file | **blocking** |
| **C8** | The engine confirms node extents before any transfer; frontend problems and read-only state are per item, and "strict" means no new errors against the pristine rendering. | E3: wrong extents that round-trip; 2 of 19 real files parse cleanly | **blocking** |
| **C9** | Effects need a partial order and two domains (TU, link), plus "is this object linked". `sequence: null` hides all three. | E1-09, 10, 25 | **blocking** |
| **C10** | Build verification: the core materialises a snapshot for adapters, which load and compare; `BuildChange` is a batch and names a target, not `like`. | E7 lost define; duplicate target membership | **blocking** for L2 |
| **C11** | Wiring is not inert: a backend can declare wiring add-only and position-sensitive; the core never sorts it. | E1-43, include sort (E10) | **blocking** |
| **C12** | A trust level between resolve and execute: run approved installed toolchain, never project code. | system include paths of GCC | blocking for apply by default |
| **C13** | `opaqueSpans` may pre-blank candidates; the pre-pass contract says so. | E4: 833 lost tokens | nice to have |
| **C14** | Parameters are linked across nodes by `derive`; docs stay per node. | declaration and definition names differ | nice to have |
| **C15** | `supports` per op **and node kind and tier** (08 B7). | functions movable, fields not reorderable | nice to have |
| **C16** | 06 §9.4's C++ column: cycles `risk`, not allowed. 06 §8.1's example "header follows source" removed. | §2, §6 | nice to have |

## 15. Evidence

### 15.1 Experiments

Environment: GCC 11.4, CMake 3.22.1, GNU Make 4.3, Ninja 1.10.1, libclang 18.1.1 with GCC's builtin headers, tree-sitter 0.27.0, Linux x86-64.

**E1** · Method: apply each change by position-tracked cut and paste, so conservation holds by construction. Build with `g++ -std=c++20 -Wall -Wextra` (C: `gcc -std=c17`) and run both. Compute bindings with libclang in every TU and compare after mapping, by USR and by declaration span. "Entities" is the check proposed in C2. Closure wasn't run; the desired outline is the op itself.

Passed bindings, clang, conservation (32):

| # | Change | Output |
|---|---|---|
| 01 | `delete p` to a file where `T` is only forward-declared (warns) | `dtor` → none |
| 02 | `(B*)d` to where `D : A, B` is incomplete | 2 → 1 |
| 04 | struct out of `#pragma pack(1)` | 5 → 8 |
| 05, 06 | `static` / unnamed-namespace variable into a header, one user to another TU (entities: caught) | 1 → 0 |
| 07, 08 | rename onto an inline function / class of another TU (entities: caught) | 2 10 → 2 2; 4 64 → 4 9 |
| 09 | `int twice = base*2;` to a TU linked earlier | 2 → 0 |
| 10 | `helper()` out of the archive member that holds a registrar | 1 → 0 |
| 11 | `sizeof('a')` from .c to .cpp | 4 → 1 |
| 12, 13 | to a file built with `-ffast-math` (`x!=x`) / `-funsigned-char` (`(char)-1<0`) | 1 → 0 |
| 15, 37 | overload / using-directive moved above a template with a dependent call | 1 → 2 |
| 17 | struct definition above a completeness trait's use | 0 → 1 |
| 18 | `get<int>()` using `Tr<T>::v` to where `Tr<int>`'s specialisation is absent | 1 → 0 |
| 19, 20, 21 | `__FILE__` moved; `__LINE__`, `__COUNTER__` reordered | changed |
| 22, 23, 24 | reorder fields (aggregate), enumerators, fields with effectful initialisers | changed |
| 25 | rename `a.cpp` to `z.cpp` under a sorted link list | A B → B A |
| 26 | rename a header to the name a `__has_include` probes | default → custom |
| 27, 35 | out of `extern "C"` / visibility(hidden) region, probed with `dlsym` | changed |
| 31, 33, 44 | T1 into namespace (ADL); T3 method into derived class; T4 local lifted | changed |
| 34 | rename with the `#ifdef ALT` configuration not loaded | 2 → 1 |
| 38 | overload to a header included after the template | 2 → 1 |
| 43 | remove an include that only registers | 2 → 1 |

- Failed the binding check (13): 03 `#ifdef` macro lost · 14 specialisation (span only) · 16 overload reorder · 28 `NDEBUG` · 29 using-directive · 32 T2 · 3B case 34 with ALT loaded · 36 guard · 39 `-D` · 41 C prototype (span only) · 42 `abs` overload · 45 backslash comment · 46 default argument (span only).
- Risk only (2): 30 implicit `operator+` · 40 macro becomes defined.
- Controls K1-K9 (move, class to new header, rename, reorder, static with user, header rename, template, type, other redeclaration): all pass by USR, none changes entities; K9 fails by span.
- **E1c**: for each pair, compare `objdump -d` per symbol without addresses, `nm -S`, `.rodata` strings, `.init_array` targets, dynamic exports.

| E | Experiment | Result |
|---|---|---|
| E2 | 47 one-construct files through libclang: is each occurrence a cursor with a referent; USRs; unsaved files | §12.2; byte offsets; overlay creates, can't delete |
| E3 | tree-sitter and Clang (`SingleFileParse`, no includes) over 1,663 headers in `/usr/include` (glibc, Linux, OpenSSL, CPython, libxml2, X11, libstdc++, ICU, OpenCV, TBB, Node/V8); reference: clang with include paths, error-free files only, names with a literal token in the source. Macro table: export, calling-convention, attribute and namespace macros of those libraries, blanked to spaces | §12.1 |
| E3b | 25 minimal inputs through tree-sitter-cpp | export-macro class misparses silently; modules, K&R, splices, `^^` fail; stand-ins parse |
| E4 | 19 current files: zlib, curl, redis, Linux, git, LevelDB, GoogleTest, fmt, LLVM (2), CMake, Godot, Bitcoin, Qt (2), Catch2, protobuf, spdlog, TensorFlow | §2, §10, §12.1 |
| E5 | library whose constructor writes a file, as `-fplugin`, `-Xclang -load`, `-fpass-plugin`, `-mllvm -load` to libclang; `-include` outside the tree | not loaded; include read |
| E6, E7 | fixture of §5.2, `cmake --preset`, File API query; then edit each kind, reconfigure, build, run, compare graphs; unity build | §5.2 |
| E8 | Makefile with `$(shell touch)`, `+touch`, included remake; build.ninja with stale generator rule | §5.1 |
| E9 | `nm`, sizes and link errors for linkage, namespaces, modules, C against C++; markers as macro arguments | §1, §4, §10 |
| E10 | one header in two includers; include sorting; `__clang__`; comment attachment | §1, §4.1, §9 |
| E11 | parse and reparse timing, 3 include sets, median of 5; library size | §12.2 |

### 15.2 Sources (read 2026-12-17)

- **S1** C++ working draft, `https://eel.is/c++draft/<section>` for each section named.
- **S2** LLVM 23.1.8 source, under https://github.com/llvm/llvm-project/blob/llvmorg-23.1.8/ : `clang-tools-extra/clangd/{refactor/Rename.cpp, refactor/Rename.h, index/SymbolCollector.cpp, index/Background.cpp, Compiler.cpp, tool/ClangdMain.cpp}`, `clang/tools/CMakeLists.txt`, `clang-tools-extra/CMakeLists.txt`, `clang/tools/libclang/CXSourceLocation.cpp` (also at 18.1.8, 19.1.7), `clang/lib/Tooling/Refactoring/RefactoringActions.cpp`, `LICENSE.TXT`.
- **S3** https://clangd.llvm.org/design/compile-commands, https://clangd.llvm.org/design/indexing
- **S4** https://github.com/llvm/llvm-project/blob/llvmorg-23.1.8/clang/docs/StandardCPlusPlusModules.md
- **S5** https://clang.llvm.org/docs/JSONCompilationDatabase.html
- **S6** https://cmake.org/cmake/help/latest/manual/cmake-file-api.7.html, /variable/CMAKE_EXPORT_COMPILE_COMMANDS.html, /command/file.html, /manual/cmake-presets.7.html, /command/set_source_files_properties.html
- **S7** https://www.gnu.org/software/make/manual/html_node/Instead-of-Execution.html · **S8** https://github.com/rizsotto/Bear, https://ninja-build.org/manual.html
- **S9** https://mesonbuild.com/IDE-integration.html, https://mesonbuild.com/Rewriter.html, `mesonbuild/rewriter.py` at 1.12.1
- **S10** https://bazel.build/query/language, /query/aquery, /extending/repo, https://github.com/bazelbuild/buildtools/blob/main/buildozer/README.md, https://github.com/hedronvision/bazel-compile-commands-extractor
- **S11** https://learn.microsoft.com/en-us/cpp/build/reference/vcxproj-files-and-wildcards, https://learn.microsoft.com/en-us/visualstudio/msbuild/property-functions, …/msbuild-command-line-reference
- **S12** https://github.com/autotools-mirror/automake/blob/master/doc/automake.texi (gnu.org timed out) · **S13** https://github.com/tuist/XcodeProj, https://github.com/apache/cordova-node-xcode
- **S14** https://learn.microsoft.com/en-us/vcpkg/users/buildsystems/cmake-integration, https://docs.conan.io/2/reference/conanfile_txt.html
- **S15** https://github.com/llvm/llvm-project/blob/llvmorg-23.1.8/clang-tools-extra/clang-move/Move.cpp and `Move.h` · **S16** https://www.doxygen.nl/manual/docblocks.html
- **S17** https://github.com/tree-sitter/tree-sitter-cpp, https://registry.npmjs.org/, https://unpkg.com/tree-sitter-cpp@0.23.4/?meta · **S18** https://pypi.org/pypi/clangd/json, same endpoint for gersemi and cmakelang
- **S19** https://github.com/sourcegraph/scip-clang · **S20** `include-cleaner/…/Analysis.h` and `Tooling/Inclusions/HeaderIncludes.h` at 23.1.8; https://github.com/include-what-you-use/include-what-you-use

### 15.3 Not verified

1. **First spike: the LibTooling helper.** Nothing was built against LLVM (needs its development libraries). Prove: full occurrences with spelling and expansion, the facts of §7.3 over E1 (all 47 refused or flagged, 9 controls pass), a VFS with deletion, size per platform.
2. clangd, clang-move and include-cleaner were judged from source, never run. libclang ≥19 was only read; E2 measured 18.
3. Bazel, Meson, MSBuild, Autotools, Xcode, vcpkg, Conan: documents and source only. Autotools and Xcode are the thinnest.
4. CMake newer than 3.22 (file sets, modules), the share of real projects whose lists are editable, MSVC, clang-cl, macOS, cross toolchains.
5. Scale: no project of more than a few TUs was analysed. The "minutes" in §12.2 is extrapolated.
6. The binding prototype approximates P1 with a cursor walk. It may over- and under-report against a real engine. Closure was not run.
7. The linked-program oracle ran only on E1's small programs.
8. tree-sitter ran through Python bindings, not as WASM in Node. The macro table was written with the failures in view, so 98.9% is optimistic for an unseen project. The reference covers only headers Clang parsed cleanly (764 of 1,663).
9. C23, C++23, C++26, module builds, PCH, Objective-C: not designed.

### 15.4 Re-checked in a second pass

All in a fresh copy of the experiments.

| Claim | Result |
|---|---|
| 32 of 47 changes pass the binding and type checks | confirmed by re-running |
| Comparing linked programs flags 46 of 47, with 8 of 9 controls equal | confirmed by re-running |
| Unguarded tree-sitter hides 15% of header declarations, 0.02% with guard and table | confirmed: 7,267 and 12 of 48,850 |
| A correct-looking CMake edit drops a per-file define | confirmed: output 1 becomes 2, `['FAST']` becomes `[]` |
| clangd keeps one version of a header and special-cases macro bodies in rename | confirmed in the source at 23.1.8 |
