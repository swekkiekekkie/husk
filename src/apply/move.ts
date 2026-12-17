/**
 * Moving top-level declarations between files (design §7.2 phase 3; spike S1: husk's own mover).
 *
 * All moves are computed against ONE snapshot: interdependent declarations moving together
 * need no imports between them. Declaration text is copied verbatim (doc comments and attached
 * comments included); only imports, re-exports and `export` keywords are synthesized.
 */
import ts from "typescript";
import type { Diagnostic } from "../backend-api/model.ts";
import { itemAt, nodeAt } from "../engine/locate.ts";
import type { TextEdit, Workspace } from "../engine/workspace.ts";
import { attachedCommentStart, bindingIdentifiers, getDoc, hasModifier } from "../backends/typescript/syntax/ast.ts";
import { ImportEditor, resolveSpecifier, type Binding } from "./imports.ts";

export interface MoveRequest {
  /** Current path of the declaration (after file renames and renames). */
  file: string;
  /** An offset in the declaration's first statement, in the current text. */
  pos: number;
  to: string;
  /** Original identity, for messages. */
  label: string;
}

/** Text that a move cuts from one file and appends to another. */
export interface Transfer {
  from: { file: string; start: number; end: number };
  to: string;
  /** The edit that appends it; the text starts `offset` characters into that edit's text. */
  edit: TextEdit;
  offset: number;
  /** Offsets into the cut text where `export ` was inserted, ascending. */
  exportsAddedAt: number[];
}

export interface MoveResult {
  edits: Map<string, TextEdit[]>;
  diagnostics: Diagnostic[];
  /** Declarations that got `export` added because moved code now imports them. */
  autoExported: Array<{ file: string; name: string; reason: string }>;
  transfers: Transfer[];
}

interface Moved {
  req: MoveRequest;
  /** The first name it declares, for messages. */
  name: string;
  sf: ts.SourceFile;
  statements: ts.Statement[];
  start: number;
  end: number;
  names: string[];
  /** Every name it declares, each with its own references to rewire (F3). */
  bindings: Array<{ name: string; node: ts.Identifier; symbol: ts.Symbol | undefined }>;
  symbols: Set<ts.Symbol>;
  isDefault: boolean;
  isType: boolean;
  exportedVia: "modifier" | "list" | "no";
  autoExport: boolean;
  deps: Map<ts.Symbol, Dep>;
}

type Dep =
  | { kind: "import"; binding: ts.ImportSpecifier | ts.ImportClause | ts.NamespaceImport; valueUse: boolean }
  | { kind: "local"; statement: ts.Statement; name: string; valueUse: boolean }
  | { kind: "moved"; moved: Moved; name: string; valueUse: boolean };

function topStatement(node: ts.Node): ts.Statement | undefined {
  let n: ts.Node | undefined = node;
  while (n && n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
  return n && n.parent && ts.isSourceFile(n.parent) ? (n as ts.Statement) : undefined;
}

/**
 * True when `decl` declares a top-level binding of its module, as opposed to a member, a
 * property or a local. (Destructuring shorthand `{ value }` resolves to a property symbol.)
 */
function isTopLevelDeclaration(decl: ts.Node): boolean {
  const p = decl.parent;
  if (!p) return false;
  if ((ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl) || ts.isEnumDeclaration(decl) || ts.isModuleDeclaration(decl)) && ts.isSourceFile(p)) return true;
  let n: ts.Node = decl;
  while (ts.isBindingElement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) n = n.parent;
  return ts.isVariableDeclaration(n) && ts.isVariableDeclarationList(n.parent) && ts.isVariableStatement(n.parent.parent) && ts.isSourceFile(n.parent.parent.parent);
}

function inTypePosition(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isExpressionWithTypeArguments(n) && n.parent && ts.isHeritageClause(n.parent)) {
      return n.parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(n.parent.parent);
    }
    if (ts.isTypeNode(n)) return true;
    if (ts.isBlock(n) || ts.isStatement(n)) return false;
  }
  return false;
}

function insideJsDoc(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) if (ts.isJSDoc(n)) return true;
  return false;
}

function isTypeDeclaration(s: ts.Statement): boolean {
  return ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s);
}

function trailingEnd(text: string, end: number): number {
  const ranges = ts.getTrailingCommentRanges(text, end);
  return ranges && ranges.length > 0 ? ranges[ranges.length - 1]!.end : end;
}

/** Start of the item including its doc comment and directly attached comments (never the file header). */
function itemStart(sf: ts.SourceFile, first: ts.Statement): number {
  const doc = getDoc(sf, first);
  return Math.min(attachedCommentStart(sf, first), doc ? doc.start : first.getStart(sf));
}

