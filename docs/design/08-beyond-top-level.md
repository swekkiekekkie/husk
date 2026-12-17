# 08 — Beyond top-level declarations

Status: **accepted by the owner (message 21)** §7 holds the evidence from the five language studies.

Why this exists: the owner said that top-level-only is husk's current scope and might change, and that the implications aren't fully clear yet. This document makes them concrete. It does not propose widening the scope. It says what widening would mean, and what must be true of part 1 so that the option stays open.

It also **corrects part 1**, which is under review and therefore not edited here. `06` §5.3 and `07` §3 say the model already allows moves beyond the top level. I had not tested that, and **it is false** (§3).

## 1. The short version

1. **"Top-level" is several limits bundled together.** They can be lifted one at a time, and their cost differs enormously (§2).
2. **Up to static members, the new *mechanics* are mostly addressing:** saying where something goes. Cheap, if the contract allows for it from the start. The new *safety* problems are per language and not cheap (§7).
3. **At instance members the nature of the tool changes in TypeScript.** In other languages it already does at T0 (§7). A move can change behaviour while every name still binds to the same thing and the code type-checks. The checks proposed in part 1 do not see it.
4. **At local declarations the outline itself changes:** it has to show things inside bodies, which costs some of the compactness that is husk's selling point.
5. **Past that, husk would write code,** where today it only relocates it.
6. **What's needed now is small:** a few changes of shape in the contract (§5). Nothing has to be implemented.

## 2. The tiers

Tiers (T) say **what can be moved**. They are independent of levels (L0–L2 in 06 §3.2), which say what a backend can do.

| Tier | What becomes movable | Example | What is new |
|---|---|---|---|
| **T0** | top-level declarations, between files (**today**) | `slugify` to `text.ts` | |
| **T1** | declarations in static containers | in or out of a namespace, a `mod`, a nested type | a destination is a container, not a file |
| **T2** | members without a receiver | a static method to another class, or to the top level | re-indentation, access rules, qualification at call sites |
| **T3** | members with a receiver | an instance method to another class | dispatch, the receiver, `super`, class-private state |
| **T4** | local declarations | lift a local function to the top level | outlines show inside bodies; captures |
| **T5** | code that isn't a declaration yet | extract or inline a function | husk creates and deletes declarations (against D5) |

Renaming and reordering are already past T0: husk renames and reorders members today. It is **moving** that is tied to the top level.

## 3. What was tested

### 3.1 The part 1 contract can't express T1

`Intent` `relocate` has `to: RepoPath` and an optional `after`. There is no way to name a destination container. Adding `into` is a compile error against 06a as written. A tree-shaped model doesn't help if the operation can only point at files.

### 3.2 "Byte for byte" collides with indentation at T2

Moving a member to the top level means dedenting it. Dedenting changes the value of every multi-line string inside:

| | Before | After a plain dedent |
|---|---|---|
| Python `"""…"""` | `'select\n        1'` | `'select\n    1'` |
| TS template literal | `"select\n    1"` | `"select\n  1"` |

So re-indentation must be token-aware, owned by the core and known to the conservation check. As 06 §9.3 stands, a transfer may change nothing, so every T2 move would be either badly indented (invalid, in Python) or refused.

### 3.3 All three part 1 checks pass on a T3 behaviour change

```ts
class Base { describe() { return "base"; } }
class Util { describe() { return "util"; } }   // move this method…
class Sub extends Base {}                      // …into here
const b: Base = new Sub();
b.describe();
```

Executed, the output changes from `base` to `util`. The call binds to `Base.describe` before and after, there are no type errors, the outline is exactly what was asked for, and no text changed unexpectedly. **Bindings, closure and conservation all pass.**

What changed is the *override relation*, which none of them looks at.

Related, also executed in Python: the identical body `return s.__x` returns `A` in class `A` and `B` in class `B`, because private names are mangled with the enclosing class.

### 3.4 Name-based matching degrades below the top level

husk infers a move when a name disappears in one place and appears in another, and is unique. Share of declarations whose name is unique:

| Code | Top level | Members |
|---|---|---|
| Python stdlib, within each package (722 files) | 84% | **50%** |
| hono | 86% | **49%** |
| ky | 100% | 100% |
| husk | 96% | 93% |

For about half of all members in the larger code bases, the name alone can't identify what moved. `__init__`, `get`, `run` and `toString` repeat everywhere. A wrong guess here is F2 again, between classes.

### 3.5 Outlines don't show what T1 and T4 need

- `namespace N { export function inner() {} }` prints as `export namespace N {…}`. Its contents can't be addressed at all. C++, Rust, Java and C# put most code inside such containers, so this is already a problem at T0 for them.
- Local functions are invisible. Showing them adds 3.7% more entries in the Python stdlib, but in hono there are 62 named local functions next to 85 top-level functions and classes.
- Showing them is syntactically possible. A body like `{ …  function local() {…}  … }` parses in all five languages tried, **if the stand-in depends on context**: `0` in Python, `;` in C++, Java and Rust, either in TS. The contract's `standIn(text, offset)` already permits that.

