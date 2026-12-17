# Go backend design

Status: **research draft, not reviewed.**

> **No Go code was executed for this document.** No toolchain was available. Every statement about Go, `go`, x/tools or gopls
> comes from reading the specification, the official documentation or source at a pinned version (**[doc]**, linked).
> Where a consequence follows from those rules but was not observed, it says **(derived)**: a prediction. The only **[run]**
> tags are Node experiments on husk's marker syntax. §15.4 lists the spikes to run before this design can be approved.

Versions read: Go 1.27.5 (language go1.27), the unreleased 1.28 notes, x/tools v0.54.0, gopls v0.25.0, x/mod v0.44.0.

## Summary

- **Stack:** one helper source in Go, shipped two ways.
  - Frontend: `go/parser` and `go/scanner`, precompiled to WebAssembly in the npm package. Reading needs no Go.
  - Engine: `go list` for metadata, then `go/types` from source, with `x/tools/refactor/satisfy` and `x/mod/modfile`.
    Built from vendored source by the user's toolchain on first apply. Runner-up: prebuilt binaries.
  - husk's own rename and relocate. gopls is a differential oracle: its code is internal, its CLI unsupported, and its
    new move-declaration feature has, by reading, a silent value change (§12.4).
- **Feasible:** L0 and L1 at T0. L2 at T0 in two steps: first within a package (files, order), then across packages.
  T1 (into and out of `const`/`var`/`type` groups) is cheap if the contract allows it now. T2 barely exists in Go.
  T3 is a separate design. The stack forecloses none of T1–T3.
- **07 rates Go "low" difficulty. It is medium to high.** Parsing and resolution are easy. Safety is not.
- **Hardest problems:**
  1. Interfaces are satisfied implicitly, so renames and moves change behaviour with every binding intact (G4, G5, G6).
  2. A file is not neutral: its name and build line select platforms, test-only code, init order and the **language version** (G3, G6, G7).
  3. Grouped declarations are positional: moving `Y` out of a group can change the value of `Z` (G1, G2).
  4. Initialization order is program-wide and follows import paths, file names and whether a file uses cgo (G7–G9).
  5. Build configurations are open-ended, and cgo can't be analysed without running a C compiler.
- **Owner decisions:**
  - D-Go1: engine built locally, or prebuilt binaries for about six platforms?
  - D-Go2: may husk imply edits (methods follow their type; platform variants renamed together), and may it ever export
    a name? Recommended: yes, yes, and never.
  - D-Go3: is cgo refused at `resolve` trust? Recommended: yes.
  - D-Go4: are group specs movable in the first L2 release, or only whole groups?

## 1. Scope

| | |
|---|---|
| Languages | Go as accepted by the bundled parser, one release ahead where possible |
| Toolchain for apply | the two supported majors, today 1.26 and 1.27 [[doc]][rel] |
| Owned | `*.go`, test files included |
| Read | `go.mod`, `go.sum`, `go.work`, `vendor/modules.txt`, files named by `//go:embed`, `*.s` and cgo preambles (scanned for names only) |
| Read-only source | `vendor/`, the module cache, GOROOT, generated files (`// Code generated … DO NOT EDIT.` before the first code) [[doc]][generate] |
| Excluded | GOPATH mode, SWIG, gccgo, TinyGo dialects, templates, C and assembly edits |
| Ignored by `go` | names starting `.` or `_`, `testdata`, nested modules, `ignore` paths in go.mod [[doc]][patterns] [[doc]][mod-ignore] |
| Other build systems | Bazel through a packages driver executes tools: L0 only here (§5) |

Recent changes the backend must handle:

- T0: per-file language versions and specified init order, 1.21 [[doc]][toolchain] [[doc]][121]; loop variables, 1.22; generic aliases, 1.24 [[doc]][versions]; `tool` in go.mod, 1.24 [[doc]][mod-tool].
- Parser and checker: self-referential constraints and `new(expr)`, 1.26 [[doc]][126]. **Generic methods**, promoted names as literal keys, wider inference, 1.27 [[doc]][127].
- 1.28 draft: literal types can be omitted, which a 1.27 parser rejects; `string(int)` is restricted [[doc]][128].

## 2. Declarations

| Syntax | Node | Binds (space) | allows at T0 | Notes |
|---|---|---|---|---|
| package clause | read-only wiring | none: the name is in no scope [[doc]][decls] | | renamed with the directory (§7.4) |
| `import` | wiring | file block | | hidden |
| `func F` | callable | package | all | duplicates only across exclusive contexts |
| `func init` | statement-like | **nothing**; any number per file [[doc]][pkginit] | move, reorder, doc | never a rename subject |
| `func main` in `main` | callable | package | doc, reorder, move within package | |
| `func F(…)` without body | callable, restricted | package | doc | implemented in assembly or by linkname [[doc]][funcs] |
| `func (r T) M`, `(r *T)` | callable, `owner: [T]` | members of T | all | written at top level, in any file of T's package [[doc]][methods] |
| `type T X`, `type T = X` | type | package | all | children: fields, interface methods and elements |
| `var`, `const` spec | value | package, 0..n names | all, but see groups | `var _ I = (*T)(nil)` binds none and is common |
| `type (…)`, `var (…)`, `const (…)` | namespace, binds none | | move and reorder as a whole | children are specs, **still package scope** |
| struct field line | value child | 1..n fields | rename, doc | **no reorder** (G1) |
| embedded field | child | a field named by the type name [[doc]][struct] | doc | renaming the type renames the field |
| interface method | child | members | rename, reorder, doc | order has no meaning [[doc]][identity] |
| type parameter, parameter, result, receiver | `Param` | local | rename | never API: names don't enter type identity [[doc]][identity] |

Groups (T0, because their children are package-level names):

| Group | Spec is movable | Why |
|---|---|---|
| `const` with `iota` anywhere | no, whole group only | value is the spec's index [[doc]][iota] |
| `const` with a spec that has no expression | no, neither it nor its predecessors | repetition copies the first preceding non-empty list textually [[doc]][const] |
| other `const`, all `type` | yes | |
| `var` | yes, with order facts | declaration order drives init (§6) |
| spec with several names | as one node | `var a, b = f()` initializes together [[doc]][pkginit] |

Identity:

- A top-level method's name is not unique: every second type has `String`. The key is **(package, owner, name)**.
- `owner` is the receiver's base identifier without `*` and type parameters. It is syntactic. An alias receiver is legal
  [[doc]][methods] and only the engine can canonicalize it.
- Files with exclusive constraints may each declare `open`. They are separate nodes and **one logical entity** (§7.1).
- Legal duplicates in one package: `init`, `_`, methods of different owners, exclusive variants.

## 3. Names

