/**
 * `husk apply --verify` (design §7.3): type errors after the refactor must be a subset of the
 * type errors before it, for the affected files (changed files and the files that import them)
 * or, with --verify=full, the whole project. Runs on the in-memory result, before writing.
 */
import ts from "typescript";
import type { Diagnostic } from "../backend-api/model.ts";
import { Workspace } from "../engine/workspace.ts";
import { resolveSpecifier } from "./imports.ts";

export type VerifyMode = "affected" | "full";

function projectFiles(ws: Workspace): string[] {
  return ws
    .program()
    .getSourceFiles()
    .filter((f) => !f.isDeclarationFile && !f.fileName.includes("/node_modules/"))
    .map((f) => ws.rel(f.fileName))
    .filter((p) => !p.startsWith(".."));
}

/** Type errors of one file as "TS<code> <message>" strings (positions dropped). */
function errorsOf(ws: Workspace, file: string): string[] {
  const sf = ws.program().getSourceFile(ws.abs(file));
  if (!sf) return [];
  return [...ws.program().getSyntacticDiagnostics(sf), ...ws.program().getSemanticDiagnostics(sf)]
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

function located(ws: Workspace, file: string, key: string): string {
  const sf = ws.program().getSourceFile(ws.abs(file))!;
  const d = [...ws.program().getSyntacticDiagnostics(sf), ...ws.program().getSemanticDiagnostics(sf)].find((x) => `TS${x.code} ${ts.flattenDiagnosticMessageText(x.messageText, " ")}` === key);
  if (!d?.start) return `${file}: ${key}`;
  const lc = sf.getLineAndCharacterOfPosition(d.start);
  return `${file}:${lc.line + 1}:${lc.character + 1}: ${key}`;
}

export function verifyTypes(after: Workspace, opts: { tsconfig: string; sources: string[]; mode: VerifyMode }): Diagnostic[] {
  const before = new Workspace({ root: after.root, tsconfig: opts.tsconfig, sources: opts.sources });
  const renamedFrom = new Map(after.renames.map((r) => [r.to, r.from]));
  const changed = new Set([...after.changes()].filter(([, t]) => t !== null).map(([p]) => p));

  let files: string[];
  if (opts.mode === "full") files = projectFiles(after);
  else {
    const set = new Set(changed);
    for (const f of projectFiles(after)) {
      if (set.has(f)) continue;
      const imports = ts.preProcessFile(after.read(f), true, true).importedFiles;
      if (imports.some((i) => {
        const r = resolveSpecifier(after, f, i.fileName);
        return r !== undefined && changed.has(r);
      })) set.add(f);
    }
    files = [...set].sort();
  }

  const fresh: string[] = [];
  for (const f of files) {
    const was = renamedFrom.get(f) ?? f;
    const old = before.exists(was) ? errorsOf(before, was) : [];
    const now = errorsOf(after, f);
    const remaining = [...old];
    for (const e of now) {
      const i = remaining.indexOf(e);
      if (i >= 0) remaining.splice(i, 1);
      else fresh.push(located(after, f, e));
    }
  }
  if (fresh.length === 0) return [];
  return [
    {
      severity: "error",
      code: "verify-failed",
      message: `the refactor would introduce ${fresh.length} type error(s); nothing was written:\n${fresh.slice(0, 20).map((e) => `    ${e}`).join("\n")}${fresh.length > 20 ? "\n    …" : ""}`,
      fix: "adjust the outline (often a name clash husk could not see), or run without --verify to apply anyway",
    },
  ];
}
