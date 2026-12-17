# Rust backend design

Status: **research draft, not reviewed.**

Tags: **[run]** executed with rustc and cargo 1.87.0. E-numbers are the experiments in §15.2. **[doc]** read on 2026-12-17, with short names resolved in §15.4. **[mem]** not checked. Untagged text is design or inference.

## Summary
**Recommended stack**
| Part | Pick | Runner-up |
|---|---|---|
| Frontend | `ra_ap_syntax`, compiled to wasm, pinned | tree-sitter-rust. It loses tokens and rejects stable syntax (§12.1). |
| Engine | own Rust helper on pinned `ra_ap_*` crates, as a binary per platform | a `rustc_private` driver |
| Cargo | `cargo metadata` under a hardened invocation, `toml_edit` for writes | own manifest reading |
| Verify | `cargo check` on a materialized copy | none |

None of the stack was built or run here. The first spike is in §15.5.

**Feasible:** L0 without consent. L1 and L2 at T0 and T1, with consent to execute in most real workspaces. T2 and T3 stay possible only with the contract changes in §14.

**Hardest problems**
1. **Where code sits is an input to resolution.** A private member that becomes invisible is silently replaced by a trait method or a `Deref` field, also in files nobody edited (E01–E05).
2. **Impls have effects without names.** Moving `impl Drop` under a `cfg` removes the destructor. No occurrence changes (E08).
3. **Macro bodies resolve per expansion.** Two moves can swap what they call while every source span keeps the same target set (E07).
4. **Order and environment are semantics:** field and variant order, textual macros, link sections, edition, features, profile (E11–E21, E26–E28).
5. **Analysis executes code,** including plain `cargo metadata` (§5.2).

25 executed refactors compile, change behaviour and would pass all three checks of 06 §9, judged from the checks' definitions (§15.2).

**Owner decisions:** consent for L1 and L2 (RQ1), which cfg contexts (RQ2), widened visibility (RQ3), lost public paths (RQ4), toolchain window (RQ5). See §14.4.

## 1. Scope
| In | Out, with what happens |
|---|---|
| editions 2015, 2018, 2021, 2024 [doc: preludes] | nightly-only syntax: best effort, else the file is read-only |
| `.rs` files of Cargo workspace members, all target kinds | files written by build scripts, dependencies, vendored code: read-only |
| stable toolchains inside the window of RQ5 | Bazel, Buck, `rust-project.json`: L0 only |
| | cargo scripts, doctests and code in Markdown: never edited, residual |
| | FFI partners in other languages: residual (Q16) |

- **The edition is per crate and changes lexing.** `m!(z"hey")` is two tokens in 2018 and an error in 2021 [run M1]. A frontend needs the edition per file.
- **Files are UTF-8.** rustc strips a BOM and turns CRLF into LF. `include_str!` does neither [doc: input] [run E46].

## 2. Declarations
### 2.1 Nodes
| Native | Binds, by namespace | Children | Notes | From |
|---|---|---|---|---|
| `fn` | value | params, local items | parameter names aren't API for callers | T0 |
| `struct S {..}`, `union` | type | fields | field order is semantic (§6) | T0 |
| `struct S;`, `struct S(..);` | **type and value, one token** | fields | | T0 |
| `enum` | type | variants, each binding type and value | variants take the enum's visibility | T0 |
| `trait` | type | methods, consts, types | no visibility on members | T0 |
| `impl` | **nothing** | methods, consts, types | global effect, may live in any module (E44) | T0 |
| `const`, `static`, `type` | value, value, type | | `const _` binds nothing | T0 |
| `mod m;` | type | the file's items | declares a file. Order can matter (E21) | T0 |
| `mod m {..}` | type | items | same module as a file would be (E55) | T0 shown, T1 moved |
| `macro_rules!` | macro | | scope is textual (§3.4) | T0 |
| `extern` block | nothing | fns and statics, binding value | their names are link names | T0 |
| `use`, `pub use`, `extern crate` | any | | wiring | T0 |
| item macro call | **unknown** | unknown | can define items and impls | T0 |
| `global_asm!`, inner attributes, `//!` | nothing | | pinned | T0 |
| items inside bodies | their own | | impls there still apply globally (E36) | T0 hidden, T4 moved |

Namespaces are type, value, macro, lifetime and label [doc: namespaces].

### 2.2 Duplicates and identity
- One name in one namespace is an error per module, except `cfg` alternatives and `macro_rules` redefinitions [doc: modules, macros].
- **4.7% of the standard library's files** repeat a top-level name in one namespace [run C1].
- **Member names are 13% unique per crate there,** against 81% at the top level [run C1]. An impl member is identified by impl header plus name, for example `<S as From<A>>::from`.
- **Impl blocks have no name.** Several `impl S {}` are legal, and `[was]` has no identifier to attach to.
- Macro and derive output creates declarations with no node and possibly no source span.

### 2.3 What travels with a node
- Outer attributes, outer docs and attached comments. For `mod m;` also the file and its children's directory.
- **Not** inner attributes or `//!`: they describe the container and must stay first.
- **Not** its impls. They are separate nodes, and whether they follow is the user's edit.

## 3. Names
### 3.1 Lookup
| Rule | Consequence for husk | From | Evidence |
|---|---|---|---|
| items and named imports shadow globs | moving an item in silently captures names | T0 | E23 [doc: use] |
| two globs may conflict until the name is used | an error appears at a distant use | T0 | [doc: resolution] |
| preludes are the last resort | an item named `drop` captures every `drop(x)` | T0 | E24 [doc: preludes] |
| paths are relative to the module, and scopes aren't inherited | every relative path in moved code is suspect, and a move into a child needs imports | T0 | [doc: paths] |
| an unresolved pattern name is a binding | moving a `match` away from `MAX` compiles and matches everything | T0 | E22 |
| `println!("{MAX}")` is a reference | an occurrence inside a string token. It can't hold a path, so it needs a `use` | T0 | E49 |
| raw identifiers | a rename to a keyword needs `r#`, and `stringify!` shows it | T0 | E51 |
| `Self` is the enclosing impl or trait | its meaning changes with the container | T2 | E39 |
| locals and labels are hygienic in macros, items aren't | see §3.4 | T0 | [doc: macros] |