/** Names bound at the top level of a file (declarations and imports). */
function topLevelNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && s.importClause) {
      if (s.importClause.name) out.add(s.importClause.name.text);
      const nb = s.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) out.add(nb.name.text);
      if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) out.add(e.name.text);
    } else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) for (const id of bindingIdentifiers(d.name)) out.add(id.text);
    } else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) {
      out.add(s.name.text);
    } else if (ts.isModuleDeclaration(s) && ts.isIdentifier(s.name)) out.add(s.name.text);
  }
  return out;
}

function declaresName(s: ts.Statement, name: string): boolean {
  if (ts.isVariableStatement(s)) return s.declarationList.declarations.some((d) => bindingIdentifiers(d.name).some((id) => id.text === name));
  if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) return s.name?.text === name;
  return ts.isModuleDeclaration(s) && ts.isIdentifier(s.name) && s.name.text === name;
}

function importLocals(s: ts.ImportDeclaration): Set<string> {
  const out = new Set<string>();
  const c = s.importClause;
  if (c?.name) out.add(c.name.text);
  const nb = c?.namedBindings;
  if (nb && ts.isNamespaceImport(nb)) out.add(nb.name.text);
  if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) out.add(e.name.text);
  return out;
}

function hasDefaultExport(sf: ts.SourceFile): boolean {
  return sf.statements.some((s) => (ts.isExportAssignment(s) && !s.isExportEquals) || hasModifier(s, ts.SyntaxKind.DefaultKeyword));
}

function localExportSpecifiers(sf: ts.SourceFile, name: string): ts.ExportSpecifier[] {
  const out: ts.ExportSpecifier[] = [];
  for (const s of sf.statements) {
    if (!ts.isExportDeclaration(s) || s.moduleSpecifier || !s.exportClause || !ts.isNamedExports(s.exportClause)) continue;
    for (const e of s.exportClause.elements) if ((e.propertyName ?? e.name).getText(sf) === name) out.push(e);
  }
  return out;
}

