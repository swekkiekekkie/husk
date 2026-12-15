/**
 * Spike S1 — what does TypeScript's "Move to file" refactor handle when driven programmatically?
 * Run: node spikes/s1-move-to-file.ts
 * Findings are recorded in docs/spikes/s1-move-to-file.md.
 */
import ts from "typescript";

type Files = Record<string, string>;

function makeService(files: Files, options: ts.CompilerOptions) {
  const versions = new Map<string, number>();
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => Object.keys(files),
    getScriptVersion: (f) => String(versions.get(f) ?? 0),
    getScriptSnapshot: (f) => {
      if (f in files) return ts.ScriptSnapshot.fromString(files[f]!);
      const text = ts.sys.readFile(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => "/",
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => f in files || ts.sys.fileExists(f),
    readFile: (f) => files[f] ?? ts.sys.readFile(f),
    directoryExists: (d) => Object.keys(files).some((f) => f.startsWith(d + "/")) || ts.sys.directoryExists(d),
    getDirectories: () => [],
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  return { service, files, versions };
}

function applyEdits(files: Files, edits: readonly ts.FileTextChanges[]) {
  // Several FileTextChanges may target the same file; all spans refer to the ORIGINAL text.
  const byFile = new Map<string, ts.TextChange[]>();
  for (const fe of edits) byFile.set(fe.fileName, [...(byFile.get(fe.fileName) ?? []), ...fe.textChanges]);
  for (const [fileName, changes] of byFile) {
    let text = files[fileName] ?? "";
    // stable: for equal starts keep original order (insertions at same point)
    const sorted = changes.map((c, i) => ({ c, i })).sort((a, b) => b.c.span.start - a.c.span.start || b.i - a.i);
    for (const { c } of sorted) text = text.slice(0, c.span.start) + c.newText + text.slice(c.span.start + c.span.length);
    files[fileName] = text;
  }
  if (process.env.RAW) console.log(JSON.stringify(edits, null, 1));
}

function moveToFile(files: Files, file: string, declText: string, targetFile: string, options: ts.CompilerOptions = {}) {
  const { service } = makeService(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    ...options,
  });
  const start = files[file]!.indexOf(declText);
  if (start < 0) throw new Error("decl not found");
  const range = { pos: start, end: start + declText.length };
  const prefs: ts.UserPreferences = { allowTextChangesInNewFiles: true };
  const applicable = service.getApplicableRefactors(file, range, prefs, undefined, undefined, true);
  const names = applicable.flatMap((r) => r.actions.map((a) => `${r.name}/${a.name}`));
  const edits = service.getEditsForRefactor(file, ts.getDefaultFormatCodeSettings("\n"), range, "Move to file", "Move to file", prefs, { targetFile });
  const out = { ...files };
  if (edits) applyEdits(out, edits.edits);
  return { names, out };
}

function show(title: string, r: { names: string[]; out: Files }, before: Files) {
  console.log(`\n=== ${title}`);
  console.log(`refactors offered: ${r.names.join(", ")}`);
  for (const [f, t] of Object.entries(r.out)) {
    if (before[f] === t) continue;
    console.log(`--- ${f}\n${t.trimEnd()}`);
  }
}

function caseRun(title: string, files: Files, file: string, decl: string, target: string, opts?: ts.CompilerOptions) {
  try {
    show(title, moveToFile(files, file, decl, target, opts), files);
  } catch (e) {
    console.log(`\n=== ${title}\nTHREW: ${(e as Error).message}`);
  }
}

// 1. Named + aliased + type imports, moved decl uses private helper, into an existing file
caseRun(
  "1 named/aliased/type importers; private helper; existing target",
  {
    "/src/a.ts": `function helper(x: number) { return x * 2; }\n\n/** Doubles. */\nexport function foo(x: number): number { return helper(x); }\n\nexport type T = { a: number };\n\nexport const usesFoo = () => foo(1);\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/c.ts": `import { foo, type T } from "./a";\nimport { foo as f2 } from "./a";\nexport const r: T = { a: foo(1) + f2(2) };\n`,
  },
  "/src/a.ts",
  `/** Doubles. */\nexport function foo(x: number): number { return helper(x); }`,
  "/src/b.ts",
);

// 2. Namespace import
caseRun(
  "2 namespace import",
  {
    "/src/a.ts": `export function foo() { return 1; }\nexport function bar() { return 2; }\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/c.ts": `import * as A from "./a";\nexport const r = A.foo() + A.bar();\n`,
  },
  "/src/a.ts",
  `export function foo() { return 1; }`,
  "/src/b.ts",
);

// 3. Barrel re-exports
caseRun(
  "3 barrel re-exports",
  {
    "/src/a.ts": `export function foo() { return 1; }\nexport function bar() { return 2; }\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/index.ts": `export { foo, bar } from "./a";\n`,
    "/src/star.ts": `export * from "./a";\n`,
    "/src/c.ts": `import { foo } from "./index";\nexport const r = foo();\n`,
  },
  "/src/a.ts",
  `export function foo() { return 1; }`,
  "/src/b.ts",
);

// 4. Default export
caseRun(
  "4 default export",
  {
    "/src/a.ts": `export default function foo() { return 1; }\nexport const x = 1;\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/c.ts": `import foo, { x } from "./a";\nexport const r = foo() + x;\n`,
  },
  "/src/a.ts",
  `export default function foo() { return 1; }`,
  "/src/b.ts",
);

// 5. .js extensions (NodeNext) and path alias
caseRun(
  "5 NodeNext .js extensions",
  {
    "/src/a.ts": `export function foo() { return 1; }\nexport const x = 1;\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/c.ts": `import { foo, x } from "./a.js";\nexport const r = foo() + x;\n`,
  },
  "/src/a.ts",
  `export function foo() { return 1; }`,
  "/src/b.ts",
  { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
);

caseRun(
  "6 path alias",
  {
    "/src/util/a.ts": `export function foo() { return 1; }\nexport const x = 1;\n`,
    "/src/util/b.ts": `export const existing = 1;\n`,
    "/src/feature/c.ts": `import { foo, x } from "@/util/a";\nexport const r = foo() + x;\n`,
  },
  "/src/util/a.ts",
  `export function foo() { return 1; }`,
  "/src/util/b.ts",
  { baseUrl: "/", paths: { "@/*": ["src/*"] } },
);

// 7. New target file
caseRun(
  "7 new target file",
  {
    "/src/a.ts": `import { dep } from "./dep";\nexport function foo() { return dep(); }\nexport const x = foo();\n`,
    "/src/dep.ts": `export function dep() { return 1; }\n`,
    "/src/c.ts": `import { foo } from "./a";\nexport const r = foo();\n`,
  },
  "/src/a.ts",
  `export function foo() { return dep(); }`,
  "/src/new.ts",
);

// 8. Rename: does findRenameLocations cover {@link}?
{
  const files: Files = {
    "/src/a.ts": `export function foo() { return 1; }\n/** See {@link foo} and @see foo */\nexport const y = foo();\n`,
    "/src/c.ts": `import { foo } from "./a";\n/** uses {@link foo} */\nexport const r = { foo };\n`,
  };
  const { service } = makeService(files, { strict: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler });
  const pos = files["/src/a.ts"]!.indexOf("foo");
  const locs = service.findRenameLocations("/src/a.ts", pos, false, false, { providePrefixAndSuffixTextForRename: true }) ?? [];
  console.log("\n=== 8 rename locations (incl. JSDoc links?)");
  for (const l of locs) {
    const t = files[l.fileName]!;
    const line = t.slice(0, l.textSpan.start).split("\n").length;
    console.log(`${l.fileName}:${line} '${t.slice(l.textSpan.start, l.textSpan.start + l.textSpan.length)}' prefix=${JSON.stringify(l.prefixText ?? "")} suffix=${JSON.stringify(l.suffixText ?? "")}`);
  }
}

// 9. Range starting at the declaration keyword (doc comment as leading trivia)
caseRun(
  "9 range without doc comment",
  {
    "/src/a.ts": `export const keep = 1;\n\n/** Doubles. */\nexport function foo(x: number): number { return x * 2; }\n`,
    "/src/b.ts": `export const existing = 1;\n`,
  },
  "/src/a.ts",
  `export function foo(x: number): number { return x * 2; }`,
  "/src/b.ts",
);

// 10. Type-only importers + moving two declarations at once
caseRun(
  "10 import type + multi-decl range",
  {
    "/src/a.ts": `export interface User { id: string }\nexport type Id = User["id"];\nexport const keep = 1;\n`,
    "/src/b.ts": `export const existing = 1;\n`,
    "/src/c.ts": `import type { User, Id } from "./a";\nimport { keep } from "./a";\nexport const u: User | Id | number = keep;\n`,
  },
  "/src/a.ts",
  `export interface User { id: string }\nexport type Id = User["id"];`,
  "/src/b.ts",
);