### 3.2 Method and member resolution
A call walks candidate receivers (repeated deref, unsizing, each also as `&` and `&mut`). At each step it tries visible inherent methods, then traits **in scope**. The first match wins [doc: method]. So it depends on three things a move changes:

| Input | Forcing cases | From |
|---|---|---|
| visibility of inherent members and fields | move the `impl`, caller untouched: `inherent` becomes `trait` (E01), or the reverse (E30, E42). Move the caller: a trait const replaces the private one (E03), and a deref target's field replaces the private field, with no warning (E02) | T0 |
| traits in scope | move a trait in (E04) or the caller elsewhere (E05): an earlier autoref step wins. Lift a local fn away from a local `use` (E37) | T0, T4 |
| the set of impls | move an impl under `cfg`: inference picks `u8` over `i32` (E10), autoref specialization picks the general impl (E41) | T0 |

References without a name at the use: operators, `?`, `.await`, `for`, indexing, deref coercions, `Drop`, auto traits, `.into()` through blanket impls.

### 3.3 Which names are API
All from T0:
- **Towards other crates:** reachable `pub` paths, trait member names (every impl, also downstream), cargo target and feature names.
- **Towards all users of a type:** field names in literals and patterns. `S { id }` is two references (E50).
- **Towards text:** field, variant and type names through `Debug`, serde and `stringify!` (E15). Module paths through log targets, test ids, snapshot names (E16, E52).
- **Towards the linker:** `no_mangle`, `export_name` and extern declarations share one namespace per program (E33).
- **Parameter names are not API for callers.** Attribute macros [run P2] and `stringify!` (E53) read them.

### 3.4 Macros
- **`macro_rules!` has textual scope:** after the definition, into later child modules and their files. Redefinition shadows. `#[macro_use]` on a `mod` extends it. Path scope exists through `#[macro_export]` (at the crate root) or a `use` [doc: macros].
- So reordering items changes which macro is used (E20), and reordering two lines in the parent changes another file (E21).
- **Hygiene is mixed:** locals and labels resolve at the definition, everything else at the invocation. `$crate` is the defining crate and grants no visibility [doc: macros].
- **One span in a macro body has one target per expansion.** In E07 rustc reports the same span, `main.rs:1:28`, bound to `a::helper` and to `b::helper`, before and after. Only the syntax context tells them apart [run O1].
- `$crate::inner::foo` is a path to rewrite on a move, in a body that may never be expanded in this workspace.
- **Derives, attribute and function-like proc macros are programs.** They see tokens, including docs and spacing, can emit any name, and can read files [doc: proc]. Their state follows expansion order [run P1].
- Derive helper attributes used before their derive are deprecated [doc: proc].

## 4. Coupling
### 4.1 Crates, targets, modules
- **A crate is one root file plus what `mod` reaches.** A file doesn't know its name or module. An `.rs` file that nothing mounts is not compiled, and a test moved there disappears without a diagnostic (E29) [doc: crates].
- A package has up to one lib and any number of bins, examples, tests, benches and a build script. Each is a crate, discovered by path unless `auto* = false` [doc: targets]. Creating `src/bin/helpers.rs` created a binary. `tests/common/mod.rs` is not a target [run K4].
- **lib and bin are different crates.** A file mounted in both, or twice in one, is several modules: two types, two statics (E32).
- `mod` trees may be cyclic in their `use`s. Crate dependencies may not [mem].

### 4.2 Files
- `mod m;` loads `m.rs` or `m/mod.rs`, and both is an error. Children of `a.rs` live in `a/` [doc: modules] [run M4].
- `#[path]` outside an inline module is relative to the file's directory, so `a.rs` ↔ `a/mod.rs` retargets it [run M5]. Inside one it adds the inline names, and for non-mod-rs files the stem. A file loaded by `#[path]` finds children next to itself [doc: modules] [run M4].
- `include!`, `include_str!` and `include_bytes!` are relative to the file (E25). Their path can be computed with `concat!` and `env!` [mem].
- `file!`, `line!`, `module_path!` and `type_name` expose the location (E16, E17).

### 4.3 Imports and re-exports
- `use` works in any scope and in three namespaces at once. `use T as _` brings only methods into scope, and globs carry it [doc: use].
- `pub use` of a less visible item is an error [run M2]. **`pub use m::*` silently leaves it out** [run M2].
- So moving an item out of a glob-re-exported module **deletes a public path, and the library still compiles.** Only a downstream crate fails [run M2].
- `use Enum::*` makes variants bare names, also in patterns (E48).
- A trait must be in scope at each method call. Relocate has to add such imports, with no occurrence of the trait's name in the moved text.

### 4.4 Visibility
Visibility is a subtree of the module tree. Moving a node changes the subtree, whatever its spelling [doc: vis].

| Form | Visible in | Same text after a move | To keep the old meaning |
|---|---|---|---|
| none, `pub(self)` | module and descendants | another subtree | `pub(in <old>)` if the new place is inside the old. **Otherwise impossible** |
| `pub(super)` | parent's subtree | wider or narrower (E30) | `pub(in <old parent>)`, if still an ancestor |
| `pub(in p)` | `p`'s subtree | error unless `p` is an ancestor (E43) | keep, or widen |
| `pub(crate)` | crate | same in a crate, another crate otherwise | keep |
| `pub` | anywhere the path or a re-export reaches | reachability changes | keep, restore the path |
| enum variants, trait members | their container's | follows it | no marks to edit |
| fields | as above, per field | **each private field and tuple field moves its boundary** | per field |
| inherent members | relative to **the impl's module**, not the type's | E01, E42 | per member |
| `#[macro_export]`, `#[non_exhaustive]` | crate root, other crates | unchanged in a crate, changes on a crate move [mem] | keep, refuse across crates |

- **An exact move often doesn't exist.** A private fn used by its old module and moved to a sibling needs at least their common ancestor, which admits new modules (E31).
- Privacy carries `unsafe` invariants. Widening let safe code forge a value the type ruled out (E59).

### 4.5 Impls
- An inherent impl must be in the type's crate, in any module. A trait impl needs the trait or a covering local type there (orphan rule). Coherence holds per `cfg` context [doc: impls] [run E44, M3].
- An impl needs no import.
- **A type move without its impls** separates them from the private fields they use. **With them,** it moves the boundary of every private member in them.

