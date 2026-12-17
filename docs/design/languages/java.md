# Java backend design

Status: **research draft, not reviewed.**

Tags: **[run]** executed, §15 says how (A07, M1 and the like are cases there). **[doc Sn]** read in source Sn of §15. **[mem]** not checked. Untagged sentences are design proposals.

## Summary

- **Engine: our own helper on `jdk.compiler`** (javac's Tree and Trees API). In `java.base` (3,407 files) it gave a target to every name token except 4, leaving aside labels, contextual keywords and module names in directives. 13–18 s per snapshot [run].
- **Reading: tree-sitter over WASM, conditionally.** The official grammar silently drops declarations, rejects Java 25 syntax and accepts invalid code [run]. First spike: the maintained fork. Fallback: javac's parser. Every apply is validated with javac.
- **Level:** L2 at T0, where classpath and source roots are known complete and the code compiles. Otherwise L0: javac gives confident wrong bindings on incomplete input [run].
- **A useful T0 product is a package restructurer and renamer**, and a map. It can't split a `Utils` class: only 4.6% of the JDK's declarations are top-level types [run].
- **T2 (static members) is where Java gets the README's example.** It needs a container destination, creating a class, and new refusals. T3 needs a dispatch check and receiver rewriting: express it, don't build it.
- Hardest problems:
  1. **Meaning changes without text or bindings changing.** 29 executed T0 refactors compile, change observable behaviour and pass bindings, closure and conservation (simulated). Order rules would catch 3 of them.
  2. **Access.** 45–49% of `java.base` files can't change package alone without widening [run], and widening changes dispatch and overload choice [run].
  3. **Code with no token:** `super()`, default constructors, record accessors, `@A(1)`.
  4. **Completeness.** A missing generated class rebinds code with zero errors [run].
  5. **Trust. `javac -proc:none` executes a plugin found on the classpath** [run].
- Build files: no edits are needed at T0 inside a module. Reading Gradle always executes code [doc S17].
- Decisions needed from the owner:
  - **J1** A JDK for reading, if no bundled grammar proves correct? Recommend: as fallback only.
  - **J2** Ship the narrow T0 product? Recommend: yes, described as package restructuring, with T2 designed next.
  - **J3** May husk widen visibility? Recommend: derived, listed, accepted explicitly.
  - **J4** Lombok and annotation processors below `execute` trust? Recommend: refuse L1 and L2.
  - **J5** Delete a source file husk emptied, and rename a package in one edit? Recommend: both yes.

## 1. Scope

| | In | Out, and what happens |
|---|---|---|
| Versions | source levels 8–25, on the user's JDK (at least the project's level). JDK 25 accepts `--release` 8, 11, 17, 21, 25 and rejects 7 [run] | 26 and later, preview features: untested, read-only |
| Files | `*.java`, `package-info.java`, `module-info.java` | `.jsh`; generated roots are resolved against and never edited |
| Compact source files | L0, L1 | relocate: `java/compact-source` |
| Build | explicit configuration, Maven, Gradle | Bazel, Ant, sbt, Android: explicit configuration |
| Other JVM languages | none; §16 for Kotlin | coverage gap if present in an affected context |
| Encoding | the build's, else UTF-8 | never add a BOM: javac rejects it [run] |

## 2. Declarations

| Node | Binds | Moves from | Notes |
|---|---|---|---|
| top-level class, interface, enum, record, annotation type | type | T0 | a public one is named like its file [run M9] |
| auxiliary type in another type's file | type | T0 | other files don't find it through a source path [run M9] |
| member type | type | T1 | implicitly static in an interface, and always for enums and records [doc S1 §8.1.3, §9.5] |
| field; `int a, b` is one node | one value per declarator | T2 static, T3 instance | interface fields are implicitly static [run C03] |
| method; each overload is a node | name + erased parameters | T2 static, T3 instance | overloads need not be adjacent |
| constructor, compact constructor | none of its own | never | follows the type's rename. A default constructor has no text |
| enum constant | value | never | position is the ordinal |
| record component | **field, accessor and constructor parameter from one token** | never | order is the constructor's signature |
| annotation element | method | never | `value` is used without being written |
| initializer block | none | never | pinned |
| local or anonymous class, parameter, local, type parameter | own | T4 | local and anonymous binary names carry numbers [doc S1 §13.1] |
| module, package clause, import | module, package, wiring | never | `package-info` carries annotations and docs |

- **Duplicates are normal.** 33% of method and field names are unique within a JDK module, against 96% of top-level type names [run E2].
- **Recursion is needed at T0:** 9,131 of 24,211 JDK types are member types [run E2].
- No detached owners. No methods or fields at top level, outside compact files.

## 3. Names

A simple type name resolves through, highest first [doc S1 §6.4.1]: (1) enclosing scopes, inherited members and the file's own types; (2) single imports; (3) **the same package**; (4) on-demand imports and implicit `java.lang.*`; (5) `import module`, which never shadows.

| Change, from T0 | Silent effect |
|---|---|
| a type enters a package | captures names that came from `import x.*` in all of that package's files [run A07] |
| a type is renamed to a `java.lang` name | captures it in the whole package [run A06] |
| husk adds `import mine.*` | captures a name from `import module java.base` [run A08] |
| a qualified name is inserted | a variable `com` obscures package `com`: compile error [run M9; doc S1 §6.4.2] |
| the caller changes package, or a modifier changes | only accessible methods are candidates [doc S1 §15.12.2.1]: `of(int)` becomes `of(long)` [run A05] |
| a subclass changes package | `super()` picks another constructor, and **no token mentions it** [run A04, A33] |
| a class changes package | package-private methods are inherited only within a package [doc S1 §8.4.8]: **overrides appear and vanish** [run A01–A03] |