export function computeMoves(ws: Workspace, requests: MoveRequest[]): MoveResult {
  const result: MoveResult = { edits: new Map(), diagnostics: [], autoExported: [], transfers: [] };
  const fail = (code: string, message: string, file?: string, fix?: string) =>
    result.diagnostics.push({ severity: "error", code, message, ...(file ? { file } : {}), ...(fix ? { fix } : {}) });
  const warn = (code: string, message: string, file?: string) => result.diagnostics.push({ severity: "warning", code, message, ...(file ? { file } : {}) });

  // New target files must exist (empty) so module resolution can see them.
  for (const r of requests) if (!ws.exists(r.to)) ws.write(r.to, "");
  const program = ws.program();
  const checker = program.getTypeChecker();
  const sfOf = (file: string) => program.getSourceFile(ws.abs(file))!;

  // ── pass 1: locate ────────────────────────────────────────────────────────
  const moved: Moved[] = [];
  const bySymbol = new Map<ts.Symbol, Moved>();
  for (const req of requests) {
    const sf = sfOf(req.file);
    const top = itemAt(sf, req.pos);
    if (!top) {
      fail("cannot-move", `cannot find ${req.label} in ${req.file} (this is a husk bug, please report it)`, req.file);
      continue;
    }
    if (!top.nameNode) {
      const first = top.statements[0]!;
      if (ts.isModuleDeclaration(first) && ts.isStringLiteral(first.name)) {
        fail("cannot-move", `${req.label}: a \`declare module "…"\` augmentation applies where it is written, so it cannot be moved`, req.file, "leave it in its file");
      } else fail("cannot-move", `${req.label}: anonymous default exports cannot be moved`, req.file, "give the declaration a name first");
      continue;
    }
    const first = top.statements[0]!;
    const last = top.statements[top.statements.length - 1]!;
    const ids = ts.isVariableStatement(first) ? first.declarationList.declarations.flatMap((d) => bindingIdentifiers(d.name)) : [top.nameNode];
    const bindings = ids.map((node) => ({ name: node.text, node, symbol: checker.getSymbolAtLocation(node) }));
    const symbols = new Set(bindings.map((b) => b.symbol).filter((s): s is ts.Symbol => s !== undefined));
    const m: Moved = {
      req,
      name: top.nameNode.text,
      sf,
      statements: top.statements,
      start: itemStart(sf, first),
      end: trailingEnd(sf.text, last.end),
      names: bindings.map((b) => b.name),
      bindings,
      symbols,
      isDefault: hasModifier(first, ts.SyntaxKind.DefaultKeyword),
      isType: isTypeDeclaration(first),
      exportedVia: hasModifier(first, ts.SyntaxKind.ExportKeyword) ? "modifier" : bindings.some((b) => localExportSpecifiers(sf, b.name).length > 0) ? "list" : "no",
      autoExport: false,
      deps: new Map(),
    };
    moved.push(m);
    for (const s of symbols) bySymbol.set(s, m);
  }
  for (const m of moved) {
    const first = m.statements[0]!;
    // F1: `let`/`var` that other code assigns to can't become an import (imports are read-only).
    if (ts.isVariableStatement(first) && !(first.declarationList.flags & ts.NodeFlags.Const)) {
      for (const id of first.declarationList.declarations.flatMap((d) => bindingIdentifiers(d.name))) {
        const writes = (ws.service.getReferencesAtPosition(ws.abs(m.req.file), id.getStart(m.sf)) ?? []).filter((r) => r.isWriteAccess && !(ws.rel(r.fileName) === m.req.file && r.textSpan.start >= m.start && r.textSpan.start < m.end));
        if (writes.length > 0) {
          const w = writes[0]!;
          fail(
            "move-mutable-binding",
            `${id.text} is reassigned outside its declaration (${ws.rel(w.fileName)}); moving it would turn that assignment into an assignment to an import`,
            m.req.file,
            "keep it where it is, or move the code that assigns it along with it",
          );
        }
      }
    }
    // F6: JSX needs a JSX-capable file and project.
    let hasJsx = false;
    const findJsx = (n: ts.Node): void => {
      if (hasJsx) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) hasJsx = true;
      else ts.forEachChild(n, findJsx);
    };
    m.statements.forEach(findJsx);
    if (hasJsx && /\.(ts|mts|cts)$/.test(m.req.to)) {
      fail("move-jsx-target", `${m.req.label} contains JSX, which ${m.req.to} cannot hold`, m.req.to, `move it to a .tsx file instead (e.g. ${m.req.to.replace(/\.(m|c)?ts$/, ".tsx")})`);
    }
    if (/\.(tsx|jsx)$/.test(m.req.to) && !/\.(tsx|jsx)$/.test(m.req.file) && ws.options.jsx === undefined) {
      fail("move-jsx-target", `${m.req.to} is a JSX file, but the project's tsconfig doesn't enable JSX`, m.req.to, "move it to a .ts file instead");
    }
  }
  // One symbol, declared more than once (a type and a const, two interfaces, a function and a
  // namespace): its uses don't say which declaration they mean, so it moves whole or not at all.
  for (const m of moved) {
    for (const b of m.bindings) {
      const elsewhere = (b.symbol?.declarations ?? []).find((d) => {
        if (d.getSourceFile() !== m.sf || (d.getStart(m.sf) >= m.start && d.end <= m.end)) return d.getSourceFile() !== m.sf;
        return !moved.some((o) => o.req.to === m.req.to && o.sf === m.sf && d.getStart(m.sf) >= o.start && d.end <= o.end);
      });
      if (!elsewhere) continue;
      const line = elsewhere.getSourceFile().getLineAndCharacterOfPosition(elsewhere.getStart()).line + 1;
      fail(
        "move-merged-declaration",
        `${b.name} is declared again at ${ws.rel(elsewhere.getSourceFile().fileName)}:${line}, and TypeScript treats both as one symbol, so moving only ${m.req.label} would split it`,
        m.req.file,
        `move every declaration of ${b.name} to ${m.req.to} together, or none`,
      );
    }
  }
  if (result.diagnostics.length > 0) return result;
  const within = (m: Moved, node: ts.Node) => node.getSourceFile() === m.sf && node.getStart(m.sf) >= m.start && node.end <= m.end;
  const movedFrom = (file: string) => moved.filter((m) => m.req.file === file);
  const inAnyMoved = (node: ts.Node) => moved.some((m) => within(m, node));

  // ── pass 2: dependencies ──────────────────────────────────────────────────
  for (const m of moved) {
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !insideJsDoc(node)) {
        const p = node.parent;
        const skip =
          (ts.isPropertyAccessExpression(p) && p.name === node) ||
          (ts.isQualifiedName(p) && p.right === node) ||
          (ts.isPropertyAssignment(p) && p.name === node) ||
          (ts.isJsxAttribute(p) && p.name === node) ||
          ((ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) && p.name === node);
        if (!skip) {
          const sym = ts.isShorthandPropertyAssignment(p) && p.name === node ? checker.getShorthandAssignmentValueSymbol(p) : checker.getSymbolAtLocation(node);
          const decl = sym?.declarations?.[0];
          if (sym && decl && decl.getSourceFile() === m.sf && !within(m, decl)) {
            const valueUse = !inTypePosition(node);
            const prev = m.deps.get(sym);
            if (prev) prev.valueUse ||= valueUse;
            else {
              const st = topStatement(decl);
              const other = bySymbol.get(sym);
              if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) m.deps.set(sym, { kind: "import", binding: decl, valueUse });
              else if (other) m.deps.set(sym, { kind: "moved", moved: other, name: sym.name, valueUse });
              else if (st && isTopLevelDeclaration(decl) && !ts.isImportDeclaration(st) && !ts.isImportEqualsDeclaration(st)) m.deps.set(sym, { kind: "local", statement: st, name: sym.name, valueUse });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    for (const s of m.statements) visit(s);
  }

  const editors = new Map<string, ImportEditor>();
  const editor = (file: string) => {
    let e = editors.get(file);
    if (!e) {
      e = new ImportEditor(ws, file, sfOf(file));
      editors.set(file, e);
    }
    return e;
  };
  const raw = new Map<string, TextEdit[]>();
  const addRaw = (file: string, e: TextEdit) => raw.set(file, [...(raw.get(file) ?? []), e]);
  const exportAdded = new Set<ts.Statement>();
  const ensureExported = (file: string, st: ts.Statement, name: string, reason: string) => {
    const sf = sfOf(file);
    if (localExportSpecifiers(sf, name).length > 0) return;
    // All declarations of the name, not the first one: merged declarations, or a type and a const.
    // Which of them a use needs is not worth guessing: a wrong guess compiles and fails to load.
    const declaring = [...new Set([...sf.statements.filter((s) => declaresName(s, name)), st])];
    const unexported = [...declaring].filter((s) => !exportAdded.has(s) && !hasModifier(s, ts.SyntaxKind.ExportKeyword));
    if (unexported.length === 0) return;
    for (const s of unexported) {
      exportAdded.add(s);
      addRaw(file, { start: s.getStart(sf), end: s.getStart(sf), text: "export " });
    }
    result.autoExported.push({ file, name, reason });
  };

  // ── pass 3: target-side requirements ─────────────────────────────────────
  for (const m of moved) {
    const T = m.req.to;
    for (const dep of m.deps.values()) {
      if (dep.kind === "import") {
        const decl = (ts.isImportClause(dep.binding) ? dep.binding.parent : ts.isNamespaceImport(dep.binding) ? dep.binding.parent.parent : dep.binding.parent.parent.parent) as ts.ImportDeclaration;
        const spec = (decl.moduleSpecifier as ts.StringLiteral).text;
        const clauseTypeOnly = !!decl.importClause?.isTypeOnly;
        const b: Binding = ts.isImportClause(dep.binding)
          ? { kind: "default", local: dep.binding.name!.text }
          : ts.isNamespaceImport(dep.binding)
            ? { kind: "namespace", local: dep.binding.name.text }
            : { kind: "named", name: (dep.binding.propertyName ?? dep.binding.name).text, ...(dep.binding.propertyName ? { alias: dep.binding.name.text } : {}), typeOnly: dep.binding.isTypeOnly || clauseTypeOnly };
        const resolved = resolveSpecifier(ws, m.req.file, spec);
        const order = decl.getStart(m.sf);
        // The imported declaration may itself be moving in this batch: import it from its new home.
        const aliasSym = checker.getSymbolAtLocation(ts.isImportClause(dep.binding) ? dep.binding.name! : dep.binding.name);
        const target = aliasSym && aliasSym.flags & ts.SymbolFlags.Alias ? bySymbol.get(checker.getAliasedSymbol(aliasSym)) : undefined;
        if (target) {
          if (target.req.to !== T) editor(T).addImport(target.req.to, b, { hint: { spec, resolved: resolved ?? target.req.file }, order });
        } else if (resolved === undefined) editor(T).addImport(undefined, b, { packageSpec: spec, order });
        else if (resolved !== T) editor(T).addImport(resolved, b, { hint: { spec, resolved }, order });
      } else if (dep.kind === "local") {
        ensureExported(m.req.file, dep.statement, dep.name, `moved ${m.name} (now in ${T}) uses it`);
        const isDefault = hasModifier(dep.statement, ts.SyntaxKind.DefaultKeyword);
        editor(T).addImport(m.req.file, isDefault ? { kind: "default", local: dep.name } : { kind: "named", name: dep.name, typeOnly: !dep.valueUse && isTypeDeclaration(dep.statement) });
      } else if (dep.moved.req.to !== T) {
        if (dep.moved.exportedVia === "no" && !dep.moved.autoExport) {
          dep.moved.autoExport = true;
          result.autoExported.push({ file: dep.moved.req.to, name: dep.name, reason: `${m.name} (in ${T}) uses it` });
        }
        editor(T).addImport(dep.moved.req.to, dep.moved.isDefault ? { kind: "default", local: dep.name } : { kind: "named", name: dep.name, typeOnly: !dep.valueUse && dep.moved.isType });
      }
    }
  }

  // Names the moved code brings along (imports, and declarations it now imports from elsewhere)
  // must not clash with the target's own names.
  for (const m of moved) {
    const T = m.req.to;
    const existing = topLevelNames(sfOf(T));
    for (const dep of m.deps.values()) {
      if (dep.kind === "local" || (dep.kind === "moved" && dep.moved.req.to !== T)) {
        const own = movedFrom(T).some((o) => o.names.includes(dep.name));
        const importsIt = sfOf(T).statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && resolveSpecifier(ws, T, s.moduleSpecifier.text) === (dep.kind === "local" ? m.req.file : dep.moved.req.file) && importLocals(s).has(dep.name));
        if (existing.has(dep.name) && !own && !importsIt) {
          fail("move-name-conflict", `${m.req.label} uses ${dep.name} from ${dep.kind === "local" ? m.req.file : dep.moved.req.to}, but ${T} already has a different ${dep.name}`, T, "rename one of them first");
        }
        continue;
      }
      if (dep.kind !== "import") continue;
      const local = (ts.isImportClause(dep.binding) ? dep.binding.name! : dep.binding.name).text;
      const decl = (ts.isImportClause(dep.binding) ? dep.binding.parent : ts.isNamespaceImport(dep.binding) ? dep.binding.parent.parent : dep.binding.parent.parent.parent) as ts.ImportDeclaration;
      const spec = (decl.moduleSpecifier as ts.StringLiteral).text;
      const resolved = resolveSpecifier(ws, m.req.file, spec);
      if (resolved === T) {
        // It moves into the file it imports from: the import goes away, and the moved code then
        // names the target's declaration directly. That only works if it used the same name.
        const plain = ts.isImportSpecifier(dep.binding) && (dep.binding.propertyName ?? dep.binding.name).text === local;
        if (!plain) {
          fail(
            "move-self-import",
            `${m.req.label} refers to ${T} through \`${dep.binding.getText(m.sf)}\`, which can't stay an import once it is in ${T}`,
            T,
            "change the code to import the name itself (`import { name } from …`), then move it",
          );
        }
        continue;
      }
      if (!existing.has(local)) continue;
      // Fine if the target imports the very same thing already.
      const same = sfOf(T).statements.some(
        (s) =>
          ts.isImportDeclaration(s) &&
          ts.isStringLiteral(s.moduleSpecifier) &&
          (resolved !== undefined ? resolveSpecifier(ws, T, s.moduleSpecifier.text) === resolved : s.moduleSpecifier.text === spec) &&
          importLocals(s).has(local),
      );
      if (!same) fail("move-name-conflict", `${m.req.label} uses ${local}, but ${T} already has a different ${local}`, T, `rename one of them first`);
    }
  }

  // Name conflicts in targets.
  const intoTarget = new Map<string, Moved[]>();
  for (const m of moved) intoTarget.set(m.req.to, [...(intoTarget.get(m.req.to) ?? []), m]);
  for (const [T, ms] of intoTarget) {
    const existing = topLevelNames(sfOf(T));
    const seen = new Map<string, ts.Symbol | undefined>();
    for (const m of ms) {
      for (const { name: n, symbol } of m.bindings) {
        if (existing.has(n) && !movedFrom(T).some((o) => o.names.includes(n))) {
          // An existing import of exactly this declaration is fine (it gets removed below).
          const importsIt = sfOf(T).statements.some((s) => ts.isImportDeclaration(s) && s.importClause && ts.isStringLiteral(s.moduleSpecifier) && resolveSpecifier(ws, T, s.moduleSpecifier.text) === m.req.file && importLocals(s).has(n));
          if (!importsIt) fail("move-name-conflict", `${T} already has a top-level ${n}; moving ${m.req.label} there would clash`, T, `rename one of them first (e.g. \`${n}2[was ${n}]\`)`);
        }
        // Declarations of one symbol (merged) move together; others of one name would clash.
        if (seen.has(n) && (seen.get(n) !== symbol || symbol === undefined)) fail("move-name-conflict", `two declarations named ${n} would be moved into ${T}`, T);
        seen.set(n, symbol);
      }
      if (m.isDefault && hasDefaultExport(sfOf(T))) fail("move-name-conflict", `${T} already has a default export; ${m.req.label} is a default export too`, T);
    }
  }
  if (result.diagnostics.some((d) => d.severity === "error")) return result;

  // ── pass 4: references (importers, barrels, the source itself) ──────────────
  const handledSpecifiers = new Set<ts.Node>();
  const listRemovals = new Map<ts.ExportDeclaration, Set<string>>();
  for (const m of moved) {
    const T = m.req.to;
    const S = m.req.file;
    for (const bind of m.bindings) {
      const sym = bind.symbol;
      const refs = (ws.service.findReferences(ws.abs(S), bind.node.getStart(m.sf)) ?? []).flatMap((r) => r.references);
      let sourceStillUses = false;
      for (const r of refs) {
        const F = ws.rel(r.fileName);
        const sfF = sfOf(F);
        if (!sfF) continue;
        const node = nodeAt(sfF, r.textSpan.start);
        if (inAnyMoved(node)) continue;
        const p = node.parent;
        if (!p) continue;
        if (ts.isImportSpecifier(p) || ts.isImportClause(p)) {
          if (handledSpecifiers.has(p)) continue;
          handledSpecifiers.add(p);
          const decl = (ts.isImportClause(p) ? p.parent : p.parent.parent.parent) as ts.ImportDeclaration;
          const spec = (decl.moduleSpecifier as ts.StringLiteral).text;
          if (resolveSpecifier(ws, F, spec) !== S) continue; // imported through a barrel: the barrel is rewired instead
          // A default import refers to the module's default export; it only follows the move when
          // the moved declaration IS that default export (not e.g. `export default name;` left behind).
          if (ts.isImportClause(p) && !m.isDefault) continue;
          const local = ts.isImportClause(p) ? p.name!.text : p.name.text;
          editor(F).removeImport(decl, local);
          if (F === T) continue;
          // If everything in F that used this import moves away in this batch, don't re-add it.
          const uses = (ws.service.findReferences(r.fileName, (ts.isImportClause(p) ? p.name! : p.name).getStart(sfF)) ?? [])
            .flatMap((x) => x.references)
            .filter((x) => ws.rel(x.fileName) === F && !x.isDefinition && !inAnyMoved(nodeAt(sfF, x.textSpan.start)));
          if (uses.length === 0) continue;
          const typeOnly = ts.isImportSpecifier(p) ? p.isTypeOnly || !!decl.importClause?.isTypeOnly : false;
          const b: Binding = ts.isImportClause(p) ? { kind: "default", local } : { kind: "named", name: (p.propertyName ?? p.name).text, ...(p.propertyName ? { alias: p.name.text } : {}), typeOnly };
          editor(F).addImport(T, b, { hint: { spec, resolved: S } });
        } else if (ts.isExportSpecifier(p)) {
          if (handledSpecifiers.has(p)) continue;
          handledSpecifiers.add(p);
          const decl = p.parent.parent;
          if ((p.propertyName ?? p.name).getText(sfF) === "default" && !m.isDefault) continue;
          if (!decl.moduleSpecifier) {
            if (F === S) listRemovals.set(decl, new Set([...(listRemovals.get(decl) ?? []), (p.propertyName ?? p.name).getText(sfF)]));
            continue;
          }
          const spec = (decl.moduleSpecifier as ts.StringLiteral).text;
          if (resolveSpecifier(ws, F, spec) !== S) continue;
          editor(F).removeReexport(decl, p.name.getText(sfF));
          if (F === T) {
            if (m.exportedVia === "no" && !m.autoExport) {
              m.autoExport = true;
              result.autoExported.push({ file: T, name: bind.name, reason: `${T} re-exported it` });
            }
            continue;
          }
          const name = (p.propertyName ?? p.name).getText(sfF);
          editor(F).addReexport(T, { name, ...(p.propertyName ? { alias: p.name.getText(sfF) } : {}), typeOnly: p.isTypeOnly || decl.isTypeOnly }, { spec, resolved: S });
        } else if (ts.isPropertyAccessExpression(p) && p.name === node && ts.isIdentifier(p.expression)) {
          const nsSym = checker.getSymbolAtLocation(p.expression);
          const nsDecl = nsSym?.declarations?.[0];
          if (!nsDecl || !ts.isNamespaceImport(nsDecl)) continue;
          const decl = nsDecl.parent.parent;
          const spec = (decl.moduleSpecifier as ts.StringLiteral).text;
          if (resolveSpecifier(ws, F, spec) !== S) continue;
          const clash = checker.getSymbolsInScope(p, ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find((s) => s.name === bind.name && s !== sym);
          if (clash) {
            fail("move-namespace-conflict", `${F} uses ${p.getText(sfF)}, but ${bind.name} is already a name there, so husk cannot import it directly`, F, `rename ${bind.name} or the clashing name first`);
            continue;
          }
          editor(F).addImport(T, { kind: "named", name: bind.name, typeOnly: false }, { hint: { spec, resolved: S } });
          addRaw(F, { start: p.getStart(sfF), end: p.end, text: bind.name });
        } else if (F === S) {
          sourceStillUses = true; // e.g. a call, or `export default name;`
        }
      }
      if (sourceStillUses) {
        editor(S).addImport(T, m.isDefault ? { kind: "default", local: bind.name } : { kind: "named", name: bind.name, typeOnly: m.isType });
        if (m.exportedVia === "no" && !m.autoExport) {
          m.autoExport = true;
          result.autoExported.push({ file: T, name: bind.name, reason: `${S} still uses it` });
        }
        // Any import cycle this creates is reported by the evaluation-order check (R3).
      }
    }
    if (m.exportedVia === "list") m.autoExport = true;
  }

  // `export * from "<source>"` barrels would silently lose moved exports: re-export them explicitly.
  for (const f of program.getSourceFiles()) {
    if (f.isDeclarationFile || f.fileName.includes("/node_modules/")) continue;
    const F = ws.rel(f.fileName);
    if (F.startsWith("..")) continue;
    for (const st of f.statements) {
      if (!ts.isExportDeclaration(st) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const from = resolveSpecifier(ws, F, st.moduleSpecifier.text);
      if (!from) continue;
      for (const m of moved.filter((x) => x.req.file === from && !x.isDefault && x.exportedVia !== "no")) {
        if (st.exportClause && ts.isNamespaceExport(st.exportClause)) {
          warn("namespace-reexport", `${F} re-exports ${from} as a namespace (\`export * as ${st.exportClause.name.text}\`); ${m.names.join(", ")} ${m.names.length === 1 ? "is" : "are"} no longer part of it`, F);
          continue;
        }
        if (st.exportClause) continue; // named re-exports are handled through references
        const alsoStarTarget = f.statements.some((o) => ts.isExportDeclaration(o) && !o.exportClause && o.moduleSpecifier && ts.isStringLiteral(o.moduleSpecifier) && resolveSpecifier(ws, F, o.moduleSpecifier.text) === m.req.to);
        if (!alsoStarTarget && F !== m.req.to) for (const name of m.names) editor(F).addReexport(m.req.to, { name, typeOnly: m.isType });
      }
    }
  }

  // Local `export { … }` lists in sources lose the moved names.
  for (const [decl, names] of listRemovals) {
    const sf = decl.getSourceFile();
    const F = ws.rel(sf.fileName);
    const els = (decl.exportClause as ts.NamedExports).elements.filter((e) => !names.has((e.propertyName ?? e.name).getText(sf)));
    if (els.length === 0) {
      let end = decl.end;
      if (sf.text[end] === "\n") end++;
      addRaw(F, { start: decl.getStart(sf), end, text: "" });
    } else {
      addRaw(F, { start: decl.getStart(sf), end: decl.end, text: `export { ${els.map((e) => e.getText(sf)).join(", ")} }${decl.getText(sf).trimEnd().endsWith(";") ? ";" : ""}` });
    }
  }

  // Imports in the sources that only the moved code used.
  for (const m of moved) {
    for (const dep of m.deps.values()) {
      if (dep.kind !== "import") continue;
      const nameNode = ts.isImportClause(dep.binding) ? dep.binding.name! : dep.binding.name;
      const refs = (ws.service.findReferences(ws.abs(m.req.file), nameNode.getStart(m.sf)) ?? []).flatMap((r) => r.references);
      const stillUsed = refs.some((r) => ws.rel(r.fileName) === m.req.file && !r.isDefinition && !inAnyMoved(nodeAt(m.sf, r.textSpan.start)));
      if (!stillUsed) {
        const decl = (ts.isImportClause(dep.binding) ? dep.binding.parent : ts.isNamespaceImport(dep.binding) ? dep.binding.parent.parent : dep.binding.parent.parent.parent) as ts.ImportDeclaration;
        editor(m.req.file).removeImport(decl, nameNode.text);
      }
    }
  }

  // Moving across a `// @ts-nocheck` boundary changes whether the code is type-checked at all.
  const noCheck = (file: string) => {
    const sf = sfOf(file);
    const head = sf.statements[0] ? sf.text.slice(0, sf.statements[0].getStart(sf)) : sf.text;
    return /\/\/\s*@ts-nocheck\b/.test(head);
  };
  for (const m of moved) {
    const from = noCheck(m.req.file);
    const to = noCheck(m.req.to);
    if (from !== to) {
      warn(
        "ts-nocheck-boundary",
        from
          ? `${m.name} moves out of ${m.req.file}, which has // @ts-nocheck, into ${m.req.to}, where it will be type-checked for the first time`
          : `${m.name} moves into ${m.req.to}, which has // @ts-nocheck, so it will no longer be type-checked`,
        m.req.to,
      );
    }
  }

  // ── pass 5: cut, append, assemble ────────────────────────────────────────
  const appendText = new Map<string, Array<{ m: Moved; body: string; exportsAddedAt: number[] }>>();
  for (const m of moved) {
    const text = m.sf.text;
    // Moved text, with `export ` added where needed.
    let body = text.slice(m.start, m.end);
    const exportsAddedAt = m.autoExport && m.exportedVia !== "modifier" ? m.statements.map((s) => s.getStart(m.sf) - m.start).sort((a, b) => a - b) : [];
    for (const at of [...exportsAddedAt].reverse()) body = `${body.slice(0, at)}export ${body.slice(at)}`;
    appendText.set(m.req.to, [...(appendText.get(m.req.to) ?? []), { m, body, exportsAddedAt }]);
    // Cut whole lines, plus one surrounding blank line.
    let start = m.start;
    while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start--;
    let end = m.end;
    if (text[end] === "\r") end++;
    if (text[end] === "\n") end++;
    if (text.slice(Math.max(0, start - 2), start) === "\n\n" && (text[end] === "\n" || end >= text.length)) start--;
    else if (start === 0 && text[end] === "\n") end++;
    addRaw(m.req.file, { start, end, text: "" });
  }
  // Spacing follows the outline style: a blank line next to anything multi-line, none between one-liners.
  const multi = (t: string) => t.trim().includes("\n");
  for (const [T, parts] of appendText) {
    const bodies = parts.map((p) => p.body);
    const text = ws.read(T);
    const sfT = sfOf(T);
    const lastStmt = sfT.statements[sfT.statements.length - 1];
    const lastMulti = lastStmt !== undefined && multi(lastStmt.getText(sfT));
    const sep = (a: string, b: string) => (multi(a) || multi(b) ? "\n\n" : "\n");
    let joined = bodies[0]!;
    const offsets = [0];
    for (let i = 1; i < bodies.length; i++) {
      joined += sep(bodies[i - 1]!, bodies[i]!);
      offsets.push(joined.length);
      joined += bodies[i]!;
    }
    let lead: string;
    if (text === "") lead = editors.get(T)?.edits().length ? "\n" : "";
    else {
      const onlyImports = sfT.statements.every((s) => ts.isImportDeclaration(s) || (ts.isExportDeclaration(s) && s.moduleSpecifier));
      const blank = onlyImports || lastMulti || multi(bodies[0]!);
      lead = (text.endsWith("\n") ? "" : "\n") + (blank ? "\n" : "");
    }
    const edit: TextEdit = { start: text.length, end: text.length, text: `${lead}${joined}\n` };
    addRaw(T, edit);
    parts.forEach(({ m, exportsAddedAt }, i) => {
      result.transfers.push({ from: { file: m.req.file, start: m.start, end: m.end }, to: T, edit, offset: lead.length + offsets[i]!, exportsAddedAt });
    });
  }

  for (const [file, e] of editors) for (const ed of e.edits()) result.edits.set(file, [...(result.edits.get(file) ?? []), ed]);
  for (const [file, es] of raw) result.edits.set(file, [...(result.edits.get(file) ?? []), ...es]);
  // A cut can reach back over the blank line before the declaration, to where a new import goes
  // (a moved first declaration below a file header): the cut gives that blank line back and takes
  // the one after the declaration instead.
  for (const [file, list] of result.edits) {
    const text = ws.read(file);
    for (const ins of list.filter((e) => e.start === e.end)) {
      const cut = list.find((c) => c.text === "" && c.start < ins.start && ins.start < c.end);
      if (!cut) continue;
      cut.start = ins.start;
      if (text[cut.end] === "\n" && !list.some((e) => e !== cut && e.start <= cut.end + 1 && e.end > cut.end)) cut.end++;
    }
  }
  return result;
}