## 5. Project artifacts
### 5.1 The list
| Artifact | Read | Write | Executes | When not editable |
|---|---|---|---|---|
| `Cargo.toml` | targets, edition, features, `workspace`, inherited keys | only path values: `path`, `build`, `readme`, `include`, members | no | `manual`: refuse with steps |
| `Cargo.lock` | through cargo | **never**. cargo writes it as a side effect [run K3] | no | copy, or `--locked` |
| dependency sources, sysroot `rust-src` | yes | never | no | gap |
| `.cargo/config.toml` and parents | cfgs, target, env | never | **yes**: `rustc`, wrappers [run K1] | report |
| `rust-toolchain(.toml)` | channel | never | **yes**: `path` selects binaries, a channel can install [doc: rustup, ra-security] | ignore below `execute` |
| `build.rs` and its output | emitted cfgs, env, `OUT_DIR` | path strings never | **yes**, also on `cargo check` [run K2] | gap, residual |
| proc-macro crates | expansions | as source | **yes**, also when only type-checking [run P3] | gap |
| profiles in the root manifest | overflow checks, panic | never | no | an environment fact |
| files named by `include_*!` | yes | the literal in the source | no | residual |
| `rustfmt.toml`, `clippy.toml`, snapshots, `trybuild` `.stderr`, CI files | residual scan | never | no | residual |

### 5.2 What executes, and what is left without consent
Cargo reads config from the **current directory** and its parents, not from the manifest's directory [doc: cargo-config].

| Step | Runs repository code | Evidence |
|---|---|---|
| `cargo metadata` in the repository | **yes**, through `build.rustc`, and through `build.rustc-wrapper` even with `RUSTC` set | [run K1] |
| `cargo metadata --no-deps` | that path in `output_metadata` doesn't resolve and doesn't start rustc | [doc: cargo-metadata-src], wrote no lock [run K3] |
| cargo with a neutral directory and `--manifest-path` | repository config isn't loaded | [doc: cargo-config], not isolated by experiment |
| rust-analyzer loading a workspace | **yes**: it runs cargo and rustc with the project as directory, and may run `rustup component add rust-src` | [doc: ra-sysroot, ra-security] |
| its build-script step | **yes**: `cargo check --workspace` | [doc: ra-build] |
| its proc-macro server, `cargo check` | **yes** | [doc: ra-security] [run K2, P3] |

| Trust | Invocation | Works | Doesn't |
|---|---|---|---|
| `parse` | no processes from the project | outline, plan, show, docs, mod tree by syntax | any resolution |
| `resolve` | absolute toolchain binaries, never proxies. Neutral directory. `RUSTC`, both wrappers and toolchain set. `--offline`. Lock copy. No build scripts, no macro server | L1 and L2 **only if no edited symbol can be referenced from generated code** | workspaces where derives, attribute macros or build cfgs reach the edit, which is most |
| `execute` | normal cargo, build scripts, macro server | everything in this document | |

- Without an expander rust-analyzer keeps the item under an attribute macro as if it had no attribute, and reports an error [doc: ra-collector]. The generated code is missing, so this is a gap, not an answer.
- `resolve` can't use rust-analyzer's stock project loader. The helper builds the crate graph from its own cargo call.

## 6. Order
06 §2 and §9.4 say Rust has no order. That holds for name visibility of items (E45) and is false otherwise.

| Order of | Decides | Severity | From |
|---|---|---|---|
| `macro_rules!`, their invocations, `mod` lines | which macro, also in other files (E20, E21) | error | T0 |
| fields | drop order (E12), `repr(C)` layout (E13), derived `Ord`, `Hash`, `Debug` (E11) | error with repr or order derives, risk otherwise | T0 |
| variants | discriminants (E14), derived order | error if cast, repr or order derive, risk otherwise | T0 |
| tuple fields, generic parameters | positions | refuse | T0 |
| link-section statics, within and across modules | constructor and registry order (E18, E19) | risk | T0 |
| proc-macro invocations | a macro's own state [run P1] | risk if the macro isn't known pure | T0 |
| attributes and derives | expansion input and order | refuse | T0 |
| inner attributes, `//!` | must be first | pinned | T0 |
| any lines above a `line!` (E17), `caller` or `dbg!` [mem] | their value | residual | T0 |
| plain fns, types, consts, impl blocks | nothing (E45) | none | |
| statements, temporaries | drop order, by **edition** (E26, E27) | outside reorder | T4 |

- Effect domains: a type for layout and drop, a program for link sections, a crate for expansion.
- Cycles: allowed inside a crate, an error between crates.
- There is no static-initializer TDZ. Initializers are const-evaluated [mem].

## 7. Operations
Codes are proposals, all prefixed `rust/`.

### 7.1 Rename (L1, every tier)
- **Semantics:** every occurrence in every context and expansion, with re-exports, patterns, format captures and intra-doc links. `S { id }` becomes `S { key: id }`, and patterns the reverse.
- **Implied:** trait member ↔ all impl members. Module ↔ file, directory and `#[path]`.
- **Refuse:**
  - `rename-capture`: the new name captures or is captured, by shadowing, globs, prelude, or inherent over trait (E06);
  - `rename-external-contract`: an implementation of a foreign trait's member;
  - `rename-link-name`: `no_mangle` or extern without an explicit link name (E33);
  - `rename-generated`: the name or an occurrence has no source token;
  - `rename-ambiguous-macro-token`: one token needs different spellings per expansion or context;
  - `rename-special`: a binary's `main`, lang items, derive helpers.
- **Risk:** public API, and the same spelling in unexpanded macro bodies or inactive code.
- **Residual:** names visible to derives (E15, E53), strings, doctests.

### 7.2 Move to another file in the same crate (L2, T0)
- **Semantics:** the node gets another module, chosen by mounting. Identity, impls and behaviour must stay.
- **Wiring:** rewrite every path to it, preferring an existing `use`. In moved code, re-express relative paths and add imports, with `use Trait as _` for method calls. Recompute visibility for the node, each field and each member (§4.4) as implied intents. Re-point re-exports and report lost public paths (RQ4). A new file gets a `mod` line in its parent, never inner attributes. `include_*!` and `#[path]` literals are re-relativized.
- **Refuse:**

