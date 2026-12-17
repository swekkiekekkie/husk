# Python backend design

Status: **research draft, not reviewed.**

Tags: **[run]** executed on 2026-12-17 (§15.1), **[doc]** read that day in a primary source (§15.2; `[doc Dn]` points into it), **[mem]** from memory. Rules without a tag are design proposals. Tn is the tier (08) from which a rule matters. Every rule in §3–§10 matters from T0 unless it names another tier, and keeps applying above it.

## Summary

- **Frontend:** Pyright's tokenizer and parser (MIT, TypeScript) for structure and tokens, **paired with Ruff's parser (WASM) as the validator**: no toolchain, UTF-16 offsets, indent tokens. Pyright alone failed its gate on strictness (§15.4). Alternative: Ruff alone, with our own JSON shim. tree-sitter-python is **disqualified by measurement**: it accepts outlines with broken indentation.
- **Engine:** Pyright's program, binder and evaluator from the same pin, in process, with a host that can't spawn Python. husk computes renames from the occurrence index; it does not use any tool's rename. **Spike P0 was run (§15.4): the engine passes at exactly the accuracy bar, misses the speed bar, and executes nothing.** Runner-up, measured here: Pyrefly 1.5.3 SCIP index over an isolated shadow tree.
- **Build manifests:** read as data. TOML string values are edited at parser spans; everything programmatic is refused.
- **Feasible:** L0 fully. L1 for module-level names; members and parameters are risk-gated. L2 at T0, with the refusals in §7. T1 and a narrow T2 stay possible. T3 is not safely feasible on untyped code.
- **Hardest problems:**
  1. **The three checks are not enough.** Of 26 refactors built to change behaviour silently, 23 pass bindings, conservation and the type checker [run].
  2. **No analyzer's rename is safe.** The best of five configurations broke 23 of 82 adversarial renames, 7 silently [run]. Given the 26 bad results of one of them, 06 §9.1 passes 12, including all six silent ones [run].
  3. **A module is state, not just a namespace:** rebinding, patching, `__name__`, import side effects. A moved body means something else in another module.
  4. **Order is API** in dataclasses, enums and NamedTuples, and reordering them trips no check.
  5. **Analyzers execute repository code.** Pyrefly, Rope and Jedi all did [run].
- **Decisions for the owner:**
  - **P-Q1** Vendor a pinned Pyright source build, an internal API, as D9 does for TypeScript?
  - **P-Q2** Syntax 3.8 to 3.15 and `.pyi` are in; Python 2, notebooks and Cython are out?
  - **P-Q3** Preserve the import form, and never leave compatibility re-exports?
  - **P-Q4** Member renames with unproven same-name uses need acceptance per op, listing the sites?
  - **P-Q5** Reordering members whose order is API: an error, or an acceptable risk? (Proposed: error.)
  - **P-Q6** Visibility ops are unsupported at first: a leading `_` is a rename, and `__all__` is husk-managed wiring?

## 1. Scope

| Item | Decision |
|---|---|
| Files | `.py`, `.pyi`. `.pyw` by configuration. |
| Syntax | union of 3.8–3.15. 3.15 was released 2026-10-09 with `lazy import` (PEP 810) and PEP 798 [doc D1]. 3.16 adds `??` (PEP 824) [doc D2], so the pin moves yearly. |
| Target version | from `requires-python`, then tool configs, then `.python-version`. It selects semantics, never what parses. Both ends of the range are contexts. |
| Helper version | none: nothing runs in the user's Python. CPython 3.14 rejects valid 3.15 code [run], so a helper on the user's interpreter makes output machine-dependent and fails Q13. |
| Excluded | Python 2; `.ipynb` (JSON cells with IPython magics and outputs [doc D3]); Cython; marimo; templated Python; generated files. Excluded files that can import project code are coverage gaps, scanned for residuals. |
| Environments | venvs, `site-packages`, `.tox`, `.nox`: dependency locations, never edited. |
| Encoding | BOM and PEP 263 cookie honoured and preserved. A file whose cookie can't be decoded is read-only. A move into a file whose encoding can't represent the text is refused. |

## 2. Declarations
| Source | Node | Binds | `allows` at T0 | From |
|---|---|---|---|---|
| `def`, `async def`, `class` at module level | callable or type, decorators included; class children recursive | name | rename, move, reorder, doc | T0 |
| `x = …`, `x: T = …`, `x: T`, `type X[T] = …` | value or alias | 0..n names (tuple targets, `a = b = 1`) | rename per binding; move and reorder per statement | T0 |
| `x += …`, `del x`, `x.attr = …`, bare expression | pinned statement; a write is a fact about x | none new | none | T0 |
| `if`/`try`/`with`/`for`/`match` at module level | container, children nested | children bind in the module | children: rename, doc; moving them is T1 | T0 |
| import, `__all__` | wiring; names in `__all__` are occurrences | | none | T0 |
| class method, attribute, field, enum member | child | member | rename, doc; reorder per §6.3 | T0; move T2/T3 |
| nested class | child type, recursive | member | rename, doc | T1 |
| `self.x = …` in any method | no node; a declaration in the occurrence index | member | none | T0 index, T3 node |
| local def, lambda, comprehension | not shown | | | T4 |

- **A binding is (scope, normalized name).** Conditional defs, redefinitions, overload groups, property accessors and a `.pyi` twin are several declarations of one binding. Tools that treat them apart renamed half (D03, A14, I16) [run].
  Overload groups, properties with accessors and `singledispatch` bases are one node with several signatures. Other duplicates are separate nodes: rename renames all, moving or reordering one is refused (`python/split-binding`).
