# Diagnostics reference

Every message husk prints has a code. Errors stop the command, and nothing is written. Warnings and notes are informational, except risk warnings, which [must be accepted](safety.md#accepting-risks) in strict mode.

Each message includes a `fix:` line with what to do. This page adds context.

## Reading the outline

| Code | Meaning | What to do |
|---|---|---|
| `syntax` | The outline isn't valid TypeScript, apart from `[was …]` and `…`. | Fix the syntax at the reported location. |
| `malformed-was` | A `[was` marker isn't of the form `[was name]` or `[was path:name]`. | Write `newName[was oldName]`. |
| `was-misplaced` | A `[was …]` marker isn't directly after a declaration, member or parameter name. | Put it right after the *new* name. |
| `outside-section` | Code appears before the first `// @file` header. | Move it into the section of the file it belongs to. |
| `bad-section-header` | A `// @file` line can't be read, or a renamed section has no hash. | Use `// @file <path> #<hash>`, `// @file <new> [was <old>] #<hash>`, or `// @file <path>` for a new file. |
| `duplicate-section` | Two sections describe the same file. | Merge them. |
| `import-ignored` (warning) | An `import` line in an outline. | Remove it. husk manages imports. |
| `reexport-in-body` | An `export … from` statement in an outline. | Remove it. Re-exports are listed in the read-only `// @reexports` line. |
| `no-outlines` | There are no outline files. | Run `husk outline`. |
| `unreadable-file` | A file isn't UTF-8, or a line of its code would read as one of husk's own (`// @file …`). Its section has no outline, only the reason; editing it is refused. | Make the change in the code. To get an outline, convert the file to UTF-8 or change that line. |
| `outline-unreadable` | `husk outline` can't tell which sections hold edits, because an outline file has errors. | Fix the errors (see `husk plan`), or `husk outline --force` to discard edits. |

## Planning

| Code | Meaning | What to do |
|---|---|---|
| `stale-section` | The source file changed after this section was generated. | Run `husk outline`. An untouched section is refreshed; for an edited one, see `section-conflict`. |
| `section-conflict` (warning) | `husk outline` kept a section: it has edits (or may have, if husk 0.1.0 wrote it), and its source changed or is gone. | Note the edits, delete the section, run `husk outline`, redo them. `husk reset` discards all edits at once. |
| `no-backend` | A section is for a file husk has no language for (`// @file notes.md`). | Outline sections are for the project's source files; remove it. |
| `unknown-file` | A section refers to a file that doesn't exist. | Regenerate outlines; check the path. |
| `new-file-exists` | A section without a hash (a new file) uses the path of an existing file. | Restore the header with its hash, or choose a new path. |
| `file-rename-conflict` | A file would be renamed to a path that already exists. | Choose a free path. |
| `reexports-edited` | The `// @reexports` line was changed. | Restore it. |
| `create-unsupported` | A declaration or member in the outline matches nothing in the code. | If it's a rename, add `[was oldName]`; otherwise remove it. |
| `delete-unsupported` | A declaration or member is missing from a section. | Restore it. If the outline was cut short, `husk reset` and redo the edits. |
| `unknown-was` | `[was X]` names something that doesn't exist. | Use the name as it is in the code. |
| `ambiguous-was` | `[was X]`, and several files declare `X`, or one file declares it several times and nothing else tells which one is meant. | Qualify it: `[was path/to/file.ts:X]`, and count if needed: `[was path/to/file.ts:X~2]` is the second `X` in that file. See [repeated names](outline-format.md#how-husk-matches-declarations). |
| `ambiguous-move` | A moved declaration's name exists in several files that also lost it, or several times in one. | Qualify it: `name[was path/to/file.ts:name]`, counting if needed (`~2`). |
| `duplicate-claim` | Two declarations claim the same original declaration. | Remove one of them, or one of the markers. |
| `rename-needs-was` | One of several names in a declaration was changed without a marker. | Add `[was oldName]`. |
| `was-mismatch` | A `[was]` marker disagrees with what's there (e.g. a parameter's old name, or overloads disagreeing). | Correct or remove the marker. |
| `unsupported-edit` | Something other than names, docs, `export`, position or file changed: a type, an initializer, a body. | Restore the original text, which the message quotes. |
| `signature-change-unsupported` | Parameters were added, removed or reordered. | Keep the parameter list; only rename parameters. |
| `stmt-edited` | A top-level statement was changed, added, removed or moved. | Statements stay where they are; restore it. |
| `inconsistent-intent` | Two edits contradict each other, e.g. a parameter renamed differently in the signature and in its `@param` tag, or members of one name (a getter and setter, overloads) renamed differently or only some of them. | Make them agree, or change only one side. |
| `pinned-file` | A pinned file would be renamed, or would lose its default export. | Leave it; see `pinnedFiles` in [Configuration](configuration.md#pinned-files). |
| `param-renamed-from-doc` (note) | A `@param` tag was renamed, so the parameter is renamed too. | Nothing. |

## Applying

| Code | Meaning | What to do |
|---|---|---|
| `name-conflict` | A rename would collide with an existing name: in scope at a reference, as a member, or with another rename. | Choose another name, or rename the existing one too. |
| `move-name-conflict` | The target file already declares that name, or already has a default export. | Rename one of them first. |
| `merged-declaration` | A rename would also rename another declaration of the same name, which TypeScript treats as the same symbol (a type and a const, merged interfaces, a function and a namespace). | Rename all of them in the outline, with the same new name, or none. |
| `move-merged-declaration` | A declaration would move without the other declarations of its name, which TypeScript treats as the same symbol. | Move all of them to the same file, or none. |
| `move-self-import` | Moved code imports from the file it moves into through an alias, a default or a namespace import, which can't stay an import there. | Import the name itself (`import { name } from …`) in the code first, then move it. |
| `move-mutable-binding` | A `let`/`var` that other code reassigns can't move: the assignment would target an import. | Move the code that assigns it along with it, or leave it. |
| `move-jsx-target` | Code with JSX can't move into a `.ts` file, or into a `.tsx` file when the project doesn't enable JSX. | Choose a `.tsx` target (or a `.ts` one). |
| `move-namespace-conflict` | A namespace import (`ns.fn()`) can't be replaced with a direct import because the name is taken. | Rename one of them first. |
| `export-in-use` | Removing `export` (or changing default/named) would break files that import it. | Keep the export. |
| `cannot-rename` (external contract) | The member implements or overrides a member of a type declared outside the project (TypeScript's lib, a dependency), also through in-project base classes. | Keep its name. |
| `cannot-export` | The export can't be changed in place (e.g. `export default` on a variable, or an `export { … }` list). | Change it by hand. |
| `cannot-reorder` (code would break) | In the new order, separators, semicolons or comments would merge or swallow declarations or members. Enum members often hit this. | Restore the order, or reorder in the code. |
| `cannot-rename`, `cannot-move`, `cannot-reorder`, `cannot-edit-doc` | husk couldn't locate the declaration, e.g. an anonymous default export. | Give it a name first, or edit by hand. |
| `dirty-tree` | Files husk would change have uncommitted modifications. | Commit or stash them, or use `--force`. |
| `verify-failed` | Type checking found new errors: with `--verify`, or automatically after renaming members of interfaces or type literals, when an object literal of that shape couldn't be reached. | See the listed errors. For structural renames: keep the name, or rename the listed properties by hand. |
| `stale-plan` | The plan doesn't fit the code as it is now. | Run `husk plan` again. |
| `excluded-file` | The refactor would edit files that aren't husk's source files (outside `include`, or excluded), e.g. a test that uses a renamed name. With `--allow-guarded` it's a warning. | If they should change too, `husk apply --allow-guarded`. Otherwise leave unchanged what they use. |
| `changed-during-apply` | A file changed on disk while husk was applying. Nothing was written. | Run `husk apply` again. |
| `write-failed` | Writing failed. husk put everything back, or the message says what it couldn't and where the originals are. | Check permissions and disk space. |
| `outline-write-failed` | The code was changed, but the outlines couldn't be regenerated. | Fix the cause, then `husk reset`. |
| `unsafe-path` | husk would write where it mustn't: outside the project, into `.git` or `node_modules`, through a link or onto a source file that is a link, or to a new path that is taken, malformed or not a source file. | Use a normal path inside the project. For files of the same repository, run husk from a root that contains them. |
| `not-utf8` | The refactor would rewrite a file that isn't UTF-8. Nothing was written. | Convert the file to UTF-8, or leave it and what it uses unchanged. |
| `export-added` (note) | husk added `export` to a declaration because moved code now imports it. | Nothing. |
| `param-propagated` (note) | A parameter rename was carried to an implementation, or skipped because that implementation used another name. | Nothing. |
| `ts-nocheck-boundary` (warning) | Code moved into or out of a file with `// @ts-nocheck`, so it is now type-checked for the first time, or no longer. | Check the new type errors, or that unchecked code is intended. |
| `namespace-reexport` (warning) | An `export * as ns from` barrel no longer contains a moved declaration. | Check that barrel's consumers. |
| `hook-failed` (warning) | A `postApply` or `postOutline` hook exited with an error, or was skipped because a file name with shell syntax would have gone into its `{files}`. husk's own changes were made. | Fix the command in `husk.config.json`, and run it by hand. |
| `residual-reference` (warning) | An old name or path appears in a string, a mock/import call, or a document. | Check and update by hand. |

## Evaluation order

See [Safety](safety.md#evaluation-order) for explanations and examples.

| Code | Severity | Meaning |
|---|---|---|
| `eval-tdz` | error | A declaration would read a variable before it's initialized while the module loads. |
| `eval-effect-order` | risk | Declarations with load-time side effects swapped order. |
| `import-cycle` | risk | A new import cycle. |
| `eval-side-effect-moved` | risk | A declaration with a load-time side effect moved to another module. |
| `risk-not-accepted` | error | Risks were reported in strict mode. Review them, then `husk apply --accept-risk`. |

## Internal errors

`internal-render` (a warning: the file is shown without an outline), `internal-edit-conflict`, `internal-lost-node`, `closure-mismatch` (the result wouldn't match the edited outline) and `unexplained-edit` (a reorder or doc edit would change more than it should) mean husk hit a bug or a syntax it doesn't support. Nothing is written. Please report them with the file or outline that triggers them.