So: never synthesize an on-demand import, prefer single-type imports, qualify only on conflict and check what the qualifier binds to. In `java.base` 4,033 of 68,851 override relations have a package-private base [run E1].

| Name | API for | From |
|---|---|---|
| type, non-private member | other files, artifacts, binaries | T0 |
| binary name `p.A$B` | `Class.forName`, configuration, serialized data, services | T0 package, T1 nesting |
| method | overrides, JavaBeans, and hooks found by name (`main`, `readResolve`) [run A12, A30] | T0 |
| parameter | reflection with `-parameters`, which is off by default [run A29]; Spring constructor binding [doc S22]. Record constructors always carry names [run M9] | T0 |
| record component | accessor, `toString` [run A26], serializers | T0 |
| enum constant | `name()`, `valueOf`, stored data [run A16] | T0 |
| field of a serializable class | stream format [run A40] | T0 |
| annotation element | `name =` at each use, or nothing for `value` | T0 |
| class simple name | Spring's default bean name [doc S22] | T0 |
| local, label | nobody | T4 |

## 4. Coupling

- **The package couples files**: no imports between them, and shared package access [doc S1 §6.6.1]. An import only abbreviates.
- **File follows type.** Enforced for public types [run M9]; the specification lets hosts require it for any type used from other files [doc S1 §7.6].
- **Package follows directory by convention only.** A mismatch compiles from explicit files and fails by source-path lookup [run M9]. New files follow the directory; moves out of an existing mismatch are `java/package-dir-mismatch`.
- **Source root and source set.** The package is the path below a root. Each source set, profile and multi-release directory is a context; `test` sees `main`.
- **One name per runtime classpath.** A test type moved onto a name of `main` compiles and replaces main's class at test time [run M3].
- **Split packages** are legal on the classpath. Under JPMS an exported split is a compile error; otherwise **it compiles and the JVM fails at start** [run M5].
- **JPMS** directives name packages and types. A type moved out of an opened package compiles and breaks `setAccessible` [run M5].
- **Protected** is package access plus subclasses, which for instance members need a qualifier of their own type [doc S1 §6.6.2.1].
- **Sealed:** in the unnamed module all permitted subclasses share the package [run A28]; without `permits`, the file [doc S1 §8.1.6].
- **No re-exports.** A moved type leaves no forwarder: external users break. `requires transitive` only re-exports modules.
- **Constants couple binaries invisibly:** values are copied into callers [doc S1 §13.1], and an old caller runs after the field is gone [run M4]. Bytecode can't be the reference index.
- **Strings:** reflection, service files [doc S3], Spring imports files and scan roots [doc S22], `Main-Class`, package-relative resources [run M7], logging configuration.
- **Generated code** refers to source by name and is referred to by it.

## 5. Project artifacts

| Artifact | Read | Write | Executes code | When not editable |
|---|---|---|---|---|
| `.java` | yes | yes | no | |
| `pom.xml` and parents | modules, `<subprojects>` and `<sources>` of Maven 4 [doc S15], roots, release, encoding; the effective model needs parents, imports, profiles [doc S13] | no | reading no. `mvn` loads project and user extensions [doc S14] and plugins | print the stanza (`manual`) |
| Gradle scripts, settings, `buildSrc` | **only by executing** [doc S17] | never | yes | `manual` |
| Gradle wrapper | version | no | downloads Gradle [doc S19] | |
| lockfile, version catalog | coordinates, not a source set's classpath [doc S18] | no | no | |
| Declarative Gradle | no: experimental, no Java plugins published [doc S20] | no | | |
| dependency jars | yes | never | **unless isolated, yes** (below) | gap |
| generated sources | yes | never | producing them does | stale or missing: gap |
| service files, `AutoConfiguration.imports` | yes, one name per line | yes | no | residual |
| manifests, Spring XML, YAML, templates | as text | no | no | residual |

Source of roots and classpath, in order: (1) explicit configuration per source set; (2) static Maven, which gives roots but a classpath only with a resolver; (3) ask the build at `execute` trust (the Gradle Tooling API always starts a daemon [doc S16]) and cache outside the repository.

| Change | Build edit |
|---|---|
| inside one source root | none: both tools take directories [doc S12, S18] |
| configuration naming a moved type (`mainClass`, shading) | residual |
| across modules needing a new dependency, or a new root | `manual`: scope, version and cycles are decisions |

So this backend reads several build systems and, through T3, writes none.

**`resolve` is unsafe by default [run M1].** javac loads plugins from the processor path, **or from the classpath if none is set**, and starts those with `autoStart()` [doc S4, S5].

| Invocation | Project code runs |
|---|---|
| `-proc:none -cp dep.jar`, command line or API, even `parse()` only | **yes** |
| no `-cp`, working directory holds a plugin | **yes**, the classpath defaults to `.` [doc S6] |
| `-proc:none -processorpath <empty> -cp dep.jar` | no |