| Code | When | Case |
|---|---|---|
| `move-changes-resolution` | a method, field, const, pattern or glob would bind differently | E01–E05, E22–E24 |
| `move-changes-impls` | the impl set or override table differs in any context | E08, E10, E58 |
| `move-changes-cfg` | the effective `cfg` of the node differs, from ancestors or the file's inner attributes | E08, E58 |
| `move-macro-scope` | a `macro_rules` definition or use would see another definition | E20, E21 |
| `move-unmounted` | the target is in no crate, or a new file can't be mounted by one line | E29 |
| `move-multiply-mounted` | source or target is mounted more than once | E32 |
| `move-relative-include` | a computed include path | E25 |
| `move-under-attribute-macro` | source or target container is rewritten by a macro | |
| `move-visibility-inexpressible` | no visibility keeps all uses working | E43 |

- **Risk:** `visibility-widened` (RQ3), `public-path-lost`, link-section order (E19).
- **Residual:** `module_path!`, `file!`, `type_name`, test ids, log filters, snapshots (E16, E52).

### 7.3 Move to another crate
Refuse at first with `move-cross-crate`. lib ↔ bin and src ↔ tests count too. It changes orphan and inherent-impl legality [run M3], and, **while still compiling**: `pub(crate)`'s meaning, `$crate`, edition and so drop order (E26, E27), features (E38), overflow checks (E28), lints, `CARGO_PKG_*`. It can also need a dependency, and create a crate cycle.

### 7.4 Reorder
- **Semantics:** the core permutes, the backend supplies §6 as facts. Nothing to rewire.
- **Refuse:** `reorder-macro-scope` (a use sees another definition), `reorder-layout` (fields or variants under §6), anything above inner attributes.
- **Risk:** the other §6 rows. **Residual:** `line!` (E17).

### 7.5 Rename or move a file
- **A file rename is a module rename,** except for crate roots and `#[path]` modules.
- A move to another directory is a move of the module in the tree: the `mod` line transfers to a new parent, and all of §7.2 applies to every item in the file.
- Children's directory moves along. `m.rs` ↔ `m/mod.rs` keeps the module path and may retarget `#[path]` and includes [run M5].
- Crate roots: refuse `rename-crate-root` unless the manifest names the path. A discovered bin, test or example is renamed by its file, which changes the command (`target-renamed`, risk).
- Refuse `file-ambiguous-module` when both forms would exist, `file-becomes-target` when discovery would turn a module into a crate [run K4].

### 7.6 Visibility
- **Semantics:** edit the marks, then re-resolve the **whole crate**. Narrowing made a caller use a trait method (E47), widening does the reverse (E42).
- **Refuse:** `visibility-not-editable` (variants, trait members), `visibility-changes-resolution`, `visibility-not-ancestor`.
- **Risk:** API added or removed, widened fields (E59). **Residual:** none.

### 7.7 Docs
- **Semantics:** write in the style present: `///`, `/** */`, or `//!` inside. No rewiring.
- **Refuse:** `doc-is-macro-input` inside token trees, as docs are attributes that macros read (E35).
- **Residual:** under derive and attribute macros. clap turns docs into help text [mem].

## 8. What can't be known statically
| Unknowable | husk's answer | From |
|---|---|---|
| code in other `cfg` contexts | analyze configured contexts. An inactive region that spells the name is a blocking gap | T0 |
| custom cfgs from build scripts | `execute`, else gap | T0 |
| proc-macro output and the files it reads | `execute`, else gap. A macro reading files bypasses the overlay: risk | T0 |
| names built by `concat_idents`-style macros | refuse `rename-generated` | T0 |
| bodies of macros never expanded here | token scan, risk | T0 |
| downstream crates | public-path and API risks | T0 |
| symbols, sections, FFI, inline asm | link-name refusal, residual | T0 |
| reflection by text: `type_name`, `Debug`, serde, tests | residual | T0 |
| `unsafe` invariants behind privacy | report every widening | T0 |
| dynamic dispatch and downstream impls | relations inside the workspace, risk outside | T0 rename, T3 move |
| `cfg` combinations (2^n) | never claimed as covered | T0 |

## 9. Docs
- `///` and `/** */` attach to the next item, `//!` and `/*! */` to the enclosing one. `////` and `/***` are ordinary comments [doc: pm2-lexer].
- Intra-doc links resolve in the scope of the module where the item is defined, also when re-exported [doc: rustdoc-links]. A move can retarget one. rust-analyzer's handling of them in rename is an open issue [doc: RA #8242, #18703].
- `#[doc = include_str!("x.md")]` is a doc block husk shows as code and doesn't edit.
- Doctests are code in comments, compiled as outside crates [mem]. They are residuals for every rename and move, and `cargo test --doc` is the oracle.
- Parameters have no tag syntax, so there is nothing to keep in sync.

## 10. Formatting and tokens
**Significant:** every token with the **jointness** of punctuation (macros see it), comments, docs exactly, literals byte for byte except CRLF (§1), separators inside `$(…),*`.

**Formatting:** whitespace between tokens outside literals, and trailing commas outside token trees and one-element tuples. When unsure, keep the token.

**Collisions** [run X1, rustc and tree-sitter agree on all 23 snippets]
- `[was x]` is rejected after a name (12 positions tried) and **valid inside macro arguments, macro bodies and attributes** (4 positions): `#[my_attr[was x]]` is a well-formed attribute.
- `…` outside strings and comments is rejected, also inside token trees (4 positions tried).
- So markers count only on binding names, and a pristine collision makes the item read-only. A token tree is not opaque to the marker scan.

**Stand-ins**, one UTF-16 unit [run X1]
| Context | Stand-in | Fails there |
|---|---|---|
| body of fn, impl, trait, mod, struct, enum, extern block, match, macro; list interiors | blank | `0` (item bodies), `;` (struct, enum) |
| value of const, static, discriminant, `doc =`; array length; const default | `0` | blank |
| associated type value | `_` | blank, `0` |
| partly shown body (T4) | blank, or `;` | `0` |

- Indentation never matters to the parser and does inside string literals (E34). B4 is required from T1.
- A `postApply` rustfmt sorts adjacent `mod` lines [mem], which by E21 can change macro scope.