| Rule | Tag | Tier |
|---|---|---|
| Blocks are universe, package, file, function, nested [[doc]][blocks]. A package-level name is visible in every file, regardless of order | [[doc]][decls] | T0 |
| An imported package's name is per file. A name can't be in both the file and the package block, so a declaration added anywhere in the package can conflict with any file's import | [[doc]][decls] | T0 |
| Predeclared names (`len`, `error`, `true`, `iota`, `min`) can be redeclared, so a move can capture them | [[doc]][universe] | T0 |
| Exported: first rune in Unicode class Lu, and package-level, field or method. `_x` and uncased scripts are unexported | [[doc]][exported] | T0 |
| **Two unexported names from different packages are different names**, for methods and fields too | [[doc]][unique] [[doc]][identity] | T0 |
| Labels have their own space. Locals scope from the end of their spec | [[doc]][decls] | T0, T4 |
| Selectors resolve at the shallowest embedding depth; a tie is illegal | [[doc]][selectors] | T0 rename, T3 |
| Promoted methods enter the method set; `*T` has more than `T` | [[doc]][struct] [[doc]][msets] | T0 rename, T3 |
| A type implements an interface by its method set alone | [[doc]][impl] | T0 |
| A generic method can't implement an interface method | [[doc]][127] | T0 |
| Receiver type parameter names are independent per method | [[doc]][methods] | T0 |
| `switch v := x.(type)` has one spelling and one implicit object per clause | [[doc]][info] | binding check |

Which names are API, beyond the compiler:

| Name | Read by | Failure after a rename |
|---|---|---|
| exported field without a tag | encoding/json [[doc]][json]; gob and other encoders the same way (**[mem]**) | other wire format |
| field renamed to lower case | the same: unexported fields are skipped [[doc]][json] | data silently absent |
| `String`, `Error`, `Format`, `GoString` | fmt, by run-time assertion [[doc]][fmt] | other output |
| `MarshalJSON`, `MarshalText`, `AppendText` | json, by run-time assertion [[doc]][json2] | other output |
| method or field in a template | text/template, by name in a string [[doc]][tmpl] | run-time error |
| `TestXxx`, `BenchmarkXxx`, `FuzzXxx`, `ExampleT_M` | `go test` [[doc]][testfunc] | silently not run |
| package variable | `-ldflags "-X path.name=v"` in scripts [[doc]][link] | value not stamped |
| `//go:linkname`, `//export`, `·name` in assembly | linker [[doc]][compile] [[doc]][cgo] | link error or a different symbol |

## 4. Coupling

- **Package = directory.** All non-test files of a directory share one package name [[doc]][names]. Files share the package block and nothing else.
- **Imports are per file**, by path. The local name defaults to the **package clause** of the target, not the path's last element [[doc]][imports].
- An unused named import and an import cycle are compile errors [[doc]][imports]. `main` can't be imported [[doc]][names]. `internal/` is importable only under its parent [[doc]][internal].
- **Dot imports** put all exports into the file block, so a new export in the target can capture there. **Blank imports** exist for init effects, and every named import has them too (G9).
- **There are no re-exports.** `type T = q.T` and `var F = q.F` are declarations, which husk must not create.
- **Visibility is case:** no keyword to add or remove. A visibility change is a rename.
- **Import path** = module path + relative directory [[doc]][names]. A major version suffix is part of the module path [[doc]][major].

| File property | Set by | Effect | Tier |
|---|---|---|---|
| test only | `_test.go` | compiled only under `go test` [[doc]][testcmd] | T0 |
| external test package | `package p_test` in such a file | sees only exports, plus those of internal test files [[doc]][names] | T0 |
| platform | `*_GOOS`, `*_GOARCH`, `*_GOOS_GOARCH` before `_test` [[doc]][buildc] | implicit constraint. `linux.go` has none [[doc]][gobuild] | T0 |
| constraint | `//go:build` before the package clause [[doc]][buildc] | inclusion | T0 |
| language version | a `go1.N` term in it | file compiled as max(N, 1.21), **also downwards** [[doc]][checkgo] | T0 |
| cgo | `import "C"` | implies the `cgo` constraint; own preamble [[doc]][cgo]; compiled after other files (§6) | T0 |
| ignored; position in package | leading `_` or `.`; file name | not compiled [[doc]][patterns]; init order [[doc]][pkginit] | T0 |

| Directive | Binds to | On move | Tier |
|---|---|---|---|
| `//go:embed` | the next `var`, **blank lines and `//` comments may intervene** [[doc]][embed] | travels; needs `import "embed"` or `_ "embed"`; patterns are relative to the directory, so another package is refused | T0 |
| `//go:linkname local [target]` | by name, anywhere in the file [[doc]][compile] | refuse move and rename; needs `unsafe` | T0 |
| `//go:noinline` and other pragmas | following func [[doc]][compile] | travel | T0 |
| `//export Name` | following func; restricts that file's preamble to declarations [[doc]][cgo] | refuse | T0 |
| `//go:generate` | the file; `GOFILE`, `GOPACKAGE`, working directory [[doc]][generate] | stays; residual for names in its arguments | T0 |
| `//line` | following positions [[doc]][scanner] | always use raw offsets; a file that has one refuses transfers across it | T0 |
| `#cgo`, `//go:debug` | preamble, package-wide [[doc]][cgo]; main package file [[doc]][godebug] | stay | T0 |

Assembly and C files in the directory refer to Go symbols and can't be resolved by Go tools: an op on a name they mention is refused.

## 5. Project artifacts

| Artifact | Read | Write | Executes | When not editable |
|---|---|---|---|---|
| `go.mod` | module, go, toolchain, require, replace, tool, ignore | yes: `replace` and `tool` paths after a directory move | parsing: no | unparsable: L0 only |
| new dependency between modules | | **no**: it needs a version choice | `go get` uses the network | `manual` with the command |
| `go.work` | `use`, `replace` [[doc]][work] | `use` after a module directory move | no | a file above the root, or `use ../x`, is read-only and outside the write boundary |
| `vendor/modules.txt` and tree | yes; automatic at go ≥1.14 [[doc]][vendor] | never | no; no network in this mode | inconsistent: error, suggest `go mod vendor` |
| embedded files | existence, patterns | never | no | directory move: refuse unless the same files match |
| `*.s`, C, preambles | name scan | never | | refuse affected op |
| generated Go | yes | never | regenerating executes | refuse an op that must edit it |
| Makefiles, CI, scripts, templates | residual scan | never | | report |
| `go.sum`, `go.work.sum`, module cache, GOROOT | through `go` | never | no | report |