- Required: explicit `-classpath`, empty `-processorpath` and `-sourcepath`, `-proc:none`, `-implicit:none`, a neutral working directory.
- Also a file manager with an allowlist: a manifest `Class-Path` is followed outside the declared classpath, and without `-sourcepath` classpath directories are compiled from [run M1].

## 6. Order

- Irrelevant between top-level types and for bodies.
- **Forward references (T0):** by simple name a compile error; **qualified or through a call they compile and read the default value** [run A17, A18; doc S1 §8.3.3]. Static constant variables are initialized first [doc S1 §8.3.2].
- Effect domains:

| Domain | Sequence |
|---|---|
| class initialization | static initializers and blocks in text order; enum constants first |
| instance initialization | fields and blocks in text order after `super()`; Java 25 may have a constructor prologue before it |
| between classes | first active use [doc S1 §12.4.1]. Files and directories never matter |

- **Initialization triggers (T2):** construction, static call, non-constant static field access. Moving the member changes which initializer runs [run C02, C04].
- **Order that is data (T0):** enum constants, record components, array elements, repeated annotations.
- **Order that leaks (T0):** anonymous, local and lambda classes are numbered. **Swapping two methods makes old serialized bytes deserialize as the other class** [run M6]. Reflection showed declaration order [run A27].
- Cycles: allowed between types and packages; module and build cycles are errors; a class-initialization cycle is a risk.

## 7. Operations

Preconditions for all but doc edits: zero errors in every affected context (`java/unresolved-baseline`) and a complete classpath. **Verification is a full compile into a discarded sink:** `analyze()` is silent where `generate()` finds an access error [run A22].

### 7.1 Move a type to another package (T0)

- A file move for 99.3% of JDK files, which hold one type [run E2]. Changes the package clause and every nested binary name.
- Rewire: imports, static imports, qualified names, `module-info`, doc references, service files; new imports inside the file for its old package, and in old-package files that never had one.
- Access: compute what stops being accessible in both directions (in `java.base` a coupled file has a median of 6 such members, p90 34 [run E3]), propose widening, recheck the final state.
- Refuse: `java/override-changed`, `java/call-target-changed` (overload, implicit constructor), `java/access-required`, `java/name-captured`, `java/duplicate-type` (any shared runtime classpath), `java/sealed-boundary`, `java/split-package`, `java/unnamed-package`, `java/native-binding` (JNI names contain the class [mem]).
- Risks: `java/serialized-form`, lost package annotations [run A39], left an opened package, reflective access [run A32].
- Residuals: name strings, resources, scan roots, pointcuts, logging configuration.

### 7.2 Move a type between files (T0)

- An auxiliary type to its own file, or a package-private one into a host. A public one into a host: `java/public-type-file`.
- Into a host, if other files use it: risk, source-path lookup stops finding it.
- The preamble is copied. A file left with only a preamble is deleted (J5).

### 7.3 Rename a file, rename a package (T0)

- File name and public type name are one fact: either edit implies the other. Case-only changes: two steps (`java/case-only-path`).
- A package rename covers all roots, `package-info` and `module-info`; subpackages only on request. A whole package keeps access and dispatch. Merging into an existing package is 7.1 per type.

### 7.4 Rename (T0)

| Target | Implied | Refuse, risk |
|---|---|---|
| type | file, constructors, doc references | capture, case collision |
| method | the override family | `java/external-contract` (family reaches a library); **joining or leaving a family, also through a subclass that only inherits it** [run A09–A11, A35]; `java/special-name` (`main`, serialization hooks, `values`) [run A12, A30]; computed `serialVersionUID` changes [run A25] |
| field | | hiding; serialized form |
| record component | accessor, canonical parameter, `@param` | `java/accessor-collision`: **landing on an existing method makes it the accessor**, `1` becomes `101` [run A38] |
| annotation element | `name =` at uses. Renaming `value` **inserts** text | |
| enum constant | case labels | risk: `name()` |
| parameter | body, `@param` | risk with `-parameters` or binding annotations |
| member with generated or bean shadows | | `java/generated-members` |

### 7.5 Reorder (T0)

| What | Verdict |
|---|---|
| methods, constructors, types | allowed, unless anonymous, local or lambda numbering changes: `java/binary-name-changed` |
| fields, initializers | rules of §6 |
| record components | refused, also with equal types, where everything still binds [run A14]: `java/component-order` |
| enum constants | refused by default [run A15]: `java/enum-order` |

### 7.6 Visibility (T0)

- `public`, `protected`, none, `private`. None is the absence of a token. Interface members are implicitly public.
- Widening creates overrides [run A13] and changes overload choice [run A05], forces all overriders to widen, and changes computed UIDs [doc S2].

### 7.7 Doc edit (T0, L0)

- **A doc comment can contain code.** Escapes are translated before lexing [doc S1 §3.3]: `/** docs \u002a/ static {…}` ran its initializer, and `C:\users` in a comment doesn't compile [run M8].
- Refuse `*/` and eligible `\u` in new doc text (`java/doc-unsafe`), prefix every `///` line, re-parse and require the same code tokens.

Member moves before their tier: `java/member-move-unsupported`.

## 8. What can't be known statically

