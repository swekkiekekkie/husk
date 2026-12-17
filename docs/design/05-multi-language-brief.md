# 05 — Multi-language brief

> This captures what the project owner asked for on 2026-12-17, in the same way `00-brief.md` does for v1. Nothing here is a design decision of mine; those start in `06-multi-language-architecture.md`.

## One-line summary

Generalize husk from a JavaScript/TypeScript tool into one that works on many programming languages, starting with Python.

## Decided by the owner

- **One central codebase, one backend per language.** Not one package, and not one command, per language.
- **Python is the first new language.** The rest of the target set is to be decided together, from a proposal.
- **No home-grown parsers.** As with TypeScript, backends build on what exists.
- **This session is planning only.** Documents may be written and edited; code does not change.

## The three parts

### 1. Generalize the interfaces

Change the current interfaces so that they can support a multitude of languages.

### 2. A technical design per language

For each language in the target set, in this order:

1. **Pin down the requirements:**
   - the exact language semantics;
   - the import and export rules;
   - the framework or method that couples files. For a language like C++, this may mean reading and writing several build systems.
2. **Then investigate what exists to build on,** for every artifact that matters in that language: source code, build configuration, and so on.

### 3. UX (low priority)

- How to deal with multi-language repositories.
- A CLI that mirrors git more closely. For example, `husk status` in place of `husk outline` followed by `husk plan`: it regenerates if needed, then reports on that and on any edits made to the husk (the refactoring plan).
- Other UX improvements, to be discussed.

## Order of work

1. Context gathering.
2. Part 1.
3. Agree on the language set (proposal welcome).
4. Part 2, in parallel with the owner's review of part 1, as far as it doesn't depend on that review's outcome.
5. Part 3.

## Owner decisions (message 20)

- **Language set (Q17):** Python, Go, Rust, C/C++ and Java. Research may start.
- **Part 1 is still under review and not approved.**
- **The bugs found in S5 are deferred.** They are not the goal of this session.
- **"Top-level declarations only" is husk's current scope, not a permanent one.** It might change. The owner considers the full implications not yet clear, and wants this to be absolutely clear to anyone designing on top of it.

## Owner decisions (message 21)

- **The design is accepted**, as far as the owner has read: "everything up to the python document". No objections.
- **The recommendations on the open questions are accepted.** This covers Q10–Q16, Q18–Q26 and the Python questions, P-Q1 included. The questions inside the Go, Rust, Java and C/C++ documents are not counted as decided, because those documents haven't been read yet.
- **N0 may be implemented**: the 0.1.x fixes as scoped by Q15 (F1, F2, F7, F9–F11, F13). The owner reviews afterwards. This replaces the deferral in message 20.