| Action (this decides trust) | What it executes or downloads | Trust |
|---|---|---|
| parse, evaluate constraints | nothing | `parse` |
| any `go` command with `GOTOOLCHAIN=auto` (the default) | **`go.mod` selects a toolchain; it is found on PATH or downloaded, and run** [[doc]][toolchain] | forbidden |
| `go list` with missing modules | network, VCS programs, credential commands [[doc]][build-cmds] [[doc]][goauth] | forbidden |
| `go list` without `-compiled` and `-export` | no build actions are created [[doc]][list] | `resolve` |
| `go list -compiled` or `-export` | runs the builder; cgo packages reach pkg-config, cgo and the C compiler [[doc]][list] [[doc]][exec] | `execute` |
| `packages.Load` | first runs `gopackagesdriver` **found on PATH** or named by `GOPACKAGESDRIVER` [[doc]][driver] | set `off` |
| `LoadFiles` and every typed load mode | pass `-compiled` [[doc]][golist] | don't use |
| `go build`, `go vet`, `go test -c`; `go test`, `go generate`, `go tool X` | compilers and cgo; project code | `execute` |

At `resolve` the engine runs exactly one project command, in this environment:

    go list -e -deps -test -json=<fields> -pgo=off -buildvcs=false -mod=readonly|vendor -overlay=<tmp> -- ./...
    GOTOOLCHAIN=local GOPROXY=off GOVCS=*:off GOPACKAGESDRIVER=off GOFLAGS= GOENV=off CGO_ENABLED=0 GOOS=… GOARCH=…

- Cache locations are read beforehand with `go env` outside the project and passed explicitly, because `GOENV=off` hides them.
- `-mod=mod` edits go.mod and go.sum [[doc]][updates] and is never used. Missing modules: error, fix `go mod download`. A newer go line: error, no toolchain download [[doc]][toolchain].
- **A context** is (workspace or module, GOOS, GOARCH, tags, cgo, test variant). Tags are arbitrary words [[doc]][buildc], but by parsing alone husk can evaluate every
  port and tag assignment that occurs and keep one context per distinct file membership (derived: few). Above a limit the config must list tag sets.
- A file in no loaded context is a gap. It blocks an op only if it could name the symbol (same package or an importer, and spells the name).
- With cgo off, cgo files are gaps and `C.x` has no type. `FakeImportC` is documented as unsafe for this [[doc]][types].
- A file is in `p`, `p [p.test]` and maybe more [[doc]][pkgs]: entities are keyed by declaration position, not by object.
- Nested modules outside the workspace are separate projects. Importers outside the repository are invisible: changing an exported name outside `internal/` and `main` reports `go/public-api`.

## 6. Order

| Rule | Tag | Tier |
|---|---|---|
| Names need no declaration order at package level, signatures and initializers included | [[doc]][decls] | T0 |
| A variable initializes when ready; ties go to declaration order across files as presented | [[doc]][pkginit] | T0 |
| Dependencies are lexical, per package, through function and method bodies. Calls through interfaces don't count | [[doc]][pkginit] | T0 |
| All variables, then all `init`s in source order, files as presented | [[doc]][pkginit] | T0 |
| Files are presented as: non-cgo files by name, then test files, then **cgo's generated files** | [[doc]][gobuild] [[doc]][exec] [[doc]][testload] (derived) | T0 |
| Packages: repeatedly the first **by import path** whose imports are done | [[doc]][proginit] | T0 |
| Import cycles and initialization cycles are errors | [[doc]][imports] [[doc]][pkginit] | T0 |
| Local names need prior declaration; `defer` and captures add run-time order | [[doc]][decls] | T4 |

Consequences:

- `needs` is empty at T0. Position in a group is not a `needs` pair; it is meaning (§2).
- The effect domain is **the program**, one sequence per `main` and test binary, not the package as 06 §9.4 says. A new import edge or a changed package path reorders it with no effect moved.
- Giving a file its first `import "C"` moves all its variables and `init`s to the end of the package.
- Facts: `Info.InitOrder` [[doc]][info] per context, fed files **in build order**, plus the `init` sequence. Effectful = contains a non-builtin call or a receive.
- Tests run in source order unless shuffled (**[mem]**), so reordering tests that share state is an R2 risk.

## 7. Operations

Codes are prefixed `go/`. G-numbers refer to §8.1.

### 7.1 Rename

| Subject | Rewiring | Refuse | Risk, residual |
|---|---|---|---|
| package-level | uses in all contexts and importers, qualified and dot-imported; doc links | `go/name-conflict` (package block, any file block, dot imports), `go/capture` | |
| same name in exclusive files | all variants, as implied intents | `go/variant-mismatch` if contexts disagree | |
| exported to unexported | | `go/export-in-use` if another package or an external test refers to it | `go/reflected-field`, `go/public-api` |
| unexported to exported | | conflict as above | now matched by reflection and templates |
| method | selections, method values and expressions, promoted uses | `go/satisfaction-broken` (statically required), `go/external-contract` | `go/satisfaction-changed`: any gain or loss (G5) |
| interface method | statically coupled methods, as implied intents | a coupled method is outside the root | dynamically coupled types: residual |
| field | selectors, keys including 1.27 promoted keys | `go/selector-changed` | json, gob, templates, tags |
| type | receivers, conversions, **embedded field name and its uses** | conflicts of that field | `%T`, gob names, `ExampleT_M` |
| parameter, receiver, type parameter | declaration and body | `go/capture` | none: not API |
| to `init`, from or to `main` | | `go/special-name` (G11) | |
| `Test…` and similar, across the pattern | | | `go/test-discovery` |
| named by directive, assembly, preamble, generated file | | `go/external-reference` | |

- `satisfy.Finder` gives statically required pairs and needs well-typed input [[doc]][satisfy]: an ill-typed package refuses method renames.
- Static pairs are not enough: `x.(I)`, fmt and json assert at run time. The engine also compares which types satisfy which interfaces before and after, over every
  interface in the load, **including literals inside dependency bodies** (`errors.Is` uses one); an index by method name keeps that small.
- Conventions without an interface type (templates, `MethodByName`) are residuals. Parameter renames are not propagated to implementations, unlike v1.

### 7.2 Reorder

- Free: funcs, types, consts outside groups, interface methods.
- `var` and `init`: compare the init sequence (R2).
- Specs in positional const groups: `go/positional-group` (G2).
- **Struct fields: `go/field-order`.** Order is meaning for unkeyed literals, layout, identity, conversions, encoders [[doc]][literals] [[doc]][identity].
  v1 reorders members: safe in Go for interfaces, unsafe for structs. A later version may allow it when none of those uses exist.
- Parameters: not supported.

### 7.3 Move between files (T0)

The extent is the attached comment groups, the trailing line comment and every bound directive, across blank lines for `go:embed`.
`ast` `Doc` is not enough, it ends at a blank line [[doc]][ast]. A spec leaving a group gets its keyword and one level less indentation, never inside raw strings.

**Same package.** No qualifiers change. Imports follow the moved text, with the source file's aliases.