### 3.6 Lifting a closure is not a move

A local `inc()` using `nonlocal n`, lifted with `n` as a parameter, changes the result from 2 to 0. Captures by reference have no mechanical translation. T4 needs its own analysis and a large refusal list.

### 3.7 Today's behaviour is safe

Moving a member between classes, or out to the top level, is refused with `delete-unsupported` and `create-unsupported`. Nothing is written.

## 4. Implications, by area

| Area | T1 | T2 | T3 | T4 | T5 |
|---|---|---|---|---|---|
| Outline format | containers shown recursively | same | same | bodies partly shown, opt-in | new syntax |
| Destination | container | container | container | container or body | anywhere |
| Matching | by name and path | `[was Owner.name]` when not unique | same | same, plus position | explicit only |
| Text fidelity | re-indent | re-indent | re-indent, receiver rewrites | capture rewrites | synthesized |
| Wiring | imports, qualification | plus access modifiers | plus call site rewriting | plus parameters and arguments | all |
| Binding check | not enough (§7) | not enough (§7) | **not enough** | not enough | not applicable |
| New check needed | | access | **dispatch relations** | captures | behaviour |
| D5 (no create, delete) | creating an empty container? | a new class to move into? | same | holds | **broken** |
| Backend effort | small | medium | **large** | large | very large |

The D5 row is easy to miss. At T0 husk already creates one kind of container, a file. From T1 on, "move these into a new class" is the natural request, and it requires creating a declaration.

## 5. What to change in part 1 now

These are **proposals against documents under review**, to accept or reject along with them. None widens the scope.

| # | Amendment | Why now |
|---|---|---|
| **B1** | A destination is a place: `{ file, container: node or file root, after? }`, in ops and in `relocate`. | Every backend implements against it. Changing it later changes all of them. |
| **B2** | The core never equates "container" with "file", or "movable" with "depth 0". What may move where is `allows` plus a scope rule in one place. | Otherwise the assumption spreads through the core again, as it did in v1. |
| **B3** | Static containers are shown recursively from the first version of each backend. | Needed at T0 in C++, Rust and Java. Adding it later changes every committed outline. |
| **B4** | `transfer` carries an indentation change, applied by the core outside string tokens. Conservation allows exactly that. | The token stream has to support it. |
| **B5** | Matching below the top level never infers a move from a non-unique name. The qualifier takes a path: `[was src/a.ts:Repo.find]`. | It is marker grammar, which is hard to change once published. |
| **B6** | The session can report **relations** (overrides, implements, satisfies) next to occurrences, and the checks are an open list, not three. | T3 is impossible to make safe without it. It already matters at T0 for renames, and for Go and Rust methods, which are written at the top level. |
| **B7** | Backends declare support per op **and tier**, not per op. | "Supports move" is meaningless once there are tiers. |

Deliberately not decided now: the syntax for showing locals (T4), creating containers, anything at T5.

## 6. Question for the owner

**Q18:** How far should the contract be able to *express*, regardless of what gets built?

Recommendation: **express through T3, build T0, and treat T4 and T5 as separate designs.** B1–B7 are what that costs.

## 7. What each language adds

Details are in §11 of each language document.

| | What "top level" means there | T1 | T2 | T3 | What it shows about this document |
|---|---|---|---|---|---|
| **Python** | module scope, including inside `if` and `try` | nested classes; class bodies don't enclose | static methods, needs a decorator added or dropped | unsafe on untyped code | containers are needed at T0 (conditional blocks) |
| **Go** | package scope. **Methods are already top-level** | const, var and type groups, where position is meaning | barely exists | a separate design | B5 and B6 are T0 needs |
| **Java** | types only: **4.6% of declarations** in the JDK | member types; can silently become inner classes | **where the README's example lives**; needs creating a class | silent overrides | T0 is a small product |
| **Rust** | module scope. **Impl blocks and their effects are top-level** | inline modules (14% of std items) | associated items; override tables change | receivers, autoref | the binding check fails at T0, not from T3 |
| **C/C++** | namespace scope: **nearly everything is inside a container** | namespaces; argument-dependent lookup changes | two nodes per member | layout, vtables | B1 and B3 are T0 needs |

Three corrections to the sections above follow from this:

1. **The tiers measure addressing, not danger.** §2 and §4 were derived from TypeScript and Python. In Go, Rust, Java and C++ the dangers I placed at T3 (dispatch, relations) occur at T0.
2. **"Top level" is not the same thing in any two languages.** A scope rule stated as "top-level only" covers methods in Go, whole impl blocks in Rust and one declaration in twenty in Java. The limit has to be stated per language and node kind (AM14 in `09`).
3. **No recommended tool stack forecloses T1–T3.** The exceptions are runner-ups (a SCIP index for Python and Rust) and, for C++, containers opened by unknown macros. So widening later is a contract and safety question, and doesn't require changing tools.

B1–B7 are absorbed into AM1–AM15 in `09-part2-synthesis.md`.