| What | What husk does | From |
|---|---|---|
| **missing class, no error:** an absent generated `app.StringBuilder` binds to `java.lang` [run M2] | completeness comes from the build or the user, never from "no errors" | T0 |
| **missing class, error elsewhere:** 7 of 368 files removed left 822 names unresolved and **17 bound to a different member** [run E4] | an error anywhere in an affected context blocks | T0 |
| processors, Lombok; generated members shadow inherited ones [run M2] | below `execute` a gap when detected. At `execute`, a separate process; regenerate to verify a rename | T0 |
| reflection, DI, templates | residual scan for simple, qualified, binary and path spellings | T0 |
| external users, library subclasses | risk for public changes in exported packages | T0 |
| caller sensitivity (`lookup()`, `StackWalker`) | risk on package moves; refuse at T2 [run C05] | T0, T2 |
| monitor of `static synchronized` | refuse [run C01] | T2 |
| dispatch targets | relations compared, libraries invisible | T0 rename, T3 |

## 9. Docs

- `/** */`, and `///` Markdown from Java 23 [doc S9]. Declarations only, not locals [doc S10].
- Attachment [run]: the nearest one before the first token. **After an annotation it is no doc**, and still travels. A plain comment in between doesn't detach. A blank line splits `///` groups. `int a, b` share one.
- References: `@link`, `@linkplain`, `@see`, `@throws`, `@param`, `@value`, Markdown `[text][ref]`. `DocTrees` gives element and span for both styles [run]; `getDocCommentKind` needs JDK 23 [run]; a name reachable only by static import stayed unresolved [run].
- An import used only by docs is used.

## 10. Formatting and tokens

- Significant: every token and comment, raw literal and text-block content, modifier and annotation order, trailing commas, stray semicolons. `>>` in generics is split per character. Only whitespace between tokens is formatting.
- **Escapes** are translated first, with an offset map: the language's first lexical step, about 20 lines, no parser. 225 of 15,235 JDK files escape an ASCII character. With non-ASCII escapes mapped to a neutral character, all 1,803 files containing `\u` parsed without error [run E2].
- **Markers:** `[was x]` was rejected after class, method, field, component and parameter names and inside expressions; raw `…` too [run]. Both can occur in strings and comments, so they are searched outside opaque spans of the translated text. `// @file` at column 0 inside a comment or text block makes that item read-only.
- **The bundled parser is too tolerant.** It accepted 8 of 12 invalid samples, among them a method pasted at top level, a second package clause, `public private` and a foreign constructor name [run]. The frontend needs a placement and modifier table, and javac before any write.

| Placeholder | Stand-in [run] | Fails |
|---|---|---|
| method, constructor, initializer, class body | space or `;` | |
| enum body, constant body | space | `0` |
| array initializer | space | `;` |
| field initializer, annotation default | `0` | space |
| annotation or constant argument | `0` | |

- Offsets: javac uses UTF-16 in the raw text (no mismatches in `java.base` [run]); native tree-sitter uses bytes.
- **Re-indent (T1) never inside text blocks:** a 4-space dedent changed the value in 3 of 6 cases; leaving the literal alone in none [run].

## 11. Beyond the top level

**A useful T0 product, concretely:**

- a map of types, members, nested types and docs (45.5% of source size in the Javadoc-heavy JDK [run E2]);
- move types and packages, with the access and dispatch fallout listed before writing;
- rename types, members, parameters and packages with family and capture checks; reorder members with init checks.

It is good for package-by-layer to package-by-feature and for naming. It does nothing for a grab-bag class. Call it "restructure packages".

**T2 needs:** destination containers, creating an empty class (D5), signature-qualified markers, token-aware indent, initialization triggers, and refusals for monitor and caller sensitivity. 14% of JDK methods are static and 502 classes are static-only with 5 or more methods [run E2]. First slice: static methods, not synchronized, native or caller-sensitive, into an existing class, with the old owner free of static initialization or the risk accepted.

**T3 needs:** all of T2, a dispatch comparison, and rewriting `this`, `super` and receivers, which is writing code.

| Tier | Meaning in Java | What breaks | Designed now |
|---|---|---|---|
| **T1** | member types between owners, to and from top level | **interface to class makes it inner**: captures the outer object, serialization fails [run B01]; `static` and `private` are illegal at top level; binary names [run B02]; nestmate access; the owner's scope | container destination, effective modifiers, non-visibility modifier edits, recursive outline |
| **T2** | static members between types | lock [run C01], init [run C02, C04], caller [run C05], **class to interface turns a field static** [run C03]; shadowing and overloads at the target | triggers, qualifier rewrites, creation, markers |
| **T3** | instance members | **silent override** [run D01]; receiver, private state, type parameters; serialized form | relations as a check |
| **T4** | locals and lambdas lifted | captures become parameters or state; later anonymous names renumber; local records are static, local classes aren't | body nodes, binary names as facts |
| **T5** | extract, inline, encapsulate | checked exceptions, inference, evaluation order | separate design |

- There is no top level for a method or field: `08`'s "static method to the top level" is always a move into some type.
- The picks don't foreclose T1–T3: javac gives members, relations and effective modifiers [run E1]. Locals parse inside placeholders [run].

## 12. What exists to build on

### Source