- **One space per scope:** a function, class, variable, import and submodule of the same name collide [doc D4]. **`owner` is never needed:** members are written inside their class, and `C.m = f` is a statement.
- **Duplicates are normal:** 1.0% of stdlib classes repeat a member, 25.4% of stdlib modules bind a def, class or import inside a top-level `if` or `try` [run].
- **Extent:** from the first `@` (CPython's `lineno` is neither that nor, for a parenthesized decorator, its line [run]) through the last body token, plus following comments indented deeper than the header, attribute docstrings, and attached comments above. tree-sitter and `ast` end 250 of 20,900 stdlib defs differently, all at comments [run].
- **Shared lines** (`a = 1; b = 2`, `class C: x = 1`): rename and doc only (`python/shared-line`).

## 3. Names

### 3.1 Scoping

| Rule | Consequence | From |
|---|---|---|
| Scopes: builtins, module, class, function, annotation, comprehension. A class body doesn't enclose its methods, comprehensions or nested classes; annotation scopes do see it [run] [doc D5] | a name that works in a class body fails one level in; `list` in `-> list` can be a method | T0 rename, T1 move |
| A class body reads the global until the local is bound (L11) [run] | reorder can rebind a read | T0 |
| `global` and `nonlocal` make other scopes writers; free variables capture cells [run] | the statement itself is edited on rename: Pyrefly didn't (L05–L07) [run] | T0; captures T4 |
| Identifiers are NFKC-normalized: `ﬁle` is `file` [run] | compare normalized, edit by original span | T0 |
| `__x` in a class is `_C__x`, also for globals, imports, attributes [doc D6] [run] | renaming a class changes its body's meaning; `A` and `_A` share private names [run] | T0 |
| walrus in a comprehension binds outside, `match` captures bind, `except … as e` unbinds | more writers | T0, T4 |
| `exec`, `eval`, `globals()`, `setattr`, module `__getattr__` | bindings no analyzer sees | T0 |

### 3.2 Which names are API

| Name | API because | husk (all from T0) |
|---|---|---|
| module-level name | importable, whatever its spelling | occurrences, artifacts, residuals |
| parameter, unless positional-only or `*args`/`**kwargs`; lambdas too | callers write it | `nameIsApi: true`. With `**kwargs` an old keyword is still accepted (K03: silent [run]) |
| dataclass, NamedTuple, TypedDict, pydantic, attrs field | keyword, key, serialized name | keywords edited; keys and formats residual |
| overriding or implementing method | dispatch by spelling | `derive` the family, §7.2 |
| dunder, `_sunder_`, `Meta`, `pytest_*`, `test*`, fixtures | protocol, or requested by parameter name [doc D7] | refused or risk (`python/special-name`, `python/fixture-name`) |
| `__name__` and `__qualname__` of anything | registries, tables, CLI names, pickles | residual; risk for frameworks of §4.5 |

### 3.3 What "public" means

- With a static `__all__`: exactly its contents, for `import *` and type checkers [doc D8, D9].
- Without: no leading underscore. At run time that **includes imported names**. Type checkers treat imports as private unless written `X as X` or `from Y import *` [doc D8].
- So an import husk adds to a module without `__all__` leaks to its star importers (S21: it replaced another `fmt` [run]). New wiring in a star-imported module checks every star importer.
- `__all__` is static if built from literals with `=`, `+=`, `.extend`, `.append`, `.remove` or another module's `__all__` [doc D9]. Else `python/dynamic-all`. It is present in 35.2% of stdlib modules, 2.2% in the applications [run].

## 4. Coupling

### 4.1 From path to module name

- A module is (root, dotted path). The root comes from outside the file: script directory, `PYTHONPATH`, installation, `.pth`, pytest [doc D4, D7].
- **Root discovery,** first hit wins, disagreement is reported: (1) husk's `roots`; (2) checker and pytest path settings, read as data; (3) build backend: setuptools `where`, Hatch `sources`, Poetry `from`, uv `module-root`; (4) `src/`, then the project root.
- Two names for a file, or two files for a name in one context: `python/ambiguous-module`. With two monorepo roots in one Pyrefly config `app.core` meant one of them; one config per root was correct [run].
- **Namespace packages** have no `__init__.py` and may have portions in several roots [doc D4]. husk never adds one to an existing directory (S22) [run]. A new directory mirrors its parent: an empty `__init__.py` under a regular package, none under a namespace.
- A new module may not equal a stdlib or installed top-level module (S23 [run]) or a name bound in the package's `__init__` (S14: `debug = False` became a truthy module [run]): `python/module-shadow`. Also refused: non-identifiers, keywords, case-only differences.
- `import a.b.c` runs `a`, `a.b`, `a.b.c` and binds each on its parent [doc D4]. Load edges include parents.

### 4.2 Import forms

| Form | Load | Afterwards | When the target moves |
|---|---|---|---|
| `import a.b`, `import a.b as m` | now | the module, `.f` looked up at each use | new module import; each use stays qualified |
| `from a import b`, `from .x import f` | now | a **copy** of the attribute, or the submodule | same form, alias and place; relative stays relative within the top package |
| `from a import *` | now | public names copied | never added; §3.3 |
| `lazy import`, `lazy from`, `__lazy_modules__` | first use [doc D1] | proxy until then | `lazy` is kept (illegal in functions, classes, `try`); the list's strings follow path renames |
| in a function | each call | | stays there; often a deliberate cycle break |
| `if TYPE_CHECKING:` | never | names absent at run time | stays type-only |
| in `try`/`except ImportError` | now, failure swallowed | fallback | stays guarded. A cycle here silently selects the fallback (S16) [run] |
| `importlib.import_module("a.b")`, `__import__` | at the call | | residual; relative form: `python/ambient-context` |

26.7% of stdlib imports and 7.4% in the applications are not plain top-level statements [run]. Imports can't be "a block at the top".

### 4.3 Import form decides patchability

- `from a import f` snapshots; `a.f` sees rebinding and patching. `mock.patch` must target where the name is looked up [doc D10].
- **Never change the form of an existing reference.** v1's "namespace import becomes direct import" is wrong here (S5 §4).
- For the moved code's own dependencies:

| Dependency | Import written in the destination |
|---|---|
| def, class or value, never rebound and never patched by name | `from S import X` |
| imported in S | the same statement, re-relativized, same guard |
| rebound: `global`, assigned twice, `S.X = …` anywhere, `setattr`/patch on `S.X` | **refuse** `python/rebindable-global` (S04: 5 became 1 [run]). An opt-in later: `import S` and respell `X` to `S.X` |
| patched as `"S.X"` in tests, looked up by the moved code | **refuse** `python/patched-lookup` (S05: `fake` became `real` [run]) |

### 4.4 Cycles
| Situation | Outcome | husk |
|---|---|---|
| all uses deferred, `import m` form; or cut by `lazy`, a local import, `TYPE_CHECKING` | works | `deferred` or `type-only` edge, no finding |
| top-level `from m import x` before m binds x | `ImportError`, or the fallback silently if inside `try` (S16) [run] | error `python/cycle-uninitialized` |
| any other new top-level cycle, also through a parent `__init__` | depends on the entry module | risk |
| importing from a script or `-m` module | runs it twice under two identities (S15) [run] | error `python/main-module` |

So severity is per cycle, not per language. v1's "import back into the source" creates a cycle whenever D already imports S.

### 4.5 Coupling that isn't an import
| Mechanism | Couples by | husk |
|---|---|---|
| entry points, scripts | `module:object` in manifests [doc D11] | edit (TOML), else refuse |
| pytest discovery | configurable file, class, function patterns [doc D7] | crossing a pattern: risk `python/test-discovery` |
| pytest fixtures, `conftest.py` | parameter name; nearest class, module, directory, plugin wins [doc D7] | rename refused (F02 silent [run]); move refused if a requester's nearest definition could change; conftest never renamed |
| Django | app label and class name give the table; migrations reference functions and bases by path for as long as they exist [doc D12] | model move or rename: error `python/framework-identity`; references from migrations block |
| settings, URLs, task names, dictConfig, uvicorn, Alembic | dotted strings | exact-match residual |
| SQLAlchemy, pydantic, FastAPI, Click, Typer | class, function, parameter, doc become table, schema, route, flag [mem] | risk when a decorator or base resolves to a listed library |
| pickle, shelve, multiprocessing | module plus qualified name [doc D13] | residual on every move and rename (S26) [run] |
| `mock.patch`, `monkeypatch.setattr` | dotted string | blocks per §4.3, else residual |
| registering decorators, `__init_subclass__`, metaclasses | running on import | effects and load reachability, §6.4 |

## 5. Project artifacts
husk executes none of these, at any trust level.

| Artifact | Read | Write | Executes code in the usual tool | When not editable |
|---|---|---|---|---|
| `pyproject.toml`: `[project]` | version range, scripts, entry points, `import-names` [doc D11] | string values | building does | `manual` |
| tool sections: setuptools, Hatch, Poetry, uv, Flit, PDM, maturin | roots, shipped set [doc D14] | string values, explicit list entries | build, plugins | `manual` |
| `setup.cfg`, `MANIFEST.in` | roots, entry points, globs | no: no format-preserving JS editor | build | `manual` with the exact lines |
| `setup.py`, build hooks | literal scan only | **never** | **yes** | refuse ops on modules it names |
| requirements, lockfiles | not at T0 | never | no | a move that needs a new dependency is refused |
| venv: `pyvenv.cfg`, dist-info | roots, installed modules | never | querying the interpreter does | `resolve` without spawning |
| `.pth`; `.start` (3.15) | path lines; `pkg.mod:callable` [doc D1] | never | **`import` lines run** [run] [doc D15] | setuptools' default hook-based editable install is a coverage gap [doc D16] |
| `.pyi`, stub packages, `py.typed` | stub wins for checkers [doc D8] | stubs, in step with source | no | stub-only change refused |
| Pyright, mypy, ty, Pyrefly, pytest configs | **as data** | path strings (TOML) | **Pyrefly's runs commands** [run] | residual |
| PEP 723 block | own context [doc D17] | never | no | |
| Bazel, Pants, Buck | presence | never | yes | L1 only, unless roots are configured |
| tox, nox, Docker, CI, shell | text | never | yes | residual for `python -m`, `pkg.mod:obj`, paths |

- A new file is checked against the shipped set. An explicit `packages` list that lacks it is `edit` or `manual`: otherwise tests pass and the wheel lacks the file.
- Monorepo: one project per manifest, one context per (roots, version, platform), edits are the union. A new import across projects without a declared dependency is refused.

## 6. Order

### 6.1 What must precede what

| User | Needed | Version |
|---|---|---|
| decorators, defaults, bases, class keywords, class bodies, top-level statements | immediately [run] | all |
| bodies of what is called while loading: functions, decorators and their results, `__init__`, `__init_subclass__`, `__set_name__` | at the call [run] | all |
| annotations | at definition until 3.13, on demand from 3.14 [doc D18] [run]; never with the future import | by context |
| annotations read while loading (`get_type_hints`, pydantic) | immediately, also on 3.14 [run] | all |
| `type X = …`, type-parameter bounds | on demand [run] | 3.12+ |
| names in `__all__` | at the star import | all |

The lowest target version decides: a reorder that is safe on 3.14 can be a `NameError` on 3.13. An unresolvable callee at load time yields an `unknown` need, a risk when crossed.

### 6.2 Pinned positions

- module docstring, then `__future__` imports, then everything else [run]. A `python/header` position that nothing may cross.
- Only the first statement is a docstring. Moving anything above it turns it off (S17); moving a string statement up creates one (S18) [run]. Both pass bindings and conservation, and by inspection closure.

### 6.3 Order that is API

| Container | Why | Reorder |
|---|---|---|
| dataclass, NamedTuple, attrs, pydantic fields; Enum members; ctypes, Django, SQLAlchemy fields | positional `__init__`, comparison, serialization [doc D19]; values, aliases, iteration (S06–S08) [run]; layout, DDL [mem] | error; methods may move |
| class with unknown metaclass, decorator or `__init_subclass__`; pytest module or class | `__dict__` order is observable (S09) [run]; test order [mem] | risk |
| plain class | observable, rarely used | allowed |

Dataclasses, NamedTuples, Enums and ctypes structures are 26.5% of the application corpus' classes and 2.2% of the stdlib's [run].

### 6.4 Effects, domains, loads

- **Domain:** the module. Its order is the sequence of top-level statements.
- **Effectful:** anything but an undecorated def with constant defaults, an annotation, an assignment of a literal, a docstring. A decorated def and any class with bases, keywords, decorators or calls in its body are effectful.
- **Load reachability is a separate rule.** In S01 the moved function was the importer's only reason to import `handlers`; after rewiring, `@register on_message` never ran, and output went from 1 handler to 0 with every check passing [run]. If an eager edge to a module with effects (or with effectful parents) disappears from an entry's closure: risk `python/load-dropped`.
- Edges are `eager`, `guarded`, `deferred` (local, lazy) or `type-only`.
- `-X lazy_imports=all` and filters change this at run time [doc D1]. Not knowable; noted once as a residual.

## 7. Operations

Every op is refused in a file with a syntax error, and wherever coverage has a gap that can hold a reference.

### 7.1 Rename or move a file or package (L2, T0)

- **Semantics:** the dotted name changes, the body doesn't. A directory is one batch. `__init__.py` ↔ `pkg.py` is a path rename with a changed `__package__`.
- **Rewiring:** every import form in §4.2; attribute chains through packages; relative imports inside the moved file; `__all__` entries that are submodules; stub twin (derived); manifests. Pyrefly's `willRenameFiles` left `from . import a` and `pkg.c.Y` untouched [run], so it isn't used.
- **Refusals:** `python/module-shadow`, `python/ambiguous-module`, `python/namespace-change`, `python/special-file` (`__init__`, `__main__`, `conftest`, migrations), `python/manifest-manual`.
- **Risks:** code in the file reads `__file__`, `__name__`, `__package__`, or uses caller-relative resources; discovery patterns; loads through different parents.
- **Residuals:** dotted strings, paths, pickles, logger names.

### 7.2 Rename a declaration, member or parameter (L1, T0)

- **Semantics:** all declarations of the binding, plus the override family.
- **Rewiring:** occurrences inverted from the index (Pyrefly's own rename missed dataclass keywords that its definition query resolved, K04, K05, K07 [run]); `global` and `nonlocal`; `__all__`; string annotations; stubs; docs references; `_C__x` spellings when a class is renamed.
- **Spelling accounting,** replacing 06 §9.1 rule 5. Every remaining token or whole-identifier string with the old spelling, NFKC and mangling applied, is one of:
  - *other:* a lexical name proven to bind to another scope's binding. Silent;
  - *other, typed:* an attribute or keyword whose receiver resolves to exactly one unrelated declaration that is neither `**kwargs` nor an override. Silent;
  - *unproven:* everything else. Risk, with the list.
  Of the 26 bad renames, 25 leave such a token or string; `getattr(self, "on_" + ev)` leaves none [run].

| Kind | Extra refusals | Extra risks |
|---|---|---|
| module-level | `python/special-name`, `python/capture` (also builtins and star importers), `python/dynamic-all`, `python/fixture-name`, `python/framework-identity` | old name in patch strings |
| class | `python/mangling-collision`: the new name mangles like a base's (S10: `base` became `leaf` [run]) | `__name__`-keyed registries (S11) |
| member | base outside the project (`python/external-contract`); name mangling that changes (`x` ↔ `__x`) | unproven uses (P-Q4) |
| parameter | new name exists in the signature or body scope | function has `**kwargs`, is decorated by unknown code, escapes as a value, or is an override |

- **Residuals:** strings, docs prose, JSON keys, pickles, templates.

### 7.3 Move a declaration to another module (L2, T0)

- **Semantics:** text verbatim; `__module__` changes, `__name__` doesn't.
- **Placement:** after the header and imports, after everything it needs at load, then as the outline says.
- **Rewiring:** importers keep form, alias, place and guard. A barrel re-exports from D and its importers are untouched; a star barrel gets `from D import f as f`, plus `__all__` where present. S imports back only if it still uses f and no cycle results. D gets dependencies per §4.3, appended to the matching block, never sorted. An emptied compound statement gets `pass`. A `.pyi` twin moves too.
- **Refusals:**

| Code | When | Case |
|---|---|---|
| `python/global-statement` | body has `global` | S5 §4 |
| `python/rebindable-global`, `python/patched-lookup` | §4.3 | S04, S05 |
| `python/ambient-context` | body uses `__name__`, `__file__`, `__package__`, `__spec__`, `__path__`, `globals()`, `eval`, `exec`, bare `vars()`, `importlib.resources.files()` without anchor [doc D20] | S02, S03, S20, S25 |
| `python/future-mismatch` | S and D differ in the annotations future and the node has annotations | S12 |
| `python/runtime-annotation` | annotations are read at run time and a name would be type-only in D | S13 |
| `python/cycle-uninitialized`, `python/main-module` | §4.4 | S15, S16 |
| `python/framework-identity`, `python/fixture-name`, `python/not-a-source-module` | §4.5; D is stub-only or compiled | |
| `python/split-binding`, `python/shared-line`, `python/mangled-global` | §2; a class body uses a global `__x` | |

- **Risks:** load dropped or added; decorators (registration order and module); star importers; test discovery; `stacklevel` and `sys._getframe`.
- **Residuals:** pickles, dotted strings, `__module__` in reprs and generated docs.
- **Cost of being strict:** the static triggers (`global`, module dunders, `globals`/`eval`/`exec`, rebindable reads) hit 7.5% of top-level defs and classes in the stdlib and 0.9% in the applications [run].

### 7.4 Reorder (L2, T0)

- **Semantics:** permutation within one container. No rewiring.
- **Refusals:** `order-violation` (§6.1, per context), `python/header` (§6.2), `python/order-is-api` (§6.3), `python/split-binding` (last one wins), `python/shared-line`.
- **Risks:** effect order, registration order, class-body reads changing from global to local.
- **Residuals:** introspection order, test order.

### 7.5 Edit a doc (L0, T0)

- **Semantics:** the first-statement string. Its value is `__doc__`, which programs read (S19) [run].
- **Refusals:** `python/doc-sole-body` (removing the only statement is a syntax error [run]; offer `pass`); `python/doc-not-literal` (f-string, `%`, concatenation); module doc below code.
- **Risks:** function decorated by a library that reads docs (Click, FastAPI, tool schemas), doctests (`>>>`) changed, docopt, PLY.

### 7.6 Visibility (none)

Unsupported at first (P-Q6). `python/visibility-is-a-name` says to rename to or from `_x`. Editing `__all__` is refused as wiring. Residual: none, as nothing changes.

## 8. What can't be known statically
26 constructed cases, each executed before and after; **all 26 change output silently** [run]. Bindings used Pyrefly definitions, conservation compared non-import lines (moves and reorders; a rename or doc edit stays in its footprint by construction), the type check counted new `pyrefly check` errors. Closure and order were judged by inspection.

| Cases | Refactor: observed change | Bindings | Conservation, types | Order (06 §9.4) | Rule that catches it |
|---|---|---|---|---|---|
| S01 | move drops the last import of a registering module: 1 handler → 0 | pass | pass | pass | load reachability |
| S02, S03, S20, S25 | move of code using `__file__`, `getLogger(__name__)`, `import_module(".plug", __package__)`, `globals()`: a → b, app_a → app_b, a → b, go → unknown | pass | pass | pass | ambient context |
| S04, S05 | move of a reader of a reassigned or patched global: 5 → 1, fake → real | pass | pass | pass | §4.3 |
| S06, S08 | reorder dataclass fields, enum aliases: 1 → 2, OK → SUCCESS | pass | pass | pass | order is API |
| S07 | reorder `auto()` members: 1 → 2 | pass | pass | R2, as a risk | order is API |
| S09 | reorder methods read through `vars()`: list reversed | pass | pass | pass | risk |
| S10 | rename class to its base's name: base → leaf | pass | pass | pass | mangling |
| S11, S26 | rename a registry-keyed class, move a pickled one: key missing, path changed | pass | pass | pass | residual only |
| S12 | move out of a future-annotations module: string → class | pass | pass | pass | future mismatch |
| S13 | move dataclass, `typing` now type-only: ClassVar → a field | pass | pass | pass | runtime annotation |
| S14 | new module named like a package attribute: False → True | pass | pass | pass | module shadow |
| S15, S16 | move out of a script; cycle inside a `try` import: 1 → 0, fast → slow | pass | pass | R3, as a risk | §4.4 |
| S17, S18 | reorder across the docstring position: doc → None, None → doc | pass | pass | pass | header |
| S19 | edit a doc the program parses: flag lost | pass | pass | pass | risk |
| S21 | new import leaks through a star: helpers → other | **flag** | pass | pass | star check |
| S22, S23 | `__init__.py` in a namespace package, a file named `tomllib.py` | **flag** | pass | pass | §4.1 |
| S24 | reorder registering decorators: order reversed | pass | pass | R2, as a risk | risk |

**19 of 26 pass everything in 06 §9 and the type checker without even a risk.**

Beyond these:
- **Untyped receivers:** 45% of non-`self` attributes are unresolved in Rope, 42% in the stdlib, 5% in typed LibCST [run]. Spelling accounting, never guesses.
- **Dynamic import, plugins, composed `getattr`, monkeypatching:** residual where a literal exists, else documented.
- **Version and platform branches:** union of contexts. A 3.14 index lacked a reference that a 3.10 one had [run].
- **Importers outside the repository:** configurable risk on public names.
- **`sys.path` edits at run time:** a coverage gap that asks for `roots`.

## 9. Docs

- **Kinds:** docstring (module, class, def), attribute docstring (string after an assignment), `#:` comment. Plain comments above attach to extents but aren't docs.
- **Placement:** `placeDoc` inserts at body indentation as the first statement. A one-line suite is refused, not reflowed.
- **Literal form:** keep prefix and quotes; a backslash needs `r` or doubling, the closing quote may not occur [run].
- **Comparison:** 3.13+ strips common leading whitespace [doc D21] [run], older versions don't. "Uniform indentation ignored" is exact from 3.13 and a tolerated difference before.
- **References** by dialect (config, else detected per docstring): Sphinx `:param x:` and roles, Google `Args:`, NumPy `Parameters`. Only those spans follow renames; prose never. Doctest lines are code in a string: residual.
- `-OO` removes docs [run]; nothing to do.

## 10. Formatting and tokens
- **Significant:** names, operators, literals by exact text, comments, NEWLINE, INDENT, DEDENT, every comma, f- and t-string parts. `(1,)` ≠ `(1)`, `a[1,]` ≠ `a[1]`, `"a" "b"` ≠ `"a", "b"`, `f"{x=}"` ≠ `f"{x = }"`, a dedent moves a `return` [run].
- **Layout:** indentation width, blank lines, spaces outside strings, NL in brackets, continuations, line endings (CRLF in a triple-quoted string has the value of LF [run]).
- **Offsets:** Pyright is UTF-16, CPython `ast` UTF-8 bytes, `tokenize` code points. Form feed is not a line break [run].
- **Markers:** `name[was old]` is two adjacent names, invalid in every declaration, parameter, subscript, list and f-string field position tried [run]. `…` is invalid too.
- **Collisions** are only in strings and comments. f- and t-string literal parts are opaque, replacement fields are not [run], so `opaqueSpans` needs the real lexer.

Stand-in `0`, measured per context [run]:

| Context | `0` | Render rule |
|---|---|---|
| def, class and `case` bodies, after a docstring, initializer, default, annotation, decorator arguments, sole argument, dict display | parses | |
| argument after a keyword argument | rejected | elide the whole argument list |
| directly after a word, `return…` | `return0`: **parses with another meaning** | always a space before `…` |
| `try` without handlers, hidden `case` list | rejected | keep every clause header |
| targets, parameter and type-parameter lists | rejected | never elided |

A prototype with these rules, 53,707 markers and 18,082 placeholders round-tripped **752 of 752** stdlib files at 33.6% of source size, and 499 of 499 application files [run].

## 11. Beyond the top level

| Tier | In Python | What breaks | Design now |
|---|---|---|---|
| **T1** | nested class; into or out of a class as namespace; between branches of a top-level `if` | class bodies don't enclose [run]; `__qualname__` and pickles; a class nested in an Enum is not a member [run]; mangling; context of a branch | containers and conditional blocks recursive from the first version (08 B3); destination is a place (B1); bindings are per scope |
| **T2** | staticmethod to or from module level | into a class needs `@staticmethod`, else it becomes a method [run]; out: decorator is tolerated on 3.10+ [run]; call sites requalified; re-indent | transfer carries indentation and a synthesized decorator (B4); token stream marks string interiors |
| **T3** | methods, classmethods, properties, instance fields | silent override capture [run]; `super()` and `__class__` are bound to the defining class [run]; `__x` re-mangles [run]; `__set_name__`; class-body order; structural protocols are invisible: SCIP relations list nominal bases only [run] | relations (B6); member identity (class, name); `self.x` writes are declarations in the index |
| **T4** | local def, lambda, comprehension | cells by reference, late binding [run]; `nonlocal` can't be lifted; comprehensions don't see class names [run]; a fresh object per execution | scope tree in the engine from day one; outline can hold `def inner` among placeholders |
| **T5** | extract, inline | `yield` and `await` change the kind of function [run]; exception frames; `locals()`; rebinding needs returns | nothing |

- No pick forecloses T1–T3: Pyright's parser gives every nested node and its binder every scope [doc D22]. **The runner-up does limit T3:** a SCIP index has no query for an unresolved receiver and only nominal relations [run].
- T2 out of a class inside multi-line strings is the 08 §3.2 bug. For docstrings only, 3.13 hides it [doc D21].

## 12. What exists to build on

### 12.1 Syntax frontend

| | Pyright parser | Ruff parser | CPython `ast`+`tokenize` | Pyodide | tree-sitter-python | LibCST | parso |
|---|---|---|---|---|---|---|---|
| Version, license | 1.1.414 (09-09), MIT | 0.17.7 (12-10), MIT | user's | 314.0.8, MPL-2.0 | 0.25.0 (2025-09), MIT | 1.9.0, MIT | 0.8.8, MIT |
| In Node, no toolchain | yes, TS [doc D22] | WASM; ours to build | **no** | yes, 13.9 MB unpacked [doc D23] | WASM | **no** | **no** |
| 3.15 syntax | lazy [doc D22]; **PEP 798 rejected by 1.1.414** [run, §15.4] | both [doc D24] | 3.14: no [run] | 3.14: no | **no, also not PEP 696** [run] | both [run] | **lacks 3.10+** [run] |
| rejects bad indentation | yes, explicit diagnostics [doc D22] | error list [doc D24] | yes [run] | as CPython | **no** [run] | yes [run] | yes [run] |
| stdlib 3.14: files, time | 722/722 without tests, 1.1 s [run, §15.4] | 643/643 as a validator, 0.5 s [run, 00-shared-frontend] | 752/752, 1.5 s [run] | not run | 752/752, 1.3 s [run] | 752/752, 17.4 s [run] | 732/752, 15.2 s [run] |
| indent tokens, spans | yes, UTF-16 | yes, bytes | yes, mixed units | same | **no indent tokens** [run] | CST | yes |
| API | internal, npm package is an app bundle [doc D22] | crates 0.0.x; npm `parse()` returns Debug text [doc D24] | stable | stable | stable | stable | stable |

- **Pick, revised after P0: Pyright for structure, shared with the engine so extents can't disagree, and Ruff's `check()` as the strict validator.** The published WASM package is enough for that. **Runner-up: Ruff alone,** for a Rust build and a shim.
- **tree-sitter loses on correctness:** a method dedented by two spaces parses without error as a top-level function, where CPython rejects it [run]. It also accepts Python 2, empty bodies and bad argument order, and rejects lone CR [run]. A shared tree-sitter helper cannot serve Python.
- **CPython loses on Q13** and is the test oracle. **Pyodide** costs start-up per command and trails on syntax. **`@lezer/python`** lacks 3.15 [doc D23].

### 12.2 Semantic engine

**Adversarial binding matrix:** 67 cases, 101 marked uses, correct / total [run]. Exact set equality at line granularity; `self` (a write resolving to itself) and partial answers don't count.

| Category | Pyrefly LSP | Pyrefly SCIP | Pyrefly Glean | Jedi | Rope | LibCST metadata |
|---|---|---|---|---|---|---|
| lexical (22) | **19** | 19 | 13 | 11 | 13 | 14 |
| imports (29) | **25** | 23 | 25 | 22 | 17 | 7 |
| attributes (20) | 11 | 10 | 10 | **15** | 5 | 0 |
| keywords (18) | **15** | 15 | 9 | 14 | 12 | 9 |
| duplicates (7) | 5 | 4 | 5 | **6** | 4 | 5 |
| framework (5) | 1 | 1 | 1 | 1 | 1 | 1 |
| **total (101)** | **76** | 72 | 63 | 69 | 52 | 36 |
| confidently wrong | **2** | 3 | 3 | 5 | 8 | 4 |

tree-sitter resolves nothing and isn't in the table. Where they differ [run]:
- **Scoping:** Jedi and Rope are wrong on class comprehensions and class type parameters (L03, L04), and miss `match` captures and NFKC (L10, L12). Jedi is wrong on 3.14 lazy annotations (L13).
- **Strings:** only Pyrefly's LSP and Glean resolve `__all__` entries and string annotations (I04, I07, I12). SCIP omits them.
- **Untyped receivers:** only Jedi finds the single caller's type (A04, A05, A09, A17). Nobody resolves a registry, mixin, `getattr`, `**dict` or `partial` (A08, A12, A16, K06, K08).
- **Wrong answers:** every tool on the fixture parameter (F02); Pyrefly on a swallowed keyword (K03); SCIP and Rope on redefinitions (D01). Only Jedi, Glean and LibCST return every declaration of a conditional binding (D03).

**Renames,** 82 definitions, each result executed [run]:

| By | Same behaviour | Crash | **Silent change** | Refused |
|---|---|---|---|---|
| Pyrefly rename | 52 | 24 | 6 | 0 |
| inverse of Pyrefly definitions | 54 | 21 | 7 | 0 |
| union of those two | **56** | 20 | 6 | 0 |
| Jedi rename | 59 | 16 | 7 | 0 |
| Rope rename | 43 | 29 | 8 | 2 |

Of the union's 26 bad results, 06 §9.1 blocks 6, flags 8, **passes 12**. Adding `pyrefly check` leaves 8, all six silent ones among them [run].

| | (a) bulk bindings | (b) overlay | (c) batch on one snapshot | (d) untyped | (e) runtime, distribution | Executes repository code | API |
|---|---|---|---|---|---|---|---|
| **Pyright** 1.1.414, MIT | declarations per name node, in process [doc D22] | `FileSystem` interface, edit mode [doc D22] | pure queries; edits ours | not run | pure JS, typeshed bundled | only through `FullAccessHost`, replaceable [doc D22] | internal |
| **Pyrefly** 1.5.3, MIT | SCIP: stdlib 1.9 s, 0.5 GB; Glean: 39 s, 1.3 GB, invents targets for unresolved attributes [run] | **none for dependents:** importers don't see an unsaved edit or new file [run] | swap, chain ok [run]; rename edited only open files [run] | table above | 17.5 MB binary per platform [doc D23] | **yes:** repository venv, find-command, script-command, build-system; the last two even with `--skip-interpreter-query` [run] | SCIP experimental, crate and WASM internal [doc D25] |
| **ty** 1.5.0, MIT | WASM has goto and rename per position [doc D26] | in-memory system in WASM [doc D26] | not run | not run | 17.7 MB binary; WASM not published on npm | not run | crates "no stability guarantees" [doc D26] |
| **Jedi** 0.20.2, MIT | 37–42 queries/s: 15–44 min per project [run] | `code=` for one file | **broken for short names** [run] | best on attributes | Python | **yes,** the venv interpreter, once it is the environment [run] | stable |
| **Rope** 1.16.0, LGPL-3.0+ | one position at a time | none used | swap, chain ok [run] | worst | Python | **yes,** `.ropeproject/config.py` by default [run] | stable |

Also looked at: LibCST 1.9.0 (qualified names only), Zuban 0.11.2 (**AGPL-3.0**, not run [doc D23]), basedpyright 1.40.2 (Pyright fork, same trade-offs), mypy 2.5.0 (no rename API [mem]).

- **Jedi's rename is silently incomplete:** names of two characters or fewer aren't searched across files, and at most 30 files are parsed: 31 of 81 changed [run]. Disqualified.
- **The others lose:** Rope on accuracy and execution, LibCST has no attributes, Zuban on license, ty on an unpublished embedding, Glean output on size and invented targets.
- **Pick: Pyright, confirmed with reservations by P0 (§15.4).** The only candidate that meets (a), (b), (e) and "executes nothing" together, and it needs no toolchain even for apply.
- **Runner-up: Pyrefly SCIP.** It needs: husk's config passed explicitly, which blocked all three configured execution routes tried, over a shadow tree [run]; rewritten site paths, as a shadow tree plus an editable path resolved a moved module **into the original repository with zero errors**, and `.pth` isn't read without an interpreter [run]; LSP queries for the string occurrences; one run per context. Decoded indexes are equal across thread counts, the bytes aren't [run]. At 1.9 s, `affected` can be everything.

### 12.3 Artifacts
- **TOML:** `toml-eslint-parser` 1.0.3 (MIT, JS, AST with ranges [doc D27]). Runner-up `@decimalturn/toml-patch` 3.3.6. `smol-toml` drops comments on write, `@taplo/lib` is 35 MB, `tomlkit` needs Python [doc D23].
- **`setup.cfg`:** read, then `manual`. `configupdater` would need Python. **`setup.py`:** refuse.
- **`.pth`, `pyvenv.cfg`, dist-info:** documented line formats [doc D15], or Pyright's readers [doc D22]. Never the interpreter.
- **Import edits:** husk, at parser spans. LibCST would add a second parser and a Python runtime.

## 13. Test oracles
| Oracle | Judges |
|---|---|
| CPython per supported version (`ast`, `tokenize`, `symtable`), test-only | extents, docs, tokens, scopes, on every corpus file and outline |
| the 67 binding and 26 silent cases as fixtures | engine and checks: each silent case ends in an error, risk or residual |
| import each module in a fresh process: namespace, `__all__`, registries | load order and reachability, per entry point |
| code objects of moved functions: global, cell and local loads | capture and mangling, independent of any analyzer |
| test suite before and after, with the identity of collected tests | O4; a vanished test passes otherwise |
| a second checker (mypy or Pyrefly), new errors only | wrong answers of the engine |
| wheel file list, CI only as builds execute code | manifest edits |
| refactor monkey on stdlib, Rope, LibCST, a Django app, a pytest plugin | all ops |

## 14. Mapping onto the contract

- **Backend** `python`: languages `python` and `python-stub`, comment `#`, fingerprint = parser pin plus render options. Trust `resolve`, never `execute`. Levels L0, L1, L2 at T0.
- **Frontend:** Pyright parser and tokenizer, Ruff as validator, stand-in `0`. **Engine:** `discover` per §4.1 and §5; `derive` gives stub twins, override families, package files; phases paths, rename, relocate; effect domain = module; `check` = its diagnostics.

| # | Change demanded | Forced by | Severity |
|---|---|---|---|
| C1 | Replace 06 §9.1 rule 5 with spelling accounting: "resolves to something" is no proof | 12 of 26 bad renames pass 06 §9.1 (K03, L07, F02) | blocking |
| C2 | `loads` edges have a kind and include implied ones; new rule R5 for lost load reachability | S01, parent `__init__` | blocking |
| C3 | Cycle severity per cycle, not one `cycles` value | S16 silent, deferred cycles harmless | blocking |
| C4 | Backends can veto reorders: "order is API" per container, positions nothing may cross | S06, S08, S17, S18: no needs, no effects, and the backend never sees arrange | blocking |
| C5 | A binding can have several declarations; intents and targets carry the group | D03, A14, overloads, stub twins | blocking |
| C6 | A target can be "ambient of this module", which a move changes | S02, S03, S20, S25 | blocking |
| C7 | `placeDoc` returns problems and risks, and may add `pass` | removing a sole-statement doc; S19 | blocking |
| C8 | `resolve` means tool configuration is data; conformance tests it with payload repositories | four execution routes in Pyrefly | blocking |
| C9 | Names compare under a backend normalization; an occurrence can be spelled differently and lie in a string | NFKC, `_C__x`, `__all__`, string annotations | blocking |
| C10 | A wiring `replace` may leave `pass`; moved code may have a name widened to a qualified one | emptied `try: import`; §4.3 | blocking for L2 |
| C11 | `affected` includes dependencies' view of new module paths | S23 | blocking for paths |
| C12 | 08 B3 and B6 now; B1 and B4 before T1 | conditional blocks at T0; override renames at T0 (F01) | blocking |
| C13 | `standIn` comes with a render guarantee | `return0`, argument after a keyword | nice to have |
| C14 | `nameIsApi` on bindings; parameters say "swallowed if renamed" | dataclass fields, `**kwargs` | nice to have |
| C15 | `parse` receives options, as `render` does | doc dialects, `.pyw` | nice to have |

## 15. Evidence

### 15.1 Experiments
CPython 3.14.7, LibCST 1.9.0, Rope 1.16.0, Jedi 0.20.2, parso 0.8.8, Pyrefly 1.5.3, tree-sitter 0.27.0 with tree-sitter-python 0.25.0, on Linux, without network, on copies. Corpora: stdlib (752 files, 347k lines); applications = Rope, Jedi, parso, LibCST (499 files, 156k lines).

| # | How to repeat | Result |
|---|---|---|
| E1 | parse both corpora with each parser; compare def, import, parameter positions with `ast` | §12.1 |
| E2 | 54 snippets: new syntax per version, invalid programs, dedented outlines | §12.1 |
| E3 | replace bodies and long values by `…`, marker on each def, class, parameter; blank, substitute, parse, compare | §10 |
| E4 | 67 programs (below) with marked uses; goto per use vs. the runtime target | §12.2 |
| E5 | rename each marked definition; run; compare output | §12.2 |
| E6 | on E5: map name tokens, compare targets, count unresolved same spellings; then `pyrefly check` | 12 pass, 8 with the checker |
| E7 | the 26 pairs of §8, written as a backend would produce them; run both; compare | §8 |
| E8 | `pyrefly check --report-scip F` or `--report-glean D`; decode; resolved share per `ast` category | stdlib: names 99.7%, `self.x` 93.4%, other attributes 58.5%, keywords 91.4% |
| E9 | LSP: edit a dependency unsaved, goto from the importer, wait 3 s, save | stale until saved |
| E10 | two renames on one snapshot, merged (swap, chain); one rename with 80 importers | Jedi broken; 31 of 81 files |
| E11 | marker-writing payload as `.venv/bin/python`, find-command, script-command, build-system command, `.ropeproject/config.py`, `.pth` import line | §5, §12.2 |
| E12 | `exec` a snippet per [run] rule in §3, §6, §9–§11; `ast` walk for §6.3 and §7.3 rates | as stated |

E4 cases, numbered in order:
- **L** closure, method vs. global, class comprehension, type parameter, `global`, `nonlocal`, `global` in class, walrus, default, match capture, class read before bind, NFKC, lazy annotation, f-string. **I** alias, relative, barrel, star with `__all__`, star without, star over builtin, `__all__ +=`, `a.b.f`, namespace, submodule vs. attribute, try fallback, TYPE_CHECKING, local import, version branch, module `__getattr__`, stub twin, module in a variable.
- **A** self, constructed, inferred return, untyped parameter, the same across files, annotated, list element, dict registry, attribute from parameter, instance attribute, super, mixin, mangled, property setter, classmethod factory, getattr string, structural, two candidates. **K** function, method, swallowed, constructor, dataclass, `**dict`, NamedTuple, partial, wrapped.
- **D** redefinition, overload, conditional, untyped decorator, singledispatch. **F** override, name-injected fixture, patch string, composed getattr.

**Limits:** the failure rates come from adversarial cases and are not field rates. One analyzer renamed and checked in E6, as it would in husk. E7's "after" trees were hand-written.

### 15.2 Sources, read 2026-12-17
- Python (docs.python.org/3.14 unless noted): D1 https://github.com/python/cpython/blob/3.15/Doc/whatsnew/3.15.rst · D2 https://github.com/python/cpython/blob/main/Doc/whatsnew/3.16.rst · D4 https://docs.python.org/3.14/reference/import.html · D5 https://docs.python.org/3.14/reference/executionmodel.html · D6 https://docs.python.org/3.14/reference/expressions.html#private-name-mangling · D10 https://docs.python.org/3.14/library/unittest.mock.html#where-to-patch · D13 https://docs.python.org/3.14/library/pickle.html · D15 https://docs.python.org/3.14/library/site.html · D18 https://docs.python.org/3.14/whatsnew/3.14.html · D19 https://docs.python.org/3.14/library/dataclasses.html · D20 https://docs.python.org/3.14/library/importlib.resources.html · D21 https://docs.python.org/3.13/whatsnew/3.13.html
- Typing and packaging: D8 https://github.com/python/typing/blob/main/docs/spec/distributing.rst · D9 https://docs.python.org/3.15/reference/simple_stmts.html#the-import-statement and https://github.com/python/typing/blob/main/docs/guides/libraries.rst · D11 https://github.com/pypa/packaging.python.org/blob/main/source/specifications/pyproject-toml.rst · D14 https://setuptools.pypa.io/en/latest/userguide/package_discovery.html · D16 https://setuptools.pypa.io/en/latest/userguide/development_mode.html · D17 https://github.com/pypa/packaging.python.org/blob/main/source/specifications/inline-script-metadata.rst
- Frameworks and formats: D7 https://github.com/pytest-dev/pytest/tree/main/doc/en · D12 https://github.com/django/django/tree/main/docs · D3 https://github.com/jupyter/nbformat/blob/main/docs/format_description.rst · D27 https://github.com/ota-meshi/toml-eslint-parser
- D22 https://github.com/microsoft/pyright/tree/1.1.414/packages/pyright-internal/src: `parser/parser.ts`, `parser/tokenizerTypes.ts`, `languageService/documentSymbolCollector.ts` (`getDeclarationsForNameNode`), `common/fileSystem.ts`, `common/fullAccessHost.ts`, `analyzer/pythonPathUtils.ts`, `analyzer/program.ts`, `analyzer/binder.ts`, and both `package.json` (read on main, the parser also at the tag)
- D23 registry metadata `https://pypi.org/pypi/<name>/json`, `https://registry.npmjs.org/<name>/latest` · https://github.com/lezer-parser/python/blob/main/src/python.grammar
- D24 https://github.com/astral-sh/ruff/tree/main/crates: `ruff_wasm/src/lib.rs`, `ruff_python_parser/src/{parser/statement.rs,error.rs}`, `ruff_python_ast/src/python_version.rs`
- D25 https://pyrefly.org/en/docs/scip/ · https://pyrefly.org/en/docs/configuration/ · https://github.com/facebook/pyrefly/blob/main/website/docs/wasm.mdx · D26 https://github.com/astral-sh/ruff/blob/main/crates/ty_wasm/src/lib.rs · https://docs.astral.sh/ty/reference/versioning/ · https://github.com/astral-sh/ty/blob/main/docs/modules.md

### 15.3 Not verified

Spikes, in order:
1. **P0, gates both picks (run in a second pass, results in §15.4; a build from source is still to do):** bundle Pyright from a pinned tag. *Parser:* agrees with CPython on all of E1 and E3, rejects every invalid case of E2, 268 files under 0.5 s. *Engine:* at least 76/101 on E4 with at most 2 wrong, stdlib occurrences under 15 s, importers see an in-memory create and move, E11 spawns nothing. *On failure:* Ruff WASM, and Pyrefly SCIP as in §12.2.
2. **P1:** spelling accounting on E5 and its false-risk rate on real member renames. Only its upper bound (25 of 26) was measured.
3. **P2:** load reachability and per-cycle severity on applications. **P3:** TOML span edits on real manifests.

Not run or not checked:
- In the research pass nothing was installed: Pyright and Ruff were first run in §15.4. basedpyright, ty, Zuban, mypy and Pyodide were never run. Also open: Pyright resolves `__all__` strings and override families as well as its source suggests.
- Pythons other than 3.14, so the ≤3.13 and 3.15 rules are [doc]. Windows, macOS, case-insensitive file systems.
- pytest, Django, SQLAlchemy, pydantic, FastAPI themselves: F02 and S11 emulate the mechanisms. crates.io metadata: HTTP 403, not retried.

### 15.4 Spike P0 and re-checks (second pass)

Pyright 1.1.414 was driven in process through the module table of its published npm bundle. That is good enough to measure and is **not** a way to ship: shipping still needs a build from the pinned source (P-Q1).

**P0 against the bar set in §15.3**

| Criterion | Bar | Result | |
|---|---|---|---|
| binding suite (E4) | at least 76/101, at most 2 wrong | **76/101, 2 wrong** (L13, F02) | pass, with no margin |
| same, through a path fast enough for bulk | same | 74/101, 2 wrong | just below |
| standard library occurrences (426k names) | under 15 s | **544 s** by the collector Pyright uses for rename. **18 s** and 1.6 GB without reachability analysis, 0.5% of names failing | fail |
| importers see an edit in memory | yes | yes | pass |
| importers see a create and a move in memory | yes | yes, with an overlay under `FileSystem`. Opening an unsaved file is not enough | pass |
| executes nothing from the repository | nothing | a venv interpreter payload was not run, 0 processes spawned | pass (one payload kind) |
| standard library parse, outlines included | agrees with CPython | 722/722 files, same definitions, 0 outlines rejected | pass |
| rejects every invalid case of E2 | all | **accepts `0123` and, in the parser, `f() = 1`**. Rejects valid PEP 798 code | **fail** |
| 268 files | under 0.5 s | 0.48 s | pass |
| broken dedent | rejected | rejected | pass |

- Six of the 25 misses are `extra`: Pyright returns every declaration of a binding, which is what C5 asks for. Scored that way it is 82/101. The bar was not moved.
- On E2, Ruff's WASM validator agrees on 53 of 54, and the one difference (`match` with differing names) is the reference being lax: CPython's compiler rejects it too. Pyright agrees on 50, one of its four differences being the same case.
- Hence the revised frontend pick. The engine pick stands. Bulk speed is the risk to retire next: the fast path has to regain two cases, or the checks must work on affected files only.

**Re-checked**

| Claim | Result |
|---|---|
| 23 of 26 silent changes pass bindings and the type checker | confirmed by re-running |
| binding and rename matrix | confirmed by re-running, every number |
| 06 §9.1 lets 12 of 26 bad renames through | confirmed by re-running: 6 crashing and all 6 silent |
| Pyrefly executes repository commands despite `skip-interpreter-query` | confirmed with independently written payloads (`script-command`, `build-system`) |
| Rope runs `.ropeproject/config.py` | confirmed with an independently written payload |
| Pyright supports PEP 798 | **false for 1.1.414.** The research pass took it from source. Corrected in §12.1 |