| Refuse or warn | When |
|---|---|
| `go/context-changed` | the node's set of contexts changes: constraint, suffix, test or non-test (G6) |
| `go/language-version` | the effective language version differs (G3) |
| `go/import-conflict` | the target binds the needed name to another path (`math/rand` against `crypto/rand`) |
| `go/cgo-move`, `go/embed-move`, `go/positional-group` | the text uses `C.` (preambles are per file); patterns would resolve differently; §2 |
| risk `effect-order` | init sequence changed (G7) |
| `go/name-conflict` | an import the target gains has the name of a package-level declaration, or the reverse |

**Across packages**, all of the above, plus:

| Step or refusal | Rule |
|---|---|
| methods follow their type | required [[doc]][methods]. Implied, shown as notes. A method alone: `go/method-without-type` |
| qualifiers | add, change or drop at every use; importers gain and may lose imports |
| `go/unexported-dependency` | moved code uses unexported names left behind, or the reverse. Fields, methods, unkeyed literals and 1.28 untyped literals count. Fix text names the rename or the extra move |
| `go/name-conflict` | destination package, its test variants, every context |
| `go/import-cycle`, `go/internal-import`, `go/main-import` | in any context, tests included (§4) |
| `go/unexported-identity` | an unexported method or field name changes package while an interface or struct type depends on it (G4) |
| `go/dependency-needed` | destination module lacks a requirement: `manual` |
| risk `go/init-graph` | any binary's package set or order changes (G8, G9) |
| risk `go/type-path`; residual | `%T`, reflection, gob see a new path; test working directory, `testdata`, `-X`, log names |

husk never exports a name and never pulls dependencies along. gopls does the latter (§12.4). It contradicts "the outline is the edit".

A new file's package name comes from its directory's files; in a new directory from the last path element, if that is a valid identifier, else refused.
The source's constraint is copied only within a package. An emptied file stays, with its package clause and header.

### 7.4 Rename path

- File, same directory: `go/context-changed` if a suffix, `_test` or leading `_` changes; R2 if its sort position changes.
- File to another directory: a move of all its declarations, §7.3 across packages.
- Directory: all files together, also those in no loaded context (imports respelled by parsing); check internal, cycles, embed, init order; edit `tool` and `replace`.
- Package name: all clauses and `p_test`, default qualifiers; importers with a conflict get an alias.
- Refused in the first release: across a module boundary or a module path change (`go/module-boundary`); case-only renames on case-insensitive file systems.

### 7.5 Docs and visibility

Docs: §9; they never edit directives. There is no visibility op: `fetch` to `Fetch` is a rename, or one edit would yield two ops.

## 8. What can't be known statically

### 8.1 Changes that compile and change behaviour

All derived from the rules linked above, none run. B, C, K are bindings, closure and conservation as drafted in 06 §9.
"pass" means that check has nothing that could object.

| # | Change | Result | B | C | K | Needs | Tier |
|---|---|---|---|---|---|---|---|
| **G1** | swap fields `From, To string`; `Transfer{"a", "b"}` exists | values swapped | pass | pass | pass | `allows`, positional relation | T0 |
| **G2** | `const ( X = 5; Y = 7; Z )`: move or reorder `Y` | `Z` goes from 7 to 5 | pass | pass | pass | constant values as facts | T0 |
| **G3** | module go1.22; move a loop with closures into a file with `//go:build go1.21` | loop variable shared again | pass | pass | pass | language version per node | T0 |
| **G4** | move `T` and `size()` to q; p keeps `v.(interface{ size() int })` | assertion now false | pass | pass | pass | satisfaction relations | T0 |
| **G5** | rename method `text` to `String` | fmt calls it; may recurse forever; embedders print differently | pass | pass | pass | satisfaction relations | T0 |
| **G6** | move `String()` into `fmt_linux.go`, or into a test file | gone on other platforms or in production | pass | pass | pass | contexts per node | T0 |
| **G7** | move an `init` to another file, or add `import "C"` to its file | init order | pass | pass | pass | R2 in build order | T0 |
| **G8** | a move makes p import z, which sorts after p and wasn't a dependency | z now initializes before p, no effect moved | pass | pass | pass | program domain | T0 |
| **G9** | move the last user of `pq.Array` out of p | pq isn't linked; its driver isn't registered | pass | pass | pass | package set per binary | T0 |
| **G10** | move `var v string` but leave `//go:embed` above a blank line; `var w string` follows | v empty, w holds the file | pass | pass | pass | extent, embed facts | T0 |
| **G11** | rename an unused `setup()` to `init` | runs at start | pass | pass | pass | refusal | T0 |
| **G12** | untagged field `ID` to `id`; `TestX` to `testX`; `version` set by `-X` | not serialized, not run, not stamped | pass | pass | pass | risk, residual | T0 |
| **G13** | rename `A.Done` to `Close` where `S{A; B}` has `B.Close` | ambiguous, so S stops being an `io.Closer` | pass | pass | pass | method sets | T0 |
| **G14** | move method `Close` from `U` onto `S{A}`, where A has `Close`; callers use `io.Closer(s)` | the promoted `A.Close` is shadowed | pass | pass | pass | dispatch | T3 |

For contrast: `rand.Read` moved into a file importing `math/rand` in place of `crypto/rand` type-checks, and B does catch it,
provided an external target's identity includes the import path.

### 8.2 The rest

- Reported as residual, never edited: reflection, `MethodByName`, plugins, templates, SQL and tag conventions, linkname from code that isn't loaded.
- Reported as risk: dynamic implementations, users outside the repository, hidden init dependencies (which the spec leaves unspecified [[doc]][pkginit]).
- Refused or a gap: C, assembly, cgo at `resolve`, unlisted tags and future platforms.
- Not preserved, to document: stack traces, `runtime.Caller`, profiles.

## 9. Docs

- A doc is the comment group ending on the line before the declaration, spec or field [[doc]][ast]. Group and spec docs are separate blocks; a field's only doc may be its trailing comment.
- The package doc, build lines and license headers are not the first node's doc.
- Directives (`//(line |extern |export |[a-z0-9]+:[a-z0-9])`) are not doc and gofmt puts them last [[doc]][comment]. `placeDoc` leaves them in place.
- References: `[Name]`, `[T.M]`, `[pkg.Name]`, `[path/pkg.Name]`; `[Text]: url` defines a link; indented blocks are code [[doc]][comment]. `go/doc/comment` parses them.
- A move across packages changes what `[Name]` means, so doc links are occurrences and get requalified. Leading-name prose and `Example` names [[doc]][testfunc] are residuals.
- `// @file` at column 0 is an ordinary Go comment, so F21 applies.

## 10. Formatting and tokens