| | tree-sitter-java | tree-sitter-java-orchard | javac parser | JavaParser | java-parser (npm) |
|---|---|---|---|---|---|
| Release | 0.23.5, 2024-12; last commit 2025-09 [doc S23] | 0.5.25, 2026-11 [doc S24] | with the JDK | 3.29.0, 2026-12 [doc S26] | 3.0.1, 2025-07 [doc S25] |
| License | MIT | MIT | GPL-2.0 + Classpath exception [doc S8] | LGPL-3 or Apache-2.0 | Apache-2.0 |
| Runtime, size | WASM | WASM, 0.68 MB [doc S25] | JDK, or a 56 MB jlink image per platform, 33 MB packed [run] | JVM | Node |
| Java 25 | **no** module imports, flexible constructors, qualified record patterns [run] | all three in the grammar [doc S24] | yes | through 27 [doc S26] | not checked |
| JDK corpus | 15,232 of 15,235 error-free, same member skeleton as javac and round-trip [run E2] | not run | 0 errors, 9.8 s for 213 MB [run E2] | not run | not run |
| Silent wrong tree | **yes**: `/*` after an escape in a text block swallows the next method, no error node [run; doc S23 #239] | text blocks are one token [doc S24] | no | not checked | not checked |

- **Pick: orchard on web-tree-sitter** (0.27.3, MIT, 2026-12), behind escape translation and the strictness table; it fits a shared tree-sitter helper, and prettier-plugin-java 2.12.0 ships it as WASM [doc S25]. Conditions: skeleton-identical to javac on a corpus, error nodes mean read-only.
- **Runner-up: javac's parser.** Exact and strict; loses only on "reading needs no toolchain".
- Others: the official grammar is silently wrong; JavaParser needs a JVM and isn't javac; java-parser is stale and its project's plugin moved to tree-sitter.

### Semantics

Requirements: R1 every occurrence to an entity with span; R2 in-memory batch; R3 the language's exact rules; R4 relations and effective modifiers; R5 doc references; R6 contexts given explicitly, executing nothing. `?` is not checked.

| | Release, license | R1 | R2 | R3 | R4 | R5 | R6 | Distribution, stability | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| **`jdk.compiler`** | JDK 25; GPL-2.0 + CE [doc S8] | run | run | is the definition | run | run | run, with §5 | user's JDK and a small jar; exported API [doc S7] | **pick** |
| JDT Core [doc S27] | 3.48.0, 2026-12; EPL-2.0 | bindings | standalone takes paths; working copies need the Eclipse bundle | second compiler | bindings | ? | `setEnvironment` | jars | **runner-up** |
| JDT LS [doc S28] | 1.64.0; EPL-2.0 | no request | no, one refactoring per request | second compiler | no | ? | imports builds | OSGi app, needs Java 25 | no |
| OpenRewrite [doc S29] | 8.136.1, 2026-12; Apache-2.0 for core and Java | type attribution | ? | ? | ? | ? | ? | many jars, frequent releases | no |
| JavaParser + solver [doc S26] | 3.29.0; LGPL or Apache | own resolver | ? | third implementation | ? | ? | ? | jars | no |
| Spoon [doc S30] | 11.5.0, 2026-07; MIT or CeCILL-C | model | ? | ? | ? | ? | ? | jars | no |
| Error Prone, Refaster [doc S31] | 2.54.0, 2026-12; Apache-2.0 | inside javac | no | javac | ? | ? | needs a build | javac internals | no |

- **Pick `jdk.compiler`:** it defines "compiles", has no dependency and met all six in the spike. The move algorithm is ours. Access fixes come from `Trees.isAccessible`.
- JDT LS has rename and five move kinds, but **rename returns an edit for any condition below `FATAL`**, moves do too unless the client supports confirmation, and a resource move answers every query with yes [doc S28].
- OpenRewrite's `ChangeType` and `ChangePackage` check simple-name conflicts; a search of their source found no override or accessibility recheck [doc S29].
- JavaParser's lexical-preserving printer throws on some edits [doc S26]; Spoon regenerates text ("close to the original") [doc S30]; Refaster rewrites expressions.

| Engine spike [run E1] | Files | Name tokens with a target | Time | Peak RSS |
|---|---|---|---|---|
| java.net.http | 148 | 99.84% | 2.1–2.9 s | 312 MB |
| jdk.compiler | 368 | 99.88%, 0 real misses | 4.6–7.3 s | 549 MB |
| java.base | 3,407 | 99.755%, 4 real misses | 13–18 s | 926 MB (`-Xmx700m`) to 1.5 GB |

- The 4: **annotations on record components that propagate lose their element.** Map them by hand; any other unmapped name is an error.
- The public API suffices except for tokens (declaration name spans): those come from the frontend. In-memory files need `contains` and `isSameFile` overridden, or the file manager throws under modules [run].
- Parse and type errors didn't stop attribution of other code [run]. A warm JVM was up to 3.5 times faster [run].
- A full compile of `java.base` takes 14.7 s [run]. With one snapshot per phase, projects of that size need incremental analysis against baseline class files.

### Other artifacts

| Artifact | Pick | Runner-up, and why others lose |
|---|---|---|
| Maven roots | a position-preserving XML reader | `maven-model-builder` (Apache-2.0; Maven 3.10.3 current, 4.0.0-rc-7 preview [doc S11]). `mvn` executes extensions |
| Maven classpath | given, or from `execute` | an offline resolver over the local repository [mem]. POM parsing can't mediate versions |
| Gradle | Tooling API at `execute` (9.9.4 current [doc S21]) | given. Parsing scripts guesses |
| service and imports files | line edits | none needed |
| Lombok | the processor at `execute` (1.18.48, 2026-09 [doc S32]) | delombok. Modelling its rules is a second Lombok |

## 13. Test oracles

- Checker: full javac per context, output discarded.
- Frontend differential: skeleton and strictness against javac on `src.zip`, §10, and the grammar's open issues.
- Occurrences: each name token has a target or a syntactic category, and the target's name equals the token.
- Behaviour: run before and after. §15's cases are the first fixtures, each with its expected refusal.
- Diffs: relations, implicit calls, effective modifiers, binary names by span, UIDs through `ObjectStreamClass`.
- Corpus for the monkey: package-private hierarchies, sealed types, records, Lombok, JPMS, three source sets.

## 14. Mapping onto the contract

| Contract | Java |
|---|---|
| `allows` | move: top-level types at T0. Reorder: not components or constants. Rename: not constructors |
| binding spaces | `type`, `value`, `method`, `package`, `module` |
| `wiring` | package clause and imports; `@wiring package p` is shown |
| `derive` | file ↔ type, override family, constructors, component trio, widening |
| contexts | source set × release × profile |
| `needs`, `effects` | §6, domains `clinit:Class` and `init:Class`. `cycles`: allowed |
| trust | outline `parse`; apply `resolve` with a given classpath; Gradle and processors `execute` |
| `check` | `generate()` into a null sink |
| BuildSystem | `maven`, `gradle`, `explicit`; answers `unneeded` or `manual` |

### Changes demanded

1. **Relations and effective facts per snapshot, compared by a check** (B6, already at T0). A01–A03, A09–A11, A13, A14, A35, A38 pass all three checks. *Blocking.*
2. **Implicit occurrences**: zero-length, with owner and target, insertable by `replace`. A04 changes a constructor with no token; renaming `value` must turn `@T(1)` into `@T(name = 1)`. *Blocking.*
3. **Coupled phases, checked only at consistent states.** Between relocate and visibility A05 already binds `of(long)`; paths before rename leaves `class Old` in `New.java`; rename plus move makes a transient duplicate class [run M9]. *Blocking.*
4. **The backend sees every op and may refuse**: `Intent` has no reorder, and arrange is core-only, so A14, A15 and M6 can't be refused. *Blocking.*
5. **Delete of an emptied file.** "There is no delete", and moving a file's last type out leaves a preamble. *Blocking.*
6. **Package as an entity**: a `Target` and a rename intent. `package p` is declared in many files and roots, and qualified names point at it. *Blocking.*
7. **An anchor for absent modifiers, and modifier edits besides visibility**: a package move inserts `public` where `marks` is empty; T1 adds or drops `static`. *Blocking.*
8. **A refusable `placeDoc`, and lexing after backend translation.** M8 injects code through a doc edit and passes conservation and closure on a raw lexer. *Blocking, at L0.*
9. **A strict `parse`** with complete problems, as `00-shared-frontend.md` also asks: a method pasted at top level parses cleanly (§10). *Blocking, at L0.*
10. **Targets by span plus role, or by key:** default constructor, `values()`, a component's accessor and parameter, generated members share or lack a span. *Blocking.*
11. **B1, B4, B5 with signatures**: destination (B01, C01), text blocks (§10), 33% unique names. *Blocking from T1.*
12. **Creating an empty container** (D5): splitting a `Utils` needs somewhere to go. *Blocking from T2.*
13. Initialization triggers next to `effects` (C02, C04). *Nice to have; blocking at T2.*
14. Dependencies between contexts, so M3 becomes a core check. *Nice to have.*
15. `affected` covers negative dependencies: a new `q.List` affects files that don't mention it (A07). *Nice to have.*
16. Occurrences in artifacts, so service-file edits are checked. *Nice to have.*
17. State that `resolve` must defeat toolchain auto-loading (M1) and that `check` is the complete compiler (A22). *Nice to have.*

Corrections: `07` marks Java for build files to edit and not for several contexts; it is the opposite. Its "medium" difficulty holds for the engine, not for the semantics of a package move.

## 15. Evidence

Temurin 25.0.5.1+2 on Linux x86-64, tree-sitter 0.27.0 with tree-sitter-java 0.23.5, that JDK's `lib/src.zip`.

### Measurements

- **E1** `getSystemJavaCompiler().getTask(…)` over in-memory files with §5's options; `parse()`, `analyze()`, a `TreePathScanner` calling `Trees.getElement`, checked against all identifier tokens of javac's scanner. `java.base` with `--system none`. Overrides by `Elements.overrides` over each type's supertypes.
- **E2** javac `parse()` per file against tree-sitter, comparing member-level declaration lists. Outline: bodies to `{…}`, initializers over 60 bytes to `…`, stand-ins, parse again.
- **E3** from E1, per file: non-public targets in other files of the package, either direction (45% without `protected`, 49% with).
- **E4** remove every 50th file of `jdk.compiler`, compare targets by position, parameter types by simple name.
- **E5** 48 before/after pairs compiled and run, plus the checks: bindings as target multisets under the rename map, conservation as tokens outside wiring (qualifiers may be replaced), closure true by construction. A simulation, not husk.

E5: 46 changed output or stopped compiling. The other two: A31 (method reference through an inaccessible superclass, works) and A36 (a null edit, as control). 4 don't compile. 5 are flagged by bindings (A33 only through the synthetic constructor's key). **37 pass: 29 at T0, 2 at T1, 5 at T2, 1 at T3.** Some of the 29 are visible only through names, reflection or serialized data; A01–A04, A09–A11, A13, A14, A35 and A38 change plain program logic.