## 11. Beyond the top level
| Tier | In Rust | What breaks | Must be designed now |
|---|---|---|---|
| **T1** | in or out of `mod m {}`, inline ↔ file | already everything in §7.2, plus indentation (E34) and the base of `#[path]` | destination is a module (B1). Containers shown recursively (B3): 14% of std items sit in inline modules [run C1] |
| **T2** | assoc fn, const or type between impls or to the module | `Self` (E39), impl generics, **override table** (E09, E57), coherence | relations. `[was]` by impl header. Children with their own visibility and cfg |
| **T3** | a method to another impl or trait | the receiver, autoref steps, dispatch, vtables, trait scope at every call | implementation targets next to declaration targets. Adjustments on method occurrences |
| **T4** | lift a local item or closure | local `use`s and trait scope (E37), textual macros, captures by reference and by move, drop timing | shells for bodies. Stand-in per context. Local items are in the model though hidden |
| **T5** | extract, inline, create | inference, temporaries, borrows, `?`, edition rules | nothing beyond D5. A separate design |

- **08 §4 says the binding check is enough through T2. In Rust it isn't enough at T0** (E07, E08). At T2, E57 passes it with identical callee sets: `<T as K>::name` before and after, output swapped [run O2].
- Local items are not closures: they capture nothing [mem]. Lifting one is mostly T1 with the scope problems above.
- An impl inside a body is global (E36), so T0 checks must see bodies even while outlines don't. std has 298 such impls [run C1].
- Nothing recommended in §12 forecloses T1–T3. SCIP and LSP would: neither gives expansions, adjustments or relations.

## 12. What exists to build on
### 12.1 Syntax
| Requirement | `ra_ap_syntax` 0.0.372 | tree-sitter-rust 0.24.2 | syn 3.0.10 with proc-macro2 | rustc |
|---|---|---|---|---|
| lossless | yes, by design [doc: ra-syntax] | **no** [run C2] | **no**: skips comments [doc: pm2-lexer] | no |
| current stable syntax | follows the compiler, not run | **no** [run X2] | yes [mem] | exact |
| edition as input | `parse(text, edition)` [doc: ra-syntax] | no | no | yes |
| in-process in Node | wasm. CI builds the IDE crate for wasm32 [doc: ra-ci] | wasm shipped in npm [doc: npm] | wasm | no |
| license | MIT or Apache-2.0 | MIT | MIT or Apache-2.0 | |
| latest | 2026-12-15, about weekly | 2026-03-27 on GitHub, npm still 0.24.0 of 2025-04 | active, pushed 2026-12-10 | |
| API | 0.0.x, exact pins | stable | major 3 | unstable |

Why tree-sitter loses [run C1, C2, X2]:
- `$($x:expr),*` and `$($x:expr);*` give **identical leaf streams**. The separator is an anonymous regex in the grammar [doc: ts-grammar], so an edit to it would be lost (F15 again). 73 std files still lose bytes after treating comments and strings as atoms.
- It rejects code that compiles on stable: `safe fn` and `safe static` in `unsafe extern`, `as fn(&_) -> _`, `~` in macro rules.
- It fails on 46 of 1,551 std files, mostly nightly syntax. Its replacement-only outlines of the other 1,505 files all re-parsed with the stand-ins of §10. They are 60% of the source, as std is doc-heavy.

Caveats on the pick: it depends on `rowan ^0.18.0-alpha.2` [doc: ra-syntax-deps], and its unsafe tree code is unaudited by the project's own account [doc: ra-security], which wasm contains.

### 12.2 Semantics
The decisive question is every occurrence → definition, inside expansions, over an overlay.

| Requirement | `ra_ap_*` crates | rust-analyzer over LSP | SCIP | rustc driver | rustdoc links |
|---|---|---|---|---|---|
| every occurrence | yes, by walking files **and** expansions ourselves | one position per request | source tokens only | yes | source only |
| macro bodies per expansion | `expand_macro_call`, `expand_attr_macro`, `expand_derive_macro`, spans mapped back with a syntax context [doc: ra-semantics] | no | **no**: first descended result only | yes [run O1] | **no** [run O3] |
| typed methods and fields | yes, modelling private candidates [doc: ra-probe] | yes | yes | exact [run O2] | yes [run O3] |
| operators, adjustments | `resolve_bin_expr`, `expr_adjustments` and siblings [doc: ra-semantics] | no | no | yes | no |
| impl set | `Impl::all_in_crate` [doc: ra-hir] | no | no | yes | partly |
| overlay | `apply_change` [doc: ra-ide] | `didChange` | none | `FileLoader` [doc: rustc-loader] | none |
| several contexts | one database each | restart | **first crate, each file once** | one run each | one run each |
| no-execute mode | possible with own loading | by configuration, still runs cargo | **always build scripts and macros** | macros must run | macros must run |
| broken intermediate states | tolerates | tolerates | | stops | stops |
| toolchain coupling | latest stable std only [doc: ra-install] | same | same | **exact compiler build, `rustc-dev`** [doc: rustc-driver] | nightly flag |
| API | 0.0.372, weekly, breaking | stable protocol | stable format | none | none |

**Pick: the crates.** SCIP loses on three counts, all read in its source [doc: ra-static-index, ra-scip]. LSP loses on batch, expansions and facts. A driver is the runner-up and the most exact, but means one binary per toolchain release and no no-execute mode. It is the better **test oracle**.

What the source says to work around [doc]:
- **`Semantics` maps a file to its first module** (`file_to_def(..).first()`, ra-source-to-def). So one database per crate target and context, and files mounted twice in one crate are refused.
- **Rename detects conflicts for locals only,** and its module comment admits it has no answer for names produced by macros (ra-rename). husk computes captures and refusals itself.
- **Usages start from a text search** (ra-search). Not for completeness: walk.
- **Open rename issues:** edits outside the workspace (#23319), shorthand in macros (#23551), same-named macros (#17855), cfg-chosen macros (#15193), `#[path]` (#15190), namespaces (#8140). So change sets come from occurrences, not from `rename`.
- **No move refactoring.** `extract_module` rewires references, visibility and imports, but only from a selection into a new inline module (ra-extract). `move_item` swaps neighbours (ra-ide). Relocate is ours.

Not candidates: syn and ast-grep (no resolution), rustdoc JSON (no occurrences) [mem].

### 12.3 Build files
| Artifact | Pick | Runner-up | Why the others lose |
|---|---|---|---|
| manifests, read at `parse` | smol-toml 1.9.1 (BSD-3) [doc: npm] | toml-eslint-parser 1.0.3 | |
| manifests, write | `toml_edit` 0.25.22 in the helper, keeps comments and order [doc: toml-edit] | `@rainbowatcher/toml-edit-js` 0.6.5 | `@taplo/lib` last released 2024-02, 36 MB. smol-toml doesn't preserve |
| graph | `cargo metadata --format-version 1` [run K4] | `--no-deps` plus own resolution | parsing alone can't do features, renames, inheritance |
| lockfile | never edited. A copy through `CARGO_RESOLVER_LOCKFILE_PATH`, cargo ≥ 1.97 [doc: ra-lockfile] | `--locked` | |
| verify | `cargo check --message-format=json --all-targets` | `clippy` | |
| macro server | the user's sysroot `rust-analyzer-proc-macro-srv` (present in 1.87's `libexec` [run]) | | a bundled one wouldn't match the ABI |

