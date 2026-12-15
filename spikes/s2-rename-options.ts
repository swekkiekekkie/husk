/**
 * Spike S2b — which findRenameLocations preferences give husk's intended semantics?
 * Run: node spikes/s2-rename-options.ts
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { applyEdits, Workspace } from "../src/engine/workspace.ts";

const files: Record<string, string> = {
  "a.ts": "export function foo() { return 1; }\nconst local = foo();\nexport { local };\nexport interface Row { name: string }\n",
  "b.ts": 'import { foo } from "./a";\nimport { foo as aliased } from "./a";\nexport const o = { foo };\nexport const r = foo() + aliased();\n',
  "c.ts": 'import type { Row } from "./a";\nexport function f(row: Row) { const { name } = row; return { name }; }\n',
  "d.ts": 'export { foo } from "./a";\nexport { foo as fooAgain } from "./a";\n',
};
const root = mkdtempSync(join(tmpdir(), "husk-spike-"));
for (const [p, t] of Object.entries(files)) {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), t);
}

function run(label: string, prefs: ts.UserPreferences, file: string, needle: string, to: string) {
  const ws = new Workspace({ root, sources: Object.keys(files) });
  const pos = ws.read(file).indexOf(needle);
  const locs = ws.service.findRenameLocations(ws.abs(file), pos, false, false, prefs) ?? [];
  const byFile = new Map<string, { start: number; end: number; text: string }[]>();
  for (const l of locs) {
    const rel = ws.rel(l.fileName);
    byFile.set(rel, [...(byFile.get(rel) ?? []), { start: l.textSpan.start, end: l.textSpan.start + l.textSpan.length, text: `${l.prefixText ?? ""}${to}${l.suffixText ?? ""}` }]);
  }
  console.log(`\n=== ${label}`);
  for (const [f, edits] of byFile) console.log(`--- ${f}\n${applyEdits(ws.read(f), edits).trimEnd()}`);
}

for (const [label, prefs] of [
  ["prefix/suffix ON (aliases)", { providePrefixAndSuffixTextForRename: true }],
  ["prefix/suffix ON, useAliasesForRenames OFF (not a public option: same as above)", { providePrefixAndSuffixTextForRename: true, useAliasesForRenames: false } as ts.UserPreferences],
  ["prefix/suffix OFF", { providePrefixAndSuffixTextForRename: false }],
] as const) {
  run(`foo → bar; ${label}`, prefs, "a.ts", "foo", "bar");
  run(`Row.name → title; ${label}`, prefs, "a.ts", "name", "title");
}
rmSync(root, { recursive: true, force: true });

// Cascade: can we find the consumers of a re-exported / list-exported name from the specifier?
{
  const root2 = mkdtempSync(join(tmpdir(), "husk-spike-"));
  const f2: Record<string, string> = {
    "a.ts": "export function foo() { return 1; }\nconst local = 1;\nexport { local };\n",
    "d.ts": 'export { foo } from "./a";\n',
    "e.ts": 'import { foo } from "./d";\nimport { local } from "./a";\nexport const x = foo() + local;\n',
  };
  for (const [p, t] of Object.entries(f2)) writeFileSync(join(root2, p), t);
  const ws = new Workspace({ root: root2, sources: Object.keys(f2) });
  for (const [file, needle, label] of [["d.ts", "foo", "from re-export specifier"], ["a.ts", "local }", "from local export specifier"], ["a.ts", "local =", "from declaration"]] as const) {
    const locs = ws.service.findRenameLocations(ws.abs(file), ws.read(file).indexOf(needle), false, false, { providePrefixAndSuffixTextForRename: true }) ?? [];
    console.log(`\n=== cascade ${label}`);
    for (const l of locs) console.log(`${ws.rel(l.fileName)}@${l.textSpan.start} '${ws.read(ws.rel(l.fileName)).slice(l.textSpan.start, l.textSpan.start + l.textSpan.length)}' prefix=${JSON.stringify(l.prefixText ?? "")} suffix=${JSON.stringify(l.suffixText ?? "")}`);
  }
  rmSync(root2, { recursive: true, force: true });
}