| Cases, minimal change, output before → after | Needed to catch |
|---|---|
| **A01** `Sub{void hook()}` leaves the package of `Base{void hook()}`: sub→base. **A02** the reverse with `public`: base→sub. **A03** middle of three leaves: leaf→base. **A13** widen `Base.hook`: base→sub | relations |
| **A09** rename `Sub.display` to base's `show`: base→sub. **A10** rename `Base.title` to `name`, subclass implements default `name`: default→base. **A11** rename to `toString`: leaks `hunter2`. **A35** rename `dispose` to `close`: close→dispose | relations |
| **A04** subclass leaves, `Base()` package-private, `Base(String...)` public: safe→default. **A33** same with `new Base(){}` | implicit calls |
| **A14** swap components of `Span(int from, int to)`: 2..9→9..2. **A15** swap enum constants: ordinal 0→1. **A38** rename component onto `shifted()`: 1→101 | facts |
| **A17** `twice = Main.base*2` above `base = value()`: 42→0. **A18** `a = init()` below `b = 7`: 0→7. **A37** swap effectful static fields: 12→21 | order |
| **A19** swap methods holding anonymous classes: `Main$1`→`Main$2`. **A34** the same, serializable | binary names |
| **A12** rename to `readResolve`: 5→0. **A30** rename `run(String[])` to `main` beside `main()`: main()→run. **A25** rename a method, no UID: UID changes. **A40** rename serializable field | name rules |
| **A16** rename enum constant. **A26** rename component: `toString`. **A20** package used as resource path. **A21** `Class.forName`: found→fallback. **A27** swap fields: reflection order | residual |
| **A29** rename parameter with `-parameters`. **A32** model leaves reflective mapper's package: n→IllegalAccessException. **A39** leave an annotated package: true→false | risk |
| **A05** caller leaves, `of(int)` package-private, `of(long)` public: int→long. **A06** rename to `Integer`. **A07** move `ArrayList` beside `import java.util.*`. **A08** add `import mine.*` beside a module import | bindings (caught) |
| **A22** caller of `List<Hidden> all()` with `var` leaves: error only in `generate()`. **A23, A24** lambda or method reference over an inaccessible parameter type. **A28** permitted subclass leaves | full compile (caught) |
| **B01** member class, interface to class: ok→NotSerializableException. **C03** instance field into interface: 0→1. **B02** member class to another owner: new binary name | facts |
| **C01** static synchronized method moves: lock lost. **C02** static method leaves a class with a static block. **C04** non-constant static field likewise: warm→cold. **C05** method using `lookup()`: A→B | triggers, refusals |
| **D01** method moves into a subclass: base→util | relations |