- **Significant:** all tokens, comments, and semicolons, including inserted ones. A line end after an identifier, literal,
  `return`, `break`, `continue`, `fallthrough`, `++`, `--`, `)`, `]` or `}` is a semicolon [[doc]][semis].
- **Formatting:** other whitespace; inserted and written `;` are one key; `;` before `)` or `}` is dropped. Commas are kept. A comment containing a newline acts as a newline [[doc]][comments].
- Offsets: Go counts bytes; the helper converts to UTF-16. Use positions unadjusted by `//line`. `ast.Comment.End()` is
  `Slash + len(Text)` and `Text` has CRs stripped, so it is wrong for CRLF block comments [[doc]][ast] [[doc]][scanner]:
  take extents from the source.
- CRs are discarded from raw string values [[doc]][strings]. Leading whitespace is not.
- Invalid UTF-8, NUL, a BOM after offset 0: scanner errors, so a problem line [[doc]][scanner].

**gofmt.** Columns are aligned over neighbouring lines [[doc]][gofmt], so a rename in a struct, a const group or before trailing comments
leaves the file unformatted, and `gofmt -l` is a common CI gate.

- If and only if a file was gofmt-clean before, format it after. The result may differ only in whitespace between tokens, and import order.
- gofmt's output changed in 1.27 [[doc]][127]: use the toolchain the project uses, which a locally built engine does.

**Marker collision.** `TypeParamDecl = IdentifierList TypeConstraint` [[doc]][tparams], and since 1.27 also on methods.
v1's two regexes, run in Node 24 on valid Go (**[run]**, §15.1):

| Valid Go | v1 sees |
|---|---|
| `func G[was any]()`, `func (l L) M[was io.Reader]()`, `type B[was A] struct{}` | renames from `any`, `io.Reader`, `A` |
| `type T[was comparable,] int`, `func G[was []int]()` | renames from `comparable,` and from `[` |
| `func F[was, x any]()`, `cache[was]`, `(l List[was])` | `malformed-was` |

So on func, method and type names a marker can parse as real code. Detection at render time (A13) is required and must include the malformed pattern.
A blanked marker leaves `F   (`, which parses: spaces are insignificant.

**`…`** (U+2026) is neither letter nor operator, so it is illegal outside strings and comments [[doc]][chars]. The scanner
reports it and continues, so it can supply opaque spans [[doc]][scanner].

- Stand-in: a space in `{…}` bodies and literals, `struct{…}`, `interface{…}`, `f(…)`, and for skipped statements on their own line (T4);
  `0` where an operand is required (after `=`, `:=`, `:`, `,`, `return`, an operator).
- Never elide an array length (`[…]T`: a space makes a slice), a type, or a function's braces (a bodyless func is different).

## 11. Beyond the top level

| Tier | In Go | What breaks | Design now so it stays possible |
|---|---|---|---|
| **T1** static containers | Go has none inside a package except the syntactic groups. Nested packages are directories. | group position is meaning; keyword and indentation change | show specs as children from v1; destination may be a group (B1); depth ≠ scope (B2); B4 |
| **T2** without receiver | no static methods. The nearest is a method that ignores its receiver, to a function | it leaves the method set, so G4/G5; `x.M()` evaluates x; method values capture the receiver at evaluation | treat as T3, offer no cheap version |
| **T3** with receiver | method to another type, or method and func conversions | receiver and call sites; value or pointer copy; nil receivers; promotion and depth; method set; unexported fields across packages; generic receivers | owner paths, relations, selection path in occurrences; transfers with inner edits |
| **T4** locals | closures, local types, consts and vars. No local named funcs | capture by reference; `:=` scope; loop version; `recover` works only called directly by the deferred func [[doc]][panics]; two local types of one name collide when lifted | helper keeps bodies and scopes (`Info.Scopes`); T4 stand-ins |
| **T5** creation | extract, inline | `return`, `defer`, named results, evaluation order | separate design. x/tools' inliner is internal |

Two corrections to 08: in Go, B5 and B6 are **T0** needs (methods are top-level, satisfaction breaks on renames and package
moves), and T1 moves are T0 in meaning, because group members are package-level.

Tool choice by tier: go/ast and go/types keep bodies, scopes, selections and method sets, so T1–T4 stay open. A signature-only
load (`IgnoreFuncBodies`, or export data) would foreclose T3 and T4 and is not used for project packages.

## 12. What exists to build on

### 12.1 Source syntax

- **Pick: `go/parser`, `go/scanner`, `go/ast`, `go/build/constraint`** (BSD-3, 1.27.5, under Go 1 compatibility [[doc]][compat]). They give generic methods and the
  language's own type-parameter-or-array rule [[doc]][parser], inserted semicolons and a tolerant lexer [[doc]][scanner], doc attachment, directives, generated-file
  and file-version detection [[doc]][ast], and constraint matching over injected files [[doc]][gobuild]. The cost is compiling them.
- **tree-sitter-go loses** (MIT, 0.25.0 of 2025-08-29): `method_declaration` has **no type parameters**, on master too, so it can't parse Go 1.27 [[doc]][tsgo].
  It has no token stream with semicolons and no doc or directive logic. There is no runner-up that is correct for current Go.

### 12.2 Distribution

| Option | No Go for reading | Same output everywhere | Cost | Verdict |
|---|---|---|---|---|
| `GOOS=js GOARCH=wasm`, started once as a worker | yes | yes: one pinned artifact | glue tied to that Go version; `syscall/js` is experimental, harmless when pinned [[doc]][sysjs] | **pick, frontend** |
| `wasip1` under `node:wasi` | yes | yes | experimental in Node 24 and warns (**[run]**); "do not rely on it to run untrusted code" [[doc]][nodewasi] | runner-up |
| binaries as optional packages | yes | if built reproducibly | six packages, breaks with `--no-optional` and copied node_modules [[doc]][esbuild] | runner-up, engine |
| build with the user's toolchain | **no** | no | first-run build, no network with vendored deps | **pick, engine only** |
| GopherJS, TinyGo | yes | yes | GopherJS is at Go 1.21 [[doc]][gopherjs]; TinyGo 0.45.0 is another compiler to qualify [[doc]][tinygo] | out; TinyGo as a size experiment |
| `go/types` in wasm, `go list` from Node | yes | yes | single-threaded, memory, and a bundled checker older than the user's GOROOT can't check it | fallback |

Why the engine is not simply the prebuilt artifact: go/types rejects packages newer than the Go it was built with
("package requires newer Go version") [[doc]][checkgo], and GOROOT source uses that newer language. A local build always
matches. It costs a first-apply delay and a cache in the user's cache directory, built outside the project with
`GOWORK=off GOPROXY=off GOTOOLCHAIN=local CGO_ENABLED=0 -mod=vendor`, keyed by helper hash and toolchain.

