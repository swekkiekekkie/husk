/**
 * Residual references (design §7.3): mentions of old names and old module paths that a type
 * checker cannot see. Reported as warnings, never edited.
 *  - string literals in code: an old symbol name (DI tokens, reflection, test titles), or a module
 *    specifier in a call (`vi.mock`, `jest.mock`, `import()`, `require`) that pointed at a renamed
 *    file or at a module declarations were moved out of;
 *  - other text files (docs, JSON, YAML, HTML): old symbol names and old file paths.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import type { Diagnostic } from "../backend-api/model.ts";
import type { Workspace } from "../engine/workspace.ts";
import { parseSource } from "../backends/typescript/syntax/ast.ts";
import type { Plan } from "../core/plan/plan.ts";

const TEXT_EXT = /\.(md|mdx|json|jsonc|ya?ml|html?|txt|toml)$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".turbo"]);
const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"]);
const LIMIT = 25;

const stripExt = (p: string) => p.replace(/\.(d\.)?(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function residualReferences(ws: Workspace, plan: Plan, opts: { outlineDir: string }): Diagnostic[] {
  const out: Diagnostic[] = [];
  const add = (file: string, line: number, message: string) => {
    if (out.length < LIMIT) out.push({ severity: "warning", code: "residual-reference", message, file, line, col: 1 });
  };

  // Old symbol names worth searching for (very short names would only produce noise).
  const oldNames = new Map<string, string>(); // old → new
  for (const op of plan.ops) if (op.op === "rename" && op.name.length >= 4) oldNames.set(op.name, op.to);
  // Modules whose path changed or that lost declarations.
  const oldPaths = new Map<string, string>(); // old path → note
  for (const op of plan.ops) {
    if (op.op === "renameFile") oldPaths.set(op.from, `was renamed to ${op.to}`);
    if (op.op === "move" && !oldPaths.has(op.file)) oldPaths.set(op.file, `had declarations moved out (e.g. ${op.name} → ${op.to})`);
  }
  if (oldNames.size === 0 && oldPaths.size === 0) return out;
  const nameRe = oldNames.size > 0 ? new RegExp(`\\b(${[...oldNames.keys()].map(escape).join("|")})\\b`) : undefined;
  const renamedFrom = new Map(ws.renames.map((r) => [r.to, r.from]));

  // Code: string literals.
  const files = ws
    .program()
    .getSourceFiles()
    .filter((f) => !f.isDeclarationFile && !f.fileName.includes("/node_modules/"))
    .map((f) => ws.rel(f.fileName))
    .filter((p) => !p.startsWith("..") && ws.exists(p));
  for (const file of files) {
    const sf = parseSource(file, ws.read(file));
    const origDir = posix.dirname(renamedFrom.get(file) ?? file);
    const visit = (n: ts.Node): void => {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) return; // handled by husk
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        const v = n.text;
        const call = n.parent && ts.isCallExpression(n.parent) ? n.parent.expression.getText(sf) : n.parent && ts.isImportTypeNode(n.parent) ? "import" : undefined;
        if (v.startsWith(".") && call !== undefined) {
          const target = stripExt(posix.normalize(posix.join(origDir, v)));
          for (const [p, note] of oldPaths) {
            // `./dir` also names `dir/index.*`
            if (stripExt(p) === target || stripExt(p) === `${target}/index`) {
              add(file, line, `${call}("${v}") refers to ${p}, which ${note}; husk does not edit strings, so check it`);
            }
          }
        } else if (nameRe) {
          const m = nameRe.exec(v);
          if (m) add(file, line, `the string "${v.length > 60 ? `${v.slice(0, 60)}…` : v}" mentions ${m[1]}, which was renamed to ${oldNames.get(m[1]!)}`);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  // Other text files.
  const pathRes = [...oldPaths.keys()].map((p) => ({ p, re: new RegExp(`(^|[^\\w/.-])(\\./)?${escape(stripExt(p))}(\\.\\w+)?\\b`) }));
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir)) {
      if (out.length >= LIMIT) return;
      const abs = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (SKIP_DIRS.has(name) || r === opts.outlineDir) continue;
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs, r);
      else if (TEXT_EXT.test(name) && !LOCKFILES.has(name) && st.size < 1_000_000) {
        const lines = readFileSync(abs, "utf8").split("\n");
        lines.forEach((l, i) => {
          const m = nameRe?.exec(l);
          if (m) add(r, i + 1, `${r} mentions ${m[1]}, which was renamed to ${oldNames.get(m[1]!)}`);
          for (const { p, re } of pathRes) if (re.test(l)) add(r, i + 1, `${r} mentions ${p}, which ${oldPaths.get(p)}`);
        });
      }
    }
  };
  walk(ws.root, "");
  if (out.length >= LIMIT) out.push({ severity: "warning", code: "residual-reference", message: `(stopped after ${LIMIT} possible residual references)` });
  return out;
}