### 12.4 Distribution inside an npm package
- **Frontend:** one wasm file in the main package. No toolchain, identical everywhere (Q13).
- **Engine:** an optional dependency per platform (linux x64 and arm64 musl, macOS both, Windows both), chosen by `os` and `cpu` as esbuild and Biome do [doc: npm]. No postinstall, no download at run time, no `cargo install`. Without one, L0.
- **Size:** rust-analyzer's own binary of 2026-12-14 is 14.5–18.3 MB compressed per platform [doc: ra-release]. Ours is unmeasured.
- **User's machine:** cargo, rustc and `rust-src`, plus the macro server under `execute`.
- **Upkeep:** exact pins, bumped with each stable. The crates need Rust 1.98, and stable is 1.100.1 [doc: ra-cargo, rust-version]. Ship MIT and Apache notices.

## 13. Test oracles
| Oracle | How |
|---|---|
| checker | `cargo check --all-targets` per context, before and after. Also compare **warnings**: 18 of the 45 changed cases add one (`never used`, `unreachable pattern`). 27 add none |
| run | `cargo test`, `--doc`, and the output of examples. Test count and names must match apart from mapped paths (E29, E52) |
| bindings | rustc itself on a pinned toolchain: HIR resolutions with syntax contexts, MIR callees [run O1, O2]. Differential against the helper |
| impl and public API | diff the impl list per context. Compile a generated downstream user of every public path |
| frontend | round trip over the installed std sources and rustc's parser tests. rustc must accept what we accept |
| monkey | must generate private members shadowed by traits, `Deref` with same-named fields, cfg'd impls, unhygienic macros, double mounts, duplicate names |
| trust | fixtures with `build.rustc`, wrappers, toolchain `path`, build script and macro, each writing a canary. `parse` and `resolve` must leave none |
| corpus | one each of: macro-heavy library, cfg-heavy platform crate, workspace with mixed editions |

## 14. Mapping onto the contract
### 14.1 Mapping
- **Backend** `rust`, `.rs`, `//`. `native` is the first column of §2.1. `owner` is the impl header.
- **`allows`:** impl: move, reorder, doc. Variants and trait members: no visibility. Fields: no move. Inner attributes: none.
- **Project** is a workspace. **A context** is (target crate, cfg set, features, edition, profile).
- **Paths phase:** module renames and re-parenting. **`needs`:** macro definitions before uses. **`effects`:** link sections, stateful macros, field and variant sequences.
- **`cycles`:** allowed, error between crates. **Levels:** L0 at `parse`, L1 and L2 at `execute`, or `resolve` without gaps.

### 14.2 Changes demanded
Blocking:

1. **Occurrences carry an expansion instance, checked per instance.** `{at, context, targets[]}` can't distinguish E07's two bindings, which are equal as sets before and after.
2. **A list of backend-provided invariants, compared after every phase, next to the three checks** (B6, widened and needed at T0 and L1). Four kinds are forced:
   - *impls and overrides* per context: E08, E58, E10, E57;
   - *access:* who can reach each declaration and member: E01, E31, E42, E59;
   - *environment* of each node: cfg, edition, features, profile: E26, E28, E38;
   - *link names:* E33.
3. **A target is an entity, not a `FileSpan`.** One span is two statics (E32). Derived and macro-made declarations have no name span.
4. **Contexts apply to nodes, and absence is a fact.** `contexts: {files}` can't say that a node moved inside an inactive `mod x {}` (E08). Inactive regions are gaps with spans.
5. **Order facts cover child order and carry a reason and severity.** Field order has no "effect" that runs (E11–E14). 06 §2 and §9.4's "Rust: none" must go (E20, E21).
6. **The frontend gets a dialect per file** (edition), from a parse-only discovery. The same bytes lex differently [run M1].
7. **Wiring declarations can be created and transferred.** A new file needs a `mod` line, which is a node: closure rejects it as created, and D5 forbids it. Paths must be able to transfer that line. Conservation must also say what may be **inserted**, as it only limits removal.
8. **`respell` may expand into several bound names, and occurrences may lie in opaque spans.** `S { id }` → `S { key: id }` (E50), `{MAX}` in a string (E49).
9. **Nameless nodes have an identity and a qualifier:** impl blocks, and members as `<S as From<A>>::from` (§2.2, B5).
10. **Occurrences include binding sites.** A moved pattern turns from a reference into a declaration (E22), and 9.1 must see that as a changed target.
11. **Trust governs process launching, and the core provides a materialized copy.** `resolve` as defined ("executing nothing") is violated by `cargo metadata` [run K1]. cargo, build scripts and macros read the disk, not a `Snapshot`, and write lock and target files [run K3].
12. **B1, B3, B4 and B7 of 08,** with B7 also per trust level. Forced by T1 here and by inline modules at T0.

Nice to have:

13. `Binding.spaces[]`: a tuple struct is one token in two namespaces, and one rename.
14. Cycle policy per `loads` edge: modules versus crates.
15. `affected` may answer "this crate and its dependents" cheaply, since impls and visibility act crate-wide.
16. A change in a public path set as a first-class warning. Others will need it too.

### 14.3 Corrections to the drafts
- 06 §2, §9.4: Rust has order (§6). 06 §9.5: macros are resolvable, per expansion (O1).
- 07's table: Rust also tests duplicates, order and visibility. 08 §4: bindings aren't enough even at T0 (§11).