- **M1** a plugin with `autoStart() = true` and its service file on the classpath, §5's invocations; a source and a manifest `Class-Path` on it.
- **M2** same-package `StringBuilder` in a generated root, with and without; an accessor added to a subclass.
- **M3** `fixtures.Config` to `lib.Config` in test, run with `-cp test:main`: main→fixture.
- **M4** compile against `K.NAME = "one"`, replace `K` without it, run: one.
- **M5** `opens m.model`, class moved to `m.inner`; two modules with package `p`, with and without `exports`.
- **M6** write `first()` with old classes, read with swapped ones: `second`.
- **M7** `getResource("cfg.txt")` across a package change: found→missing.
- **M8** compile and run `/** docs \u002a/ static {…} /\u002a */`.
- **M9** small compiles: file name, directory, auxiliary type, obscuring, duplicate class, `javap -v` for parameter names.

### Sources (read 2026-12-17)

- S1 https://docs.oracle.com/javase/specs/jls/se25/html/index.html · S2 (§4.6) https://docs.oracle.com/en/java/javase/25/docs/specs/serialization/class.html
- S3 https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/ServiceLoader.html · S4 https://docs.oracle.com/en/java/javase/25/docs/api/jdk.compiler/com/sun/source/util/Plugin.html
- S5 `api/BasicJavacTask.java` (`initPlugins`), `processing/JavacProcessingEnvironment.java` (`initProcessorLoader`): https://github.com/openjdk/jdk25u/tree/master/src/jdk.compiler/share/classes/com/sun/tools/javac
- S6 https://docs.oracle.com/en/java/javase/25/docs/specs/man/javac.html · S7 https://docs.oracle.com/en/java/javase/25/docs/api/jdk.compiler/module-summary.html · S8 https://openjdk.org/legal/gplv2+ce.html
- S9 https://openjdk.org/jeps/467 · S10 https://docs.oracle.com/en/java/javase/25/docs/specs/javadoc/doc-comment-spec.html
- S11 https://maven.apache.org/download.cgi · S12 https://maven.apache.org/pom.html · S13 https://maven.apache.org/ref/current/maven-model-builder/ · S14 https://maven.apache.org/configure.html · S15 https://maven.apache.org/whatsnewinmaven4.html
- S16 https://docs.gradle.org/current/userguide/tooling_api.html · S17 https://docs.gradle.org/current/userguide/build_lifecycle.html · S18 https://docs.gradle.org/current/userguide/java_plugin.html and https://docs.gradle.org/current/userguide/dependency_locking.html
- S19 https://docs.gradle.org/current/userguide/gradle_wrapper.html · S20 https://declarative.gradle.org/ · S21 https://gradle.org/releases/
- S22 https://docs.spring.io/spring-framework/reference/core/beans/classpath-scanning.html, https://docs.spring.io/spring-framework/reference/core/beans/dependencies/factory-collaborators.html, https://docs.spring.io/spring-boot/reference/features/developing-auto-configuration.html
- S23 https://github.com/tree-sitter/tree-sitter-java and its issue https://github.com/tree-sitter/tree-sitter-java/issues/239 · S24 https://unpkg.com/tree-sitter-java-orchard/grammar.js, https://registry.npmjs.org/tree-sitter-java-orchard
- S25 https://unpkg.com/prettier-plugin-java@2.12.0/?meta, https://registry.npmjs.org/java-parser · S26 (readme, `ParserConfiguration`, `LexicalPreservingPrinter`) https://github.com/javaparser/javaparser
- S27 https://help.eclipse.org/latest/topic/org.eclipse.jdt.doc.isv/reference/api/org/eclipse/jdt/core/dom/ASTParser.html, https://repo.maven.apache.org/maven2/org/eclipse/jdt/org.eclipse.jdt.core/maven-metadata.xml
- S28 (readme, `handlers/MoveHandler.java`, `handlers/RenameHandler.java`) https://github.com/eclipse-jdtls/eclipse.jdt.ls · S29 (`ChangeType`, `ChangePackage`) https://github.com/openrewrite/rewrite, https://docs.openrewrite.org/licensing/openrewrite-licensing
- S30 (readme, `refactoring/Refactoring.java`) https://github.com/INRIA/spoon · S31 https://errorprone.info/docs/installation · S32 https://projectlombok.org/features/delombok, https://repo.maven.apache.org/maven2/org/projectlombok/lombok/maven-metadata.xml
- S33 https://kotlinlang.org/docs/java-to-kotlin-interop.html, https://kotlinlang.org/docs/java-interop.html, https://kotlinlang.org/docs/visibility-modifiers.html, https://kotlinlang.org/docs/coding-conventions.html, https://kotlinlang.org/docs/functions.html, https://kotlinlang.org/docs/mixing-java-kotlin-intellij.html
- S34 https://kotlin.github.io/analysis-api/topics/Standalone/ · S35 https://github.com/fwcd/tree-sitter-kotlin, https://github.com/tree-sitter-grammars/tree-sitter-kotlin

