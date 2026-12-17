# Spike S6 — Why the tests didn't catch the N0 bugs

Date: 2026-12-17. Question from the owner: why were these bugs not caught by our testing approach?
Method: experiments on a copy of 0.1.0 (`1d737ce`), not recollection. This replaces the short explanation at the end of S5 §2, which was right and incomplete.

## 1. The answer

**The tests checked that husk does what its author had imagined. Nothing looked for what the author hadn't imagined.** The author of the design, code, test plan, tests, reviewed goldens and safety claims was one and the same: Claude. Every commit of 0.1.0 carries its co-author line. One set of assumptions went into all six.

It was not a lack of coverage, and mostly not a lack of oracles:

1. **The buggy lines all ran** (§2).
2. **The oracles would have fired in 9 of 10 cases, had anyone written the input** (§3).
3. **The generators excluded exactly those inputs** (§4).
4. **In three places the tests themselves were wrong** (§5).
5. **Safeguards that the testing plan promised were not built, and the release didn't notice** (§6).

## 2. Coverage was not the problem

Each buggy line was instrumented and the 720 tests of 0.1.0 were run. All passed.

| Bug | Line | Executions |
|---|---|---|
| F1 | reorder stores content by name | 35 |
| F1 | member reorder | 2 |
| F2 | lookup by name returns the first | 31 |
| F7 | lossy decode | 13,263 |
| F9, F10, F11 | the unguarded final write | 57 |
| F13 | "stale means discard" | 5 |

A coverage gate would have reported all of them as tested.

## 3. The oracles were mostly good enough

Each bug's input was given to the unmodified fixture oracles, with the golden recorded from the buggy output (the worst case: an author who accepts what husk printed).

| Input | Caught by |
|---|---|
| F1 items | O2 type check, O3 closure |
| F1 members | O3 |
| F1 enum | apply's diagnostics, O2 |
| F2 move, doc, setter doc | O3 |
| F9 into `.git`, outside the root | O3 |
| F9 code injection | O2, O3 |
| **F7** | **nothing** |

But O3, the strongest one, ran only inside 59 hand-written fixtures. It was not in `husk apply` and not in the refactor monkey.

## 4. The inputs couldn't reach the bugs

- **The property test excluded them in its definition.** P5 in the testing plan reads "where names are globally unique". Its generator used eight distinct function names. F1 and F2 need a repeated name.
- **The corpus has none.** Its 398 files contain 0 repeated top-level names, 0 repeated members, 1 class with an accessor pair, 3 enums, 0 non-UTF-8 files and 0 CRLF files. "Real code" was mistaken for "varied code".
- **The monkey never makes the edits.** It renames, moves, reorders top-level items and renames files. It never edits a doc, toggles an export, reorders members or writes an unusual path. F2 by doc edit and the enum corruption were out of reach whatever the corpus held.
- **Nobody was an adversary.** The failure classes in the testing plan are all accidents. "symlink", "untrusted", "outside the", "encoding", "UTF-8" and ".git" occur 0 times in both the technical design and the testing plan. Outlines were treated as the user's own input, though they are committed and written by agents.

Inputs alone would have been enough. A generator of small programs with repeated names and mixed separators, judged by an oracle that only knows the requested edit, found that 0.1.0 writes a wrong or broken result in 156 of 2,272 valid programs (6.9%). These are adversarially shaped programs, so this is not a failure rate on real code.

## 5. Where the tests were wrong

- **F13 was asserted.** The design said refresh "refuses to clobber pending edits". M1 changed that for stale sections ("to revisit if it bites") and added a test named *"a stale section is regenerated even if it was edited"*. M7 then wrote "Refreshing never loses your work" in the user docs. A green test and a public promise said opposite things, and nothing compares the two.
- **F11 was tested in the safe half.** The fault hook fails while temp files are written, when nothing can have changed yet. The dangerous step is the renames after that. The test is named *atomicity*, so the claim looked proven.
- **F7 was invisible by construction.** The harness decoded both trees as UTF-8 before comparing. A file and its corrupted copy decode to the same string.
- **F10 was inexpressible.** A fixture is a project root, and the "untouched files" oracle only walks inside it.

## 6. Promised and not built

| Testing plan | 0.1.0 |
|---|---|
| monkey checks O3 and O7 | type errors, crashes, idempotence |
| 1,000 clean seeds before M6 is done | about 600, in M7 |
| every diagnostic code has an `errors/` fixture, checked by a script | 45 of 56 have none, and there is no script |
| every move and eval-order fixture has a `run.ts` | 16 of 19 move fixtures |
| O6 reversal | not built |
| Windows CI, a CRLF fixture family | neither |
| corpus with a JS-only project, a monorepo and path aliases | four small to mid-size TypeScript libraries |

The owner waived the performance budgets and nothing else. The rest fell away silently: the milestone gates were a table in a document, and the release was judged by "720 tests pass".

## 7. It happened again while fixing this

- The first version of the N0 fixes passed its new regression tests, the old suite and the corpus.
- A differential fuzz then found a regression in it.
- A reviewer without the author's context then found holes in **five of the seven fixes**, one of them new corruption. 39 of the 41 tests written from that report failed.
- Its second pass found that the fixes for those had opened further holes, among them a lost edit and broken output. All 11 tests written from that report failed.
- Its third pass found one more serious problem: a refinement made after the first pass wrote code that type-checks and fails to load. The refinement was removed.

So the main lesson is not "write more tests". The author's tests converge on the author's model, however many there are.

## 8. What to change

Done with N0:
- The fixture harness compares bytes.
- `test/regressions/` has property tests for repeated names, paths and refresh, fault injection at every step of the swap, and cases that look outside the project root.

Proposed for the multi-language testing plan, not done:

1. **The checks run in `apply` and in the monkey,** not only in fixtures (N2 already plans this for closure and conservation).
2. **Generate by feature:** repeated names, every separator style, encodings, line endings, hostile paths, for every op. The corpus complements this and can't replace it.
3. **An oracle that shares no code with husk,** told only the requested edit, run differentially against the last release.
4. **Every promise in the user docs names the test that would fail if it were false.**
5. **A threat model per input:** outline, config, file tree, tool output.
6. **An adversarial review by someone who didn't write the code is a release gate,** repeated until a pass finds nothing serious.
7. **Gates are scripts in CI.** A planned check that isn't built is a visible failure.