A frontend older than the code reports problem lines for new syntax (1.28's elided literal types). husk must release with each Go major.

### 12.3 Semantics and artifacts

| Candidate | Can do | Can't, or costs | License, latest, API | Verdict |
|---|---|---|---|---|
| `go list` | packages, variants, modules, embeds, ignored files, overlays including deletion [[doc]][gocmd] | overlays can't replace module-cache files; needs toolchain | toolchain, documented JSON | **pick, discovery** |
| `go/types` | defs, uses, selections, instances, scopes, constants, InitOrder, per-file versions [[doc]][info] | no implicit conversions (open issue) [[doc]][70638]; no cgo at `resolve` | BSD-3, 1.27.5, Go 1 | **pick** |
| `go/packages` | the same, convenient, with overlays | driver from PATH; `-compiled` builds; **an overlay can't express deletion** (`map[path][]byte` becomes files) [[doc]][invoke]; documented load-mode bugs [[doc]][pkgs] | BSD-3, v0.54.0 of 2026-12-09, v0 | runner-up; its ID and variant logic is the model |
| export data | speed | requires a build | | later, for dependencies at `execute` |
| `refactor/satisfy` | statically required satisfaction | well-typed input, may panic, not dynamic [[doc]][satisfy] | BSD-3, v0 but used by gopls | **pick, pinned** |
| `refactor/rename` | | "has not worked properly since modules, and should be deleted" [[doc]][oldrename] | | out, gomvpkg's library too |
| `go/types/objectpath`, `typeutil` | stable keys, method set cache | | BSD-3, v0 | pick |
| `x/tools/internal/refactor`, gopls as a library | what we want | **not importable**: `internal` [[doc]][toolsrc] [[doc]][gopls-go] | | out |
| gopls CLI | rename, move_decl, references | "experimental… not… officially supported"; move_decl always writes to disk [[doc]][gcli] [[doc]][g25] | BSD-3, v0.25.0 of 2026-12-11 | out |
| gopls LSP | rename with edits returned, overlays by didOpen | one request at a time, no batch; one build per file [[doc]][gworkspace]; needs `-compiled` style loads; move needs a dialog extension [[doc]][g25] | LSP | oracle only |
| gopls MCP | `go_rename_symbol` returns a diff | no move tool; experimental; same engine [[doc]][gmcp] | as gopls | out |
| `x/mod/modfile` | parse and edit go.mod and go.work with comments [[doc]][modfile] [[doc]][modwork] | | BSD-3, v0.44.0 of 2026-12-09 | **pick** |
| `go mod edit`; `tidy`, `vendor` | the same by CLI; write go.sum and vendor | processes, writes, network | | runner-up; tidy and vendor are never run |
| `go/format`; `go/doc/comment` | gofmt as a library; doc links | whole file [[doc]][format]; needs a lookup | BSD-3, stdlib | **pick** |
| assembly, C | no Go library resolves them | | | name scan and refuse |

### 12.4 gopls v0.25.0, by its source

`move_decl.go` and `rename.go` were read, not run [[doc]][movedecl] [[doc]][grename]. Worth copying: the rename conflict classes and the cycle and
internal checks. Why not to build on it:

| Observation in the source | Consequence (derived) |
|---|---|
| only groups using `iota` are coupled (`usesIota`) | G2, silently |
| extent starts at `n.Doc` (`astutil.DocComment`) | G10, when a blank line follows the directive |
| imports to add come from identifier uses (`findImportChanges`) | a moved `go:embed` string loses `_ "embed"` |
| across packages, dependencies move "even if other code in the source package still uses them" [[doc]][g25] | edits nobody asked for |
| one `srcPkg` from one build; no initialization analysis | G6; G7–G9 |
| `TODO: block moves that would separate an interface type from its methods' implementations` | G4 |
| concrete method rename checks only existing static coupling; dot imports are a TODO | G5; not handled |

## 13. Test oracles

- **Parser** (parse): round trip over GOROOT/src and parser testdata.
- **Checker** (resolve): go/types per context before and after; `gofmt -l` unchanged.
- **Compiler** (execute): `go build ./...` and `go test -c -vet=off` per context. It finds linkname, embed and layout errors that types don't.
- **Behaviour** (execute): `go test -count=1 -shuffle=off -json ./...` before and after; fixtures where every var and init records itself, compared with the predicted sequence.
- **Differential:** gopls LSP rename on single renames. Edits are equal or explained.
- **Corpus:** x/tools, x/sys (contexts, asm, linkname, cgo), cobra, hugo (embed, reflection), a go.work repository.
- **The monkey must generate:** implicit-repetition groups, unkeyed literals, per-file versions, unexported-method assertions, same-named methods, platform variants.

## 14. Mapping onto the contract

### 14.1 Mapping

- `Backend` id `go`, a family of one, `lineComment: "//"`. `fingerprint` = wasm hash and options, never the toolchain.
- Nodes: §2. Category: funcs callable, types type, vars, consts and fields value, groups namespace, `init` statement. Spaces: `package` and `member`.
  `owner` = receiver base. `visibility` is absent. `nameIsApi` is false.
- `wiring` lines: package, constraint, implied platform, cgo.
- Project = module or workspace; context = §5's tuple. External target id = import path and object path.
- derive: variants, methods with their type, interface coupling, embedded fields. relocate: imports, qualifiers. The visibility phase is empty.
- Order: no `needs`; effects per §6; `loads` between packages; `cycles: "error"`. One `BuildSystem` adapter, over modfile.
- Support (B7): L0; L1 for all declarations; L2 move and reorder at T0, groups at T1; nothing at T2–T5.

### 14.2 Changes demanded

| # | Change | Case that forces it | |
|---|---|---|---|
| 1 | Matching keys include the owner, compared modulo renames in the batch, at depth 0 too. `[was T.M]` (B5) | two types with `String` in one cut and paste; renaming T must not "delete" `T.M` | **blocking** |
| 2 | An open list of checks, and session **relations**: satisfies, method set, positional field use (B6) | G1, G4, G5, G13 | **blocking, from L1** |
| 3 | **Facts per node** that the core holds invariant unless an intent explains them: contexts, language version, constant value, bound artifacts | G2, G3, G6, G10. B skips an occurrence that is absent from a context | **blocking** |
| 4 | `OrderFacts` per context. Effect domain a program; `loads` gives reachability per root, and a loss is reported | G7, G8, G9. Today effects carry no context, and a removed effect from an import has no R-rule | **blocking** |
| 5 | A whitespace-only `format` change, checked by the core against the token stream | every rename in an aligned block fails `gofmt -l`. Conservation refuses the repair | **blocking, from L1** |
| 6 | Redefine `resolve`: no project code; the language's toolchain may run and write its caches and temporary overlays. Helpers may be built | `go list` is a subprocess; 06a says a backend reads only the snapshot and `resolve` executes nothing | **blocking** |
| 7 | Frame spans left out of a shell; transfers with keyword `lead` and token-aware dedent; a container destination (B1, B2, B4) | `Y = 7` in a group equals `const Y = 7` outside it | **blocking for spec moves**, D-Go4 |
| 8 | Reorder permission is also a parent property, and relocate can be refused for the neighbours it would change | G2: the node that changes is `Z`, the one that moves is `Y` | **blocking** (expressible as refusals until 3) |
| 9 | Collision detection uses the malformed pattern too; the affected item says how to edit it | §10: valid generics are valid markers | **blocking, small** |
| 10 | Occurrences and respells may lie inside comments | doc links, linkname | nice to have |
| 11 | One binding in many files for wiring names, and directory intents | package rename | nice to have |
| 12 | A create can take choices from the user (package name, constraint) | new directory `go-utils` | nice to have |
| 13 | State that visibility may be part of the name | `fetch` to `Fetch` must be one op | nice to have |
| 14 | Several targets and zero-width occurrences are normal | embedded field is definition and use; type switch; unkeyed literals | nice to have |
| 15 | Coverage gaps can be scoped to a name | one `//go:build ignore` file would block every op | nice to have |

Challenges to the draft: 06 §9.4's Go column is wrong about the domain; §9's "three checks judge every backend" doesn't hold
for Go at T0 (§8.1), so correctness would stay in backend refusals unless 2, 3 and 4 are accepted; 07 §5's "gopls has extract
to new file" is outdated, it now has cross-package move.

## 15. Evidence

### 15.1 Experiments

| What | Version | Result |
|---|---|---|
| marker collision: `/^\[\s*was\s+([^\]\s]+)\s*\]/` and `/^\[\s*was\b/` from `src/outline/prepass.ts`, run with `.test` and `.exec` on the text from `[` of each case in §10 | Node 24.22.2 | the table in §10 |
| `import("node:wasi")` | Node 24.22.2 | prints ExperimentalWarning. Nothing in Go was run |

### 15.2 Sources

Read as single pages and source files on 2026-12-17; each [doc] tag links to one of the references at the end. Pins: Go `go1.27.5`; x/tools
`840f0b128bba02bc898c33841327542134e2b421` (v0.54.0); gopls `ec8b6616d10668273a33b0ebd2a529832a179b65` (v0.25.0); x/mod `v0.44.0`.
Versions and dates: proxy.golang.org, go.dev/dl, GitHub release pages.

### 15.3 Not verified

- Every (derived) claim, all of §8.1, all consequences in §12.4, every stand-in.
- That `go list` without `-compiled`/`-export` starts no subprocess at all (only the absence of build actions was read); `go env`/GOENV handling; GOEXPERIMENT; Bazel drivers.
- Wasm size and speed against 06 §7's bar; engine speed, memory and build time; context counts in real repositories; cost and noise of the satisfaction comparison.
- `Info.InitOrder` equal to gc's order, and gc accepting all that go/types accepts: they are separate implementations.
- Windows, case-insensitive file systems, symlinked packages (a known gopls problem in Kubernetes [[doc]][grename]). tree-sitter's grammar was read, not run.

### 15.4 Spikes, in order, once a toolchain exists

| # | Spike | Expected | Falsified if, and then |
|---|---|---|---|
| 1 | compile parser, scanner and constraint to js/wasm; start in Node 22; parse 268 and then 5,000 files | < 10 MB, < 0.5 s for 268 files | slower or larger: prebuilt binaries for the frontend, revisit Q13 |
| 2 | round-trip render and parse over GOROOT/src and parser testdata, with markers on every func, method and type name, CRLF and non-ASCII too | 100%, exact offsets | any silent difference: change the stand-in or marker rules |
| 3 | trust probe: hostile modules (toolchain line, cgo, pkg-config, driver on PATH, missing dependency, tool) under §5's command with process and network tracing | only `go` and its bundled tools run; no network; no file written in the repository | any project-chosen process: discovery is `execute`, or must use go/build only |
| 4 | build the engine from vendored source with 1.26 and 1.27, empty module cache, no network | works, < 30 s | fails: prebuilt engine |
| 5 | `go list` + go/types from source against `packages.Load` and gc on GOROOT, x/tools, x/sys | equal errors and bindings with cgo off | differences outside cgo: use go/packages, and L2 needs `execute` |
| 6 | overlays: delete, create directory, move a package, without touching disk | `go list` reports the new layout | not: snapshots need a shadow tree |
| 7 | run G1–G13, compile and print | each compiles and changes behaviour | one doesn't: drop that rule, or simplify |
| 8 | G3 with gc, `go.mod` at 1.22 and the file at 1.21 | prints the pre-1.22 result | per-iteration result: drop `go/language-version` for loops |
| 9 | init traces: cgo file named `a.go`, tests, new import edge, file rename | §6's sequences | different: take order from a build, so R2 needs `execute` |
| 10 | count distinct contexts on x/sys, hugo, Kubernetes; time a full load | ≤ 16 per module outside x/sys; a rename < 10 s on 100k lines | not: configured contexts only, export data at `execute` |
| 11 | satisfaction diff on 500 random method renames | no unexplained behaviour change; noise on < 5% | noisy: limit to a catalogue plus static pairs |
| 12 | format-after on gofmt-clean corpus files | only whitespace and import order differ | other tokens change: report, don't format |
| 13 | binding check through transfers across test variants and contexts | no false positives on 1,000 random moves | false positives: occurrence identity needs redesign |
| 14 | gopls move_decl on G2 and G10 | reproduces §12.4 | it doesn't: reconsider gopls as an engine for single moves |

### 15.5 Re-checked in a second pass

Each item was fetched again from the pinned source and read independently of the research pass above.

| Claim | Result |
|---|---|
| A build line can lower a file's language version to 1.21 (G3) | confirmed in `check.go` `initFiles`, by reading |
| gopls move-declaration only ties constants together in `iota` groups (§12.4, G2) | confirmed in `move_decl.go`: `usesIota` is the only grouping, and specs are cut one by one. The resulting value change is still unexecuted |
| `go/packages` runs a `gopackagesdriver` found on PATH | confirmed in `external.go` |
| `go list -compiled` and `-export` run the builder | confirmed in `list.go` |
| tree-sitter-go can't express generic methods | confirmed in `grammar.js` `method_declaration` |
| Valid Go matches husk's marker pattern | confirmed by running the pattern |
| Cited URLs resolve | all 54 distinct URLs returned 200 |

Not re-checked: everything else, including the G-predictions as a whole.

[decls]: https://go.dev/ref/spec#Declarations_and_scope
[blocks]: https://go.dev/ref/spec#Blocks
[universe]: https://go.dev/ref/spec#Predeclared_identifiers
[exported]: https://go.dev/ref/spec#Exported_identifiers
[unique]: https://go.dev/ref/spec#Uniqueness_of_identifiers
[identity]: https://go.dev/ref/spec#Type_identity
[msets]: https://go.dev/ref/spec#Method_sets
[impl]: https://go.dev/ref/spec#Implementing_an_interface
[struct]: https://go.dev/ref/spec#Struct_types
[selectors]: https://go.dev/ref/spec#Selectors
[const]: https://go.dev/ref/spec#Constant_declarations
[iota]: https://go.dev/ref/spec#Iota
[funcs]: https://go.dev/ref/spec#Function_declarations
[methods]: https://go.dev/ref/spec#Method_declarations
[tparams]: https://go.dev/ref/spec#Type_parameter_declarations
[literals]: https://go.dev/ref/spec#Composite_literals
[imports]: https://go.dev/ref/spec#Import_declarations
[pkginit]: https://go.dev/ref/spec#Package_initialization
[proginit]: https://go.dev/ref/spec#Program_initialization
[panics]: https://go.dev/ref/spec#Handling_panics
[semis]: https://go.dev/ref/spec#Semicolons
[comments]: https://go.dev/ref/spec#Comments
[chars]: https://go.dev/ref/spec#Tokens
[strings]: https://go.dev/ref/spec#String_literals
[versions]: https://go.dev/ref/spec#Language_versions
[rel]: https://go.dev/doc/devel/release#policy
[compat]: https://go.dev/doc/go1compat
[121]: https://go.dev/doc/go1.21#language
[126]: https://go.dev/doc/go1.26#language
[127]: https://go.dev/doc/go1.27
[128]: https://tip.golang.org/doc/go1.28
[toolchain]: https://go.dev/doc/toolchain
[comment]: https://go.dev/doc/comment
[gocmd]: https://pkg.go.dev/cmd/go#hdr-Compile_packages_and_dependencies
[gofmt]: https://pkg.go.dev/cmd/gofmt
[generate]: https://pkg.go.dev/cmd/go#hdr-Generate_Go_files_by_processing_source
[buildc]: https://pkg.go.dev/cmd/go#hdr-Build_constraints
[patterns]: https://pkg.go.dev/cmd/go#hdr-File_system_patterns
[names]: https://pkg.go.dev/cmd/go#hdr-Package_names
[internal]: https://pkg.go.dev/cmd/go#hdr-Internal_packages
[testcmd]: https://pkg.go.dev/cmd/go#hdr-Test_packages
[testfunc]: https://pkg.go.dev/cmd/go#hdr-Testing_functions
[goauth]: https://pkg.go.dev/cmd/go#hdr-GOAUTH_environment_variable
[compile]: https://pkg.go.dev/cmd/compile#hdr-Compiler_Directives
[link]: https://pkg.go.dev/cmd/link
[cgo]: https://pkg.go.dev/cmd/cgo
[embed]: https://pkg.go.dev/embed#hdr-Directives
[json]: https://pkg.go.dev/encoding/json#Marshal
[tmpl]: https://pkg.go.dev/text/template#hdr-Arguments
[sysjs]: https://pkg.go.dev/syscall/js
[major]: https://go.dev/ref/mod#major-version-suffixes
[mod-tool]: https://go.dev/ref/mod#go-mod-file-tool
[mod-ignore]: https://go.dev/ref/mod#go-mod-file-ignore
[updates]: https://go.dev/ref/mod#go-mod-file-updates
[work]: https://go.dev/ref/mod#go-work-file
[vendor]: https://go.dev/ref/mod#vendoring
[build-cmds]: https://go.dev/ref/mod#resolve-pkg-mod
[parser]: https://github.com/golang/go/blob/go1.27.5/src/go/parser/parser.go
[scanner]: https://github.com/golang/go/blob/go1.27.5/src/go/scanner/scanner.go
[ast]: https://github.com/golang/go/blob/go1.27.5/src/go/ast/ast.go
[format]: https://github.com/golang/go/blob/go1.27.5/src/go/format/format.go
[types]: https://github.com/golang/go/blob/go1.27.5/src/go/types/api.go#L138-L145
[info]: https://github.com/golang/go/blob/go1.27.5/src/go/types/api.go#L198
[checkgo]: https://github.com/golang/go/blob/go1.27.5/src/go/types/check.go#L317-L355
[gobuild]: https://github.com/golang/go/blob/go1.27.5/src/go/build/build.go#L1980
[godebug]: https://github.com/golang/go/blob/go1.27.5/src/cmd/go/internal/load/godebug.go
[list]: https://github.com/golang/go/blob/go1.27.5/src/cmd/go/internal/list/list.go#L720-L747
[exec]: https://github.com/golang/go/blob/go1.27.5/src/cmd/go/internal/work/exec.go#L783-L826
[testload]: https://github.com/golang/go/blob/go1.27.5/src/cmd/go/internal/load/test.go#L213-L215
[fmt]: https://github.com/golang/go/blob/go1.27.5/src/fmt/print.go#L625-L660
[json2]: https://github.com/golang/go/blob/go1.27.5/src/encoding/json/v2_encode.go
[pkgs]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/go/packages/packages.go
[golist]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/go/packages/golist.go#L873-L908
[driver]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/go/packages/external.go#L88-L106
[invoke]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/internal/gocommand/invoke.go
[satisfy]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/refactor/satisfy/find.go
[oldrename]: https://github.com/golang/tools/blob/840f0b128bba02bc898c33841327542134e2b421/refactor/rename/rename.go
[toolsrc]: https://github.com/golang/tools/tree/840f0b128bba02bc898c33841327542134e2b421/internal/refactor
[modfile]: https://github.com/golang/mod/blob/v0.44.0/modfile/rule.go
[modwork]: https://github.com/golang/mod/blob/v0.44.0/modfile/work.go
[movedecl]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/internal/golang/move_decl.go
[grename]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/internal/golang/rename.go
[gopls-go]: https://github.com/golang/tools/tree/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/internal
[g25]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/doc/release/v0.25.0.md
[gcli]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/doc/command-line.md
[gmcp]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/internal/mcp/mcp.go
[gworkspace]: https://github.com/golang/tools/blob/ec8b6616d10668273a33b0ebd2a529832a179b65/gopls/doc/workspace.md
[70638]: https://github.com/golang/go/issues/70638
[tsgo]: https://github.com/tree-sitter/tree-sitter-go/blob/master/grammar.js
[nodewasi]: https://nodejs.org/docs/latest-v24.x/api/wasi.html
[esbuild]: https://esbuild.github.io/getting-started/
[gopherjs]: https://github.com/gopherjs/gopherjs/releases
[tinygo]: https://github.com/tinygo-org/tinygo/releases