### NOT verified

Spikes to run first, in order:

1. Orchard's grammar in web-tree-sitter: never executed. E2, the failing samples, speed in Node.
2. A real Maven and a real Gradle project: neither tool was run, nor was "static model building executes nothing".
3. Several contexts per session: stable keys across tasks, incremental analysis.
4. An end-to-end move with computed imports and minimal widening, and false positives of the proposed checks on large refactors.
5. Lombok and real processors: only simulated, by adding the generated text.

Also not verified: anything run from JDT, JDT LS, OpenRewrite, JavaParser, Spoon, Error Prone or Kotlin; JDK 26 and later; running the helper on JDK 17 or 21; Windows, macOS, non-UTF-8 sources; Spring, JNI, AspectJ and Jackson behaviour; closure and conservation as real implementations; whether the JDK represents application code (more Javadoc, probably more package-private coupling).

### Re-checked in a second pass

| Claim | Result |
|---|---|
| The 48 behaviour cases | regenerated in a fresh directory: 46 changed, 2 same, as reported |
| 29 T0 cases pass the three simulated checks | confirmed. The raw tool output shows renamed and widened tokens as conservation differences, so those 13 cases were classified by hand under 06 §9.3 (respell, visibility marks) to arrive at the same number |
| `-proc:none` runs a plugin from the classpath | confirmed with an independently written plugin. An empty `-processorpath` stops it |
| javac resolves all but 4 name tokens of `java.base` | confirmed by re-running |
| 17 occurrences bind elsewhere on incomplete input | confirmed. In that experiment all 17 are in files that also have errors, so the zero-error precondition of §7 would have blocked them. The zero-error rebinding is M2, which was not re-run |
| The official grammar drops a method silently | confirmed |

## 16. What must be done now so Kotlin can join

Kotlin and Java reference each other in one build [doc S33], so it is one backend (Q10).

| Fact | Do now |
|---|---|
| two languages, one family | name the backend `jvm`, with a frontend per language behind one engine facade |
| javac can't read Kotlin source [mem] | the facade takes **several providers** of occurrences and relations. No javac type or key above the Java provider |
| shared identity | key entities by **source set, binary name, member, erased descriptor, role**, with spans kept apart |
| top-level functions become static members of `FileKt`; `@JvmName` renames and merges facades [doc S33] | no "one file, one type" and no "members only in types" in the family. File ↔ type is a Java rule |
| packages may differ from directories; mixed projects follow Java's layout [doc S33] | read the package from its clause, never from the path |
| `internal` is module-wide, public and mangled to Java [doc S33] | visibility is an open set; "module" comes from the project model |
| getters appear as properties; imports have aliases [doc S33] | respell per occurrence, never by equal text |
| named arguments work for Kotlin callees only [doc S33] | parameter-name API is per declaration |
| one declaration can be several JVM members | targets carry a role (change 10) |
| `.kt` present today | **a coverage gap that blocks** renames and moves of non-private Java symbols in that context |
| engine: the Analysis API's standalone core is stable, **its session setup experimental** [doc S34] | let the helper load a second provider lazily, isolated from project jars |
| frontend: two grammars, released 2024-08 and 2025-01 [doc S35] | nothing. Own evaluation later |