### 14.4 Questions for the owner
| # | Question | Recommendation |
|---|---|---|
| RQ1 | May L1 and L2 require `execute` in most Rust workspaces? | yes, asked once per repository. `resolve` where coverage has no gap |
| RQ2 | Which contexts? | host with and without `cfg(test)`, default and all features, plus configured targets. Inactive mentions block |
| RQ3 | Widen visibility automatically? | only as far as needed, always listed, accept-risk for fields and inherent members |
| RQ4 | Keep old public paths with `pub use`? | no. Error unless accepted, as a shim is a created declaration |
| RQ5 | Which toolchains? | the stable the pinned crates support (officially only the latest), plus the one before if our corpus passes on it. Else L0 |

## 15. Evidence
### 15.1 Environment and method
- rustc and cargo 1.87.0, x86_64 Linux, tree-sitter 0.27.0 with tree-sitter-rust 0.24.2, Python 3.14. No dependencies, no network for builds.
- Each E case is two complete single-crate programs, `rustc --edition 2021 main.rs && ./main`, before and after a hand-performed edit that rewires as husk would. "Changed" means different output with both compiling.
- E26, E27, E38 simulate a crate move by changing `--edition` or `--cfg` on identical code. E28 also ran as a two-package workspace (`255u8 + 1`: panic in one, `0` in the other).
- 59 cases: 51 changed, 1 rejected, 7 same. Of the changed, 6 are demonstrations, not refactors (E31, E34, E46, E48, E49, E59). **45 are refactors that change behaviour, 27 of them with no new compiler diagnostic.**

### 15.2 Cases
**Blind** means that it would pass bindings, closure and conservation as 06 §9 defines them. This was judged from the definitions, as the checks don't exist. For E07, E08 and E57 rustc's resolutions or callees were also compared, and are equal. E09 and E10 are blind if targets are trait declarations, E57 either way.

| Blind cases (25) | Reproduce → result |
|---|---|
| 07 | `macro_rules! who{()=>{helper()}}`, swap its two callers between modules that each have a `helper` → `f=a g=b` becomes `f=b g=a` |
| 08, 58 | `impl Drop` into `#[cfg(feature="extra")] mod x`, or out of `#[cfg(test)] mod t` → destructor gone, or appears |
| 09, 57 | override `fn name()` to the other impl of the trait, called as `A::name()` or `T::name()` → outputs swap |
| 10 | `impl Bits for i32` (next to one for `u8`) under cfg, receiver is the literal `1` → 32 becomes 8 |
| 11, 12, 13, 14 | swap fields under `derive(Ord)`, with `Drop`, under `repr(C)`; swap variants → comparison, drop order, size 12→8, `as u8` |
| 15, 51, 53 | rename field, variant, parameter, or to `r#type` → `Debug` and `stringify!` output |
| 16, 17, 52 | move or reorder → `module_path!`, `file!`, `type_name`, `line!`, test id |
| 18, 19 | two `#[used] #[link_section=".init_array"]` statics, reordered or one moved → A,B becomes B,A |
| 26, 27, 28, 38 | same code, other crate settings: edition, edition, overflow checks, feature → drop order, drop order, panic→0, fast→slow |
| 32 | static into a file that is mounted twice → counter 2 becomes 1 |
| 33 | `no_mangle` fn renamed to `abs` next to `extern { fn abs }` → 5 becomes -5 |
| 35 | doc edit inside a macro's input → value |

| Other cases | Reproduce → result |
|---|---|
| 01, 03, 30, 42, 47 | inherent method or const with a same-named trait default; move impl or caller, or edit visibility → the other one runs |
| 02, 06 | see below; inherent `len` renamed to the trait's `size` → 1 becomes 2 |
| 04, 05, 37 | trait with `id(self)` enters or leaves scope, the other is `id(&self)` → the other runs |
| 20–24 | fn or `mod a;` across a second `macro_rules! v`; `match` away from its const; item shadows glob, or prelude `drop` → other macro, catch-all, other fn |
| 25, 29 | `include_str!` to another directory; test to an unmounted file → other content, 0 tests (only coverage could see it) |
| 36, 39, 41 | impl into a fn body; `Self::ID` to another impl; autoref-specialized impl under cfg → changed |
| 31, 34, 46, 48, 49, 59 | demonstrations: widening, dedent, CRLF, missed pattern, missed capture, forged private field |
| 43; 40, 44, 45, 50, 54–56 | rejected; same output. 40, 54 and 56 were inconclusive and support no claim |

E02 in full. It prints 1. Moving `read` into `mod b` with `use crate::a::W;` prints 2, with no warning:
```rust
mod a { pub struct Inner { pub v: u8 } pub struct W { v: u8, i: Inner }
 impl W { pub fn new() -> Self { W { v: 1, i: Inner { v: 2 } } } }
 impl std::ops::Deref for W { type Target = Inner; fn deref(&self) -> &Inner { &self.i } }
 pub fn read(w: &W) -> u8 { w.v } }
mod b {}
fn main() { println!("{}", a::read(&a::W::new())) }
```

### 15.3 Other experiments
| # | Reproduce → result |
|---|---|
| O1 | `RUSTC_BOOTSTRAP=1 rustc -Zunpretty=hir-tree` on E07 → span `1:28: 1:34` with contexts #4 and #5, to `a::helper` and `b::helper`, identical before and after |
| O2 | `-Zunpretty=mir` callees → equal for E57, E07, E08. Different for E01, E04, E24 |
| O3 | `rustdoc -Z unstable-options --generate-link-to-definition --document-private-items` → follows E01's change, has no link for E07's macro body |
| K1 | `.cargo/config.toml` with `build.rustc` or `rustc-wrapper` naming a logging script, `cargo metadata --offline --format-version 1` in the repository → ran. The wrapper also with `RUSTC` set |
| K2, K3 | `cargo check` with a `build.rs` → ran. `cargo metadata` without a lock → wrote one, `--no-deps` none, `--locked` refuses |
| K4 | add `src/bin/helpers.rs`, `tests/common/mod.rs` → a bin that fails with E0601, no test target |
| P1, P2, P3 | proc macros: a counter with two uses swapped → `0 1` becomes `1 0`. Attribute echoing the first parameter → follows renames. Derive writing a file under `rustc --emit metadata` → written |
| M1 | `m!(z"hey")` in 2018, 2021 → ok, then ``prefix `z` is unknown`` |
| M2, M3 | item out of a `pub use a::*` module → lib compiles, user E0425. Named re-export of `pub(crate)` → E0364. Foreign impls → E0116, E0117 |
| M4, M5 | `#[path]` layouts → §4.2. Both file forms → E0761 |
| C1, C2 | tree-sitter over `library/` of `rust-src` 1.87 → §2.2, §11, §12.1. Two sources differing in a separator → equal leaves |
| X1, X2 | snippets through `rustc -Zunpretty=normal` and tree-sitter, stable validity by plain rustc → §10, §12.1 |

