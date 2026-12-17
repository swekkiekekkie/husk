# Can one parser serve every syntax frontend?

Status: **research draft, not reviewed.** Answers the question `07` §5 raised before part 2: can reading work for every language with nothing installed but husk (Q13), through one shared parser?

## Answer

**One shared parsing runtime, yes. One parser that is enough by itself, no.**

- tree-sitter compiled to WebAssembly runs inside Node with no native code and no toolchain, and is fast enough for hooks.
- It is an **error-tolerant editor parser**, which costs us twice:
  - **it accepts invalid code.** husk parses outlines that agents edited, and "syntax error" is one of its main defences;
  - **it lags the language,** and for C and C++ it can't cope with the preprocessor.
- So it can be the structure and token source where its accuracy is proven, **paired with a strict validator per language**, or replaced by one. Each language document decides.

After the five language studies, **no language ends up on plain tree-sitter**:

| Language | Frontend picked | Role of tree-sitter |
|---|---|---|
| Python | Pyright's parser, Ruff as validator | none |
| Go | `go/parser` as WASM | none |
| Rust | `ra_ap_syntax` as WASM | runner-up, loses tokens |
| Java | a maintained tree-sitter fork (unrun), else javac | conditional |
| C/C++ | tree-sitter with guards and a macro table | the pick |

So there is no shared parser to build on, only a shared way to load WASM.

## Measurements

web-tree-sitter 0.27.3 in Node 24.22, grammars from npm. Corpora are installed standard libraries and system headers, all of which are valid code.

| | Python | Java | Rust | C++ | C |
|---|---|---|---|---|---|
| grammar | 0.25.0 | 0.23.5 | 0.24.0 | 0.23.4 | 0.24.1 |
| corpus | stdlib without tests | `java.base`, `java.compiler` | `core`, `alloc`, `std` | libstdc++ 11 headers | `/usr/include/*.h` |
| files | 722 | 1,736 | 912 | 773 | 174 |
| **files with parse errors** | **0%** | **0%** | 8.7% | **76.1%** | **73.6%** |
| characters inside errors | 0% | 0% | 2.7% | 14.6% | 17.3% |
| MB/s | 7.4 | 14.8 | 8.6 | 5.4 | 7.7 |
| strings and comments found correctly with `[was x]` injected after every name | 600 of 600 | 600 of 600 | 583 of 600 | 44 of 44 | not measured |
| invalid samples **accepted** | **5 of 7** | 3 of 5 | 2 of 5 | 1 of 5 | not measured |
| wasm size | 0.46 MB | 0.41 MB | 1.1 MB | 3.4 MB | 0.63 MB |

The runtime adds 0.21 MB.

- **Python:** definition names agree with CPython's `ast` in 722 of 722 files.
- **Rust:** the first nine failures examined are mostly nightly-only syntax used inside `std` (`pub macro`, `impl const`). One is stable syntax the grammar doesn't know (`unsafe extern`, Rust 1.82).
- **C and C++:** system headers are a worst case, but macros in declaration position are normal in real C++.
- **Go:** not measured. Nothing Go-specific was executed in this research.

## Why tolerance is dangerous here

An outline edit that dedents a placeholder to an invalid level:

```python
class A:
    def f(self):
        …
    def g(self):
  …
```

With the stand-in applied, tree-sitter reports **no error** for this. CPython rejects it. husk would go on to build a model from a tree that is a guess, and compare that guess with the base.

`class C:` followed by an unindented `pass` is accepted too.

## Tokens can be missing

A6 makes "formatting" mean "what the token stream leaves out", so a token the parser drops is an edit husk silently ignores (F15 again). Checked by looking for non-whitespace code characters that no leaf covers, on the files that parse without errors:

| | Python | Java | C | C++ | Rust |
|---|---|---|---|---|---|
| files checked | 722 | 1,736 | 46 | 185 | 833 |
| files with dropped characters | 0 | 0 | 0 | 0 | **39** |

Covering every character is necessary and not sufficient: tree-sitter-java can also swallow a whole method into a text block without an error node (see `java.md`), which this test doesn't see. Structure has to be compared with a reference parser as well.

In Rust, `$($x:expr),*` and `$($x:expr);*` give **identical** leaf tokens, and they mean different things. tree-sitter can't be Rust's token source. Every frontend needs this coverage test in the conformance suite.

## A strict validator for Python without Python

Ruff's parser is published as WebAssembly (`@astral-sh/ruff-wasm-nodejs` 0.17.7, MIT, 10.2 MB).

- It starts in 43 ms, and checking the standard library (643 UTF-8 files, tests excluded) took 548 ms with **0 false rejections**.
- It rejects both examples above, and raw markers.
- On 14 tricky samples it agrees with CPython on 11. The three it accepts, with lint rules switched off, are context errors (`return` and `await` outside a function, two starred targets). None can be introduced by an edit that husk would otherwise allow.
- It reports UTF-16 offsets on request and exposes a token stream with comments.

This shows Q13's recommendation is achievable for Python: read with nothing installed, get the same output on every machine.

## Consequences for the contract

- `SyntaxFrontend.parse` must be **strict**: its problems are complete, and a tree that came from error recovery is never returned as a success. `06a` doesn't say this. C and C++ can't meet that literally (2 of 19 real files parse cleanly), so there it has to mean *no new problems compared with the pristine rendering, per item* (`cfamily.md` C8).
- Parser and grammar versions are part of `fingerprint`, because they change output. With refresh rule A7 this is safe: an upgrade makes edited sections conflict and never discards them.
- Package size becomes a decision. Frontends for all five languages are in the order of 15 to 25 MB (an estimate: the Go and Rust parsers were not built), against roughly 23 MB for the `typescript` dependency today. Lazy loading keeps start-up unaffected.