### 15.4 Sources
`RA/` is https://github.com/rust-lang/rust-analyzer/blob/ecbad377c2a4310b3f96506ff41eff556929ecbb/ (2026-12-17). `REF/` is https://doc.rust-lang.org/reference/.

- **Language:** method `REF/expressions/method-call-expr.html`; modules, use, impls `REF/items/{modules,use-declarations,implementations}.html`; vis `REF/visibility-and-privacy.html`; macros `REF/macros-by-example.html`; proc `REF/procedural-macros.html`; namespaces, preludes, resolution `REF/names/{namespaces,preludes,name-resolution}.html`; paths `REF/paths.html`; crates `REF/crates-and-source-files.html`; input `REF/input-format.html`; rustdoc-links https://doc.rust-lang.org/rustdoc/write-documentation/linking-to-items-by-name.html
- **Cargo, rustup:** targets https://doc.rust-lang.org/cargo/reference/cargo-targets.html; cargo-config https://doc.rust-lang.org/cargo/reference/config.html; cargo-metadata-src https://github.com/rust-lang/cargo/blob/4260226109e0479cb88e1cb655cd19dded940c9f/src/ops/cargo_metadata.rs; rustup https://rust-lang.github.io/rustup/overrides.html
- **rustc:** rustc-driver https://rustc-dev-guide.rust-lang.org/rustc-driver/external-rustc-drivers.html; rustc-loader https://github.com/rust-lang/rust/blob/stable/compiler/rustc_span/src/source_map.rs; rust-version https://github.com/rust-lang/rust/blob/stable/src/version
- **rust-analyzer, docs:** ra-security, ra-install `RA/docs/book/src/{security,installation}.md`; ra-cargo `RA/Cargo.toml`; ra-ci `RA/.github/workflows/ci.yaml`; ra-release https://github.com/rust-lang/rust-analyzer/releases/tag/2026-12-14; issues https://github.com/rust-lang/rust-analyzer/issues/ + number
- **rust-analyzer, syntax and HIR:** ra-syntax `RA/crates/syntax/src/lib.rs`; ra-syntax-deps https://docs.rs/crate/ra_ap_syntax/latest; ra-semantics `RA/crates/hir/src/semantics.rs`; ra-source-to-def `RA/crates/hir/src/semantics/source_to_def.rs`; ra-hir `RA/crates/hir/src/lib.rs`; ra-probe `RA/crates/hir-ty/src/method_resolution/probe.rs`; ra-collector `RA/crates/hir-def/src/nameres/collector.rs`; ra-extract `RA/crates/ide-assists/src/handlers/extract_module.rs`
- **rust-analyzer, IDE and loading:** ra-ide `RA/crates/ide/src/{lib,move_item}.rs`; ra-rename, ra-search `RA/crates/ide-db/src/{rename,search}.rs`; ra-static-index `RA/crates/ide/src/static_index.rs`; ra-scip `RA/crates/rust-analyzer/src/cli/scip.rs`; ra-sysroot, ra-build, ra-lockfile `RA/crates/project-model/src/{sysroot,build_dependencies,cargo_config_file}.rs`
- **Others:** ts-grammar https://github.com/tree-sitter/tree-sitter-rust/blob/master/grammar.js; pm2-lexer https://github.com/dtolnay/proc-macro2/blob/master/src/parse.rs; toml-edit https://github.com/toml-rs/toml/tree/main/crates/toml_edit; npm https://registry.npmjs.org/ + package name

### 15.5 Not verified
**First spike,** with a current toolchain and permission to fetch crates:
1. a helper on `ra_ap_hir` and `ra_ap_load-cargo` printing occurrence, expansion instance and target over an overlay. Run it on E01–E05, E07, E22, E32, E57 and compare with rustc;
2. `ra_ap_syntax` as wasm: size, speed on the std sources (the bar is 06 §7), token jointness;
3. the hardened `resolve` load against canary fixtures.

**Not verified:**
- **No rust-analyzer code was run.** Every claim about it is source reading, including that its method resolution agrees with rustc on these cases. Speed, memory and the cost of a database per context are unmeasured.
- **Which cargo invocations avoid executing repository tools.** A command to test each subcommand with fresh caches was denied by a safety check on its cleanup step, and not retried. `--no-deps`, `tree`, `pkgid`, `locate-project` and a neutral directory are unmeasured: earlier runs saw nothing, but cargo caches rustc probes.
- rustc 1.100.1 (all runs used 1.87, documents were read at current versions), Windows and macOS, macro-server compatibility across versions.
- A toolchain file's `path` executing code, credential providers, source replacement.
- Ordinary crates (the std corpus is atypical), and everything marked [mem].
- crates.io's API refused requests (403), so versions come from docs.rs and GitHub.

### 15.6 Re-checked in a second pass

| Claim | Result |
|---|---|
| E02, E07, E08 compile and change behaviour | confirmed by re-running |
| E57 has equal callees and swapped output | confirmed by re-running |
| All 59 cases | re-run: 51 changed, 1 rejected, 7 same, as reported. Whether each is blind to the checks was not re-judged |
| tree-sitter-rust loses tokens and rejects stable syntax | confirmed. On the standard library, 39 of the 833 files that parse cleanly also have code characters in no token (raw-string delimiters, `,`, `\|`) |
| `cargo metadata` in the repository runs repository code | confirmed with an independently written probe and a fresh cargo home |
| rust-analyzer maps a file to its first module | confirmed in `source_to_def.rs` |

This pass also closes part of §15.5, for `build.rustc` on cargo 1.87 with fresh caches:

| Invocation | Repository code ran | Lock file written |
|---|---|---|
| `cargo metadata` in the repository | **yes** | yes |
| with `--no-deps` | no | no |
| from a neutral directory, with `--manifest-path` | no | **yes**, so it still needs a copy or `--locked` |

`rustc-wrapper`, toolchain files and the other subcommands remain unmeasured.
