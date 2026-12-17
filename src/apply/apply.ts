/**
 * Apply a plan to an in-memory workspace (design §7.2). Nothing is written to disk here.
 *
 * Phases run in plan order: file renames → renames (one batch) → exports → reorders → docs.
 * Ops name their subjects by ORIGINAL path and name; this module keeps the maps from
 * original to current identities as phases change them.
 */
import ts from "typescript";
import type { Diagnostic } from "../model.ts";
import { asContainer, enclosingFunctionLike, findMembers, findParameter, findTopLevel, memberNameNode, nodeAt, visibleSignatures } from "../engine/locate.ts";
import { EditConflictError, type Workspace } from "../engine/workspace.ts";
import { bindingNames, parseSource } from "../outline/syntax.ts";
import { defaultRenderOptions } from "../outline/render.ts";
import { baseSection } from "../project/base.ts";
import { memberRef } from "../plan/format.ts";
import { hasErrors, type Op, type Plan } from "../plan/plan.ts";
import { ArrangeError, reorderMembers, reorderTopLevel } from "./arrange.ts";
import { DeclEditError, docEdits, exportEdits } from "./decledit.ts";
import { checkEvalOrder, type ModuleSnapshot, type SafetyOptions } from "../check/evalorder.ts";
import { resolveSpecifier, specifierFor } from "./imports.ts";
import { computeMoves } from "./move.ts";
import { computeRenames, type RenameRequest } from "./rename.ts";

export interface ApplyReport {
  diagnostics: Diagnostic[];
  /**
   * Set when the result must be type-checked even without --verify: renaming members of
   * interfaces or type literals, which TypeScript can't follow into every structurally typed
   * object literal (e.g. one returned through a generic or a Promise).
   */
  structuralRenames?: string[];
  /** One line per op that was applied, e.g. "rename src/a.ts:foo → bar (12 refs)". */
  applied: string[];
}

class Identities {
  private readonly files = new Map<string, string>();
  private readonly names = new Map<string, string>();
  private readonly members = new Map<string, string>();

  private readonly moved = new Map<string, string>();

  file(orig: string): string {
    return this.files.get(orig) ?? orig;
  }
  /** Current file of a top-level item (follows moves as well as file renames). */
  fileOf(origFile: string, origName: string): string {
    return this.moved.get(`${origFile}\0${origName}`) ?? this.file(origFile);
  }
  moveTo(origFile: string, origName: string, to: string): void {
    this.moved.set(`${origFile}\0${origName}`, to);
  }
  renameFile(from: string, to: string): void {
    this.files.set(from, to);
  }
  name(origFile: string, orig: string): string {
    return this.names.get(`${origFile}\0${orig}`) ?? orig;
  }
  renameName(origFile: string, orig: string, to: string): void {
    this.names.set(`${origFile}\0${orig}`, to);
  }
  member(origFile: string, owner: string, isStatic: boolean, orig: string): string {
    return this.members.get(`${origFile}\0${owner}\0${isStatic}\0${orig}`) ?? orig;
  }
  renameMember(origFile: string, owner: string, isStatic: boolean, orig: string, to: string): void {
    this.members.set(`${origFile}\0${owner}\0${isStatic}\0${orig}`, to);
  }
}

/** Source files of the project as repo-relative paths (no declaration files, nothing outside the root). */
function projectFiles(ws: Workspace): string[] {
  return ws
    .program()
    .getSourceFiles()
    .filter((f) => !f.isDeclarationFile && !f.fileName.includes("/node_modules/"))
    .map((f) => ws.rel(f.fileName))
    .filter((p) => !p.startsWith(".."));
}

function snapshot(ws: Workspace, files: Map<string, string>): ModuleSnapshot {
  const host: ts.ModuleResolutionHost = {
    fileExists: (f) => files.has(ws.rel(f)),
    readFile: (f) => files.get(ws.rel(f)),
    directoryExists: (d) => ts.sys.directoryExists(d),
    getCurrentDirectory: () => ws.root,
  };
  return {
    files,
    resolve: (from, spec) => {
      const r = ts.resolveModuleName(spec, ws.abs(from), ws.options, host).resolvedModule;
      if (!r || r.isExternalLibraryImport) return undefined;
      const rel = ws.rel(r.resolvedFileName);
      return files.has(rel) ? rel : undefined;
    },
  };
}

export const DEFAULT_SAFETY: SafetyOptions = { effectOrder: "warn", crossModule: "warn" };

export function applyPlan(ws: Workspace, plan: Plan, safety: SafetyOptions = DEFAULT_SAFETY): ApplyReport {
  const report: ApplyReport = { diagnostics: [], applied: [] };
  const fail = (code: string, message: string, file?: string, fix?: string) =>
    report.diagnostics.push({ severity: "error", code, message, ...(file ? { file } : {}), ...(fix ? { fix } : {}) });
  const ids = new Identities();
  const ops = plan.ops;
  const of = <K extends Op["op"]>(k: K) => ops.filter((o): o is Extract<Op, { op: K }> => o.op === k);

  // Phase 1: file renames.
  for (const op of of("renameFile")) {
    if (ws.exists(op.to)) {
      fail("file-rename-conflict", `cannot rename ${op.from} to ${op.to}: it already exists`, op.from);
      continue;
    }
    const changes = ws.service.getEditsForFileRename(ws.abs(op.from), ws.abs(op.to), ts.getDefaultFormatCodeSettings("\n"), {});
    ws.applyFileChanges(changes);
    const remaining = remainingModuleReferences(ws, op.from);
    ws.renameFile(op.from, op.to);
    for (const [file, specs] of remaining) {
      const f = file === op.from ? op.to : file;
      ws.edit(f, specs.map((x) => ({ start: x.start, end: x.end, text: `${x.quote}${specifierFor(ws, f, op.to, { spec: x.spec, resolved: op.from })}${x.quote}` })));
    }
    ids.renameFile(op.from, op.to);
    report.applied.push(`file    ${op.from} → ${op.to}${changes.length > 0 ? ` (${changes.length} file(s) updated)` : ""}`);
  }
  if (hasErrors(report)) return report;

  // Phase 2: all renames in one batch against one snapshot.
  const requests: RenameRequest[] = [];
  const after: Array<() => void> = [];
  for (const op of ops) {
    if (op.op !== "rename" && op.op !== "renameMember" && op.op !== "renameParam") continue;
    const file = ids.file(op.file);
    const sf = ws.sourceFile(file);
    if (op.op === "rename") {
      const top = findTopLevel(sf, op.name);
      if (!top?.nameNode) {
        fail("cannot-rename", `cannot find a renamable declaration ${op.name} in ${file}`, file);
        continue;
      }
      requests.push({ file, pos: top.nameNode.getStart(sf), from: op.name, to: op.to, kind: "symbol", label: `${op.file}:${op.name}` });
      after.push(() => ids.renameName(op.file, op.name, op.to));
    } else if (op.op === "renameMember") {
      const top = findTopLevel(sf, op.owner);
      const c = asContainer(top?.statements[0]);
      const nameNode = c && findMembers(c, op.member, op.static, sf).map(memberNameNode).find((n) => n !== undefined);
      if (!c || !nameNode) {
        fail("cannot-rename", `cannot find member ${memberRef(op.owner, op.member, op.static)} in ${file}`, file);
        continue;
      }
      const external = externalContract(ws, c, op.member, op.static);
      if (external) {
        fail(
          "cannot-rename",
          `cannot rename ${op.file}:${memberRef(op.owner, op.member, op.static)}: it implements or overrides ${external}, which is declared outside the project, so renaming it would break that contract`,
          file,
          "keep the member's name",
        );
        continue;
      }
      requests.push({ file, pos: nameNode.getStart(sf), from: op.member, to: op.to, kind: "member", label: `${op.file}:${memberRef(op.owner, op.member, op.static)}`, containerPos: c.name!.getStart(sf), isStatic: op.static });
      if (ts.isInterfaceDeclaration(c) || ts.isTypeAliasDeclaration(c)) (report.structuralRenames ??= []).push(`${op.owner}.${op.member}`);
      after.push(() => ids.renameMember(op.file, op.owner, op.static, op.member, op.to));
    } else {
      const member = op.member === undefined ? undefined : { name: op.member, static: op.static ?? false };
      const p = findParameter(sf, op.owner, member, op.signature, op.index);
      if (!p || !ts.isIdentifier(p.name)) {
        fail("cannot-rename", `cannot find parameter ${op.name} of ${op.member ? memberRef(op.owner, op.member, op.static) : op.owner} in ${file}`, file);
        continue;
      }
      requests.push({ file, pos: p.name.getStart(sf), from: op.name, to: op.to, kind: "param", label: `parameter ${op.name} of ${op.file}:${op.member ? memberRef(op.owner, op.member, op.static) : op.owner}` });
    }
  }
  if (hasErrors(report)) return report;
  requests.push(...propagateParamRenames(ws, ops, ids, report));
  if (requests.length > 0) {
    const r = computeRenames(ws, requests);
    report.diagnostics.push(...r.diagnostics);
    if (hasErrors(report)) return report;
    for (const [file, edits] of r.edits) ws.edit(file, edits);
    for (const f of after) f();
    requests.forEach((req, i) => report.applied.push(`rename  ${req.label} → ${req.to} (${r.counts[i]} reference${r.counts[i] === 1 ? "" : "s"})`));
  }

  // Renames and moves can give a declaration a namesake, and later phases find by name (F1, F2).
  const namesakes = new Map<string, Set<string>>();
  const noteNamesakes = (file: string, names: string[]) => {
    const items = baseSection(file, ws.read(file), defaultRenderOptions).section.items.filter((i) => i.kind !== "export-default");
    for (const name of names) {
      if (items.filter((i) => i.names.includes(name)).length > 1) namesakes.set(file, (namesakes.get(file) ?? new Set()).add(name));
    }
  };
  /** Refuse an op on a name that this apply made ambiguous; with no name, on a file that has one. */
  const refuseNamesake = (file: string, name?: string) => {
    const names = namesakes.get(file);
    const hit = name === undefined ? names?.values().next().value : names?.has(name) ? name : undefined;
    if (hit === undefined) return;
    fail(
      "duplicate-name",
      `${file} would have more than one ${hit} after this refactor's renames and moves, so husk cannot tell which of them the other edits mean`,
      file,
      "apply the rename or move by itself (a moved declaration goes below the others, as it is), or choose another name",
    );
  };
  for (const op of of("rename")) noteNamesakes(ids.file(op.file), [op.to]);

  // Checkpoint for the evaluation-order checks: renames cannot change evaluation order, so the
  // state after them is the baseline that moves and reorders are compared against.
  const baselineFiles = new Map(projectFiles(ws).map((p) => [p, ws.read(p)] as const));

  // Phase 3: moves, all in one batch.
  const moveOps = of("move");
  if (moveOps.length > 0) {
    for (const op of moveOps) refuseNamesake(ids.file(op.file), ids.name(op.file, op.name));
    if (hasErrors(report)) return report;
    // Every name that moves, not only the first of its statement.
    const movedNames = moveOps.map((op) => ({ to: op.to, names: findNames(ws.sourceFile(ids.file(op.file)), ids.name(op.file, op.name)) }));
    const r = computeMoves(
      ws,
      moveOps.map((op) => ({ file: ids.file(op.file), name: ids.name(op.file, op.name), to: op.to, label: `${op.file}:${op.name}` })),
    );
    report.diagnostics.push(...r.diagnostics);
    if (hasErrors(report)) return report;
    try {
      for (const [file, edits] of r.edits) ws.edit(file, edits);
    } catch (e) {
      if (!(e instanceof EditConflictError)) throw e;
      fail("internal-edit-conflict", `husk computed overlapping edits for the moves (${e.message}); this is a husk bug, please report it`);
      return report;
    }
    for (const op of moveOps) {
      ids.moveTo(op.file, op.name, op.to);
      report.applied.push(`move    ${op.file}:${op.name} → ${op.to}`);
    }
    for (const m of movedNames) noteNamesakes(m.to, m.names);
    for (const a of r.autoExported) {
      report.diagnostics.push({ severity: "info", code: "export-added", message: `exported ${a.name} in ${a.file}: ${a.reason}`, file: a.file });
    }
  }

  for (const op of of("setExport")) refuseNamesake(ids.fileOf(op.file, op.name), ids.name(op.file, op.name));
  for (const op of of("reorder")) refuseNamesake(op.file);
  for (const op of of("reorderMembers")) refuseNamesake(op.file, op.owner);
  for (const op of of("doc")) refuseNamesake(ids.fileOf(op.file, op.name), ids.name(op.file, op.name));
  if (hasErrors(report)) return report;

  // Phase 4: export changes. Un-exporting (or changing the export kind of) a symbol others import is refused.
  for (const op of of("setExport")) {
    const file = ids.fileOf(op.file, op.name);
    const name = ids.name(op.file, op.name);
    const sf = ws.sourceFile(file);
    const top = findTopLevel(sf, name);
    if (!top) {
      fail("cannot-export", `cannot find ${name} in ${file}`, file);
      continue;
    }
    if (op.from !== "no" && top.nameNode) {
      const importers = new Set(
        (ws.service.findReferences(ws.abs(file), top.nameNode.getStart(sf)) ?? [])
          .flatMap((r) => r.references)
          .map((r) => ws.rel(r.fileName))
          .filter((f) => f !== file),
      );
      if (importers.size > 0) {
        fail("export-in-use", `${name} is used by ${[...importers].join(", ")}; making it ${op.to === "no" ? "non-exported" : `a ${op.to} export`} would break them`, file, "keep the export as it is");
        continue;
      }
    }
    try {
      ws.edit(file, exportEdits(sf, top.statements, op.from, op.to));
      report.applied.push(`export  ${op.file}:${op.name} ${op.from} → ${op.to}`);
    } catch (e) {
      if (!(e instanceof DeclEditError)) throw e;
      fail("cannot-export", `${file}:${name}: ${e.message}`, file);
    }
  }
  if (hasErrors(report)) return report;

  // Phase 5: reorders (orders already use final names and paths).
  for (const op of of("reorder")) {
    try {
      ws.write(op.file, reorderTopLevel(op.file, ws.read(op.file), op.order));
      report.applied.push(`reorder ${op.file}`);
    } catch (e) {
      if (!(e instanceof ArrangeError)) throw e;
      fail("cannot-reorder", e.message, op.file);
    }
  }
  for (const op of of("reorderMembers")) {
    try {
      ws.write(op.file, reorderMembers(op.file, ws.read(op.file), op.owner, op.order));
      report.applied.push(`reorder ${op.file}:${op.owner}`);
    } catch (e) {
      if (!(e instanceof ArrangeError)) throw e;
      fail("cannot-reorder", e.message, op.file);
    }
  }
  if (hasErrors(report)) return report;

  // Phase 6: docs.
  for (const op of of("doc")) {
    const file = ids.fileOf(op.file, op.name);
    const name = ids.name(op.file, op.name);
    const sf = parseSource(file, ws.read(file));
    const top = findTopLevel(sf, name);
    let node: ts.Node | undefined = top?.statements[0];
    if (op.member !== undefined) {
      const c = asContainer(top?.statements[0]);
      const memberNow = ids.member(op.file, op.name, op.static ?? false, op.member);
      node = c ? findMembers(c, memberNow, op.static ?? false, sf)[0] : undefined;
    }
    if (!node) {
      fail("cannot-edit-doc", `cannot find ${op.member ? memberRef(name, op.member, op.static) : name} in ${file}`, file);
      continue;
    }
    ws.edit(file, docEdits(sf, node, op.doc));
    report.applied.push(`doc     ${op.file}:${op.member ? memberRef(op.name, op.member, op.static) : op.name}`);
  }
  if (hasErrors(report)) return report;

  // Evaluation-order safety (design §6), on baseline vs final texts.
  const finalFiles = new Map<string, string>();
  for (const p of baselineFiles.keys()) if (ws.exists(p)) finalFiles.set(p, ws.read(p));
  for (const [p, t] of ws.changes()) if (t !== null) finalFiles.set(p, t);
  const changed = new Set([...finalFiles.keys()].filter((p) => baselineFiles.get(p) !== finalFiles.get(p)));
  report.diagnostics.push(...checkEvalOrder(snapshot(ws, baselineFiles), snapshot(ws, finalFiles), changed, safety));
  return report;
}

/** All names bound by the declaration of `name`. */
function findNames(sf: ts.SourceFile, name: string): string[] {
  const first = findTopLevel(sf, name)?.statements[0];
  if (!first || !ts.isVariableStatement(first)) return [name];
  return first.declarationList.declarations.flatMap((d) => bindingNames(d.name));
}

/**
 * Consistency service, apply side (design §5.6):
 *  - a parameter renamed on an interface / type-literal / abstract member is renamed in every
 *    implementation whose parameter at that position had the old name (others are reported);
 *  - when every overload signature now agrees on a parameter's new name, the hidden
 *    implementation's parameter follows if it had one of the old names.
 */
function propagateParamRenames(ws: Workspace, ops: Op[], ids: Identities, report: ApplyReport): RenameRequest[] {
  const out: RenameRequest[] = [];
  const params = ops.filter((o): o is Extract<Op, { op: "renameParam" }> => o.op === "renameParam");
  const note = (message: string, file: string) => report.diagnostics.push({ severity: "info", code: "param-propagated", message, file });
  const program = ws.program();
  const seen = new Set<string>();

  for (const op of params) {
    if (op.member === undefined) continue;
    const file = ids.file(op.file);
    const sf = ws.sourceFile(file);
    const c = asContainer(findTopLevel(sf, op.owner)?.statements[0]);
    if (!c) continue;
    const members = findMembers(c, op.member, op.static ?? false, sf);
    const abstractish = ts.isInterfaceDeclaration(c) || ts.isTypeAliasDeclaration(c) || members.some((m) => ts.canHaveModifiers(m) && !!ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.AbstractKeyword));
    const nameNode = members.map(memberNameNode).find((n) => n !== undefined);
    if (!abstractish || !nameNode) continue;
    for (const impl of ws.service.getImplementationAtPosition(ws.abs(file), nameNode.getStart(sf)) ?? []) {
      const isf = program.getSourceFile(impl.fileName);
      if (!isf) continue;
      const fn = enclosingFunctionLike(nodeAt(isf, impl.textSpan.start));
      if (!fn || members.includes(fn as ts.Node)) continue;
      const p = fn.parameters[op.index];
      const where = `${ws.rel(impl.fileName)}:${isf.getLineAndCharacterOfPosition(fn.getStart(isf)).line + 1}`;
      if (!p || !ts.isIdentifier(p.name)) continue;
      if (p.name.text !== op.name) {
        note(`not renaming parameter ${p.name.text} of the implementation at ${where}: it was not called ${op.name}`, ws.rel(impl.fileName));
        continue;
      }
      const key = `${impl.fileName}:${p.name.getStart(isf)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ file: ws.rel(impl.fileName), pos: p.name.getStart(isf), from: op.name, to: op.to, kind: "param", label: `parameter ${op.name} of the implementation at ${where}` });
      note(`renamed parameter ${op.name} → ${op.to} in the implementation at ${where} too`, ws.rel(impl.fileName));
    }
  }

  // Overload implementations.
  const groups = new Map<string, Array<Extract<Op, { op: "renameParam" }>>>();
  for (const op of params) {
    const k = `${op.file}\0${op.owner}\0${op.member ?? ""}\0${op.static ?? false}`;
    groups.set(k, [...(groups.get(k) ?? []), op]);
  }
  for (const group of groups.values()) {
    const op0 = group[0]!;
    const file = ids.file(op0.file);
    const sf = ws.sourceFile(file);
    const top = findTopLevel(sf, op0.owner);
    let decls: ts.SignatureDeclaration[] = [];
    if (op0.member === undefined) decls = (top?.statements ?? []).filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s));
    else {
      const c = asContainer(top?.statements[0]);
      if (c) decls = findMembers(c, op0.member, op0.static ?? false, sf).filter((m): m is ts.SignatureDeclaration => ts.isFunctionLike(m));
    }
    const visible = visibleSignatures(decls);
    const impl = decls.find((d) => !visible.includes(d));
    if (!impl) continue;
    for (const index of new Set(group.map((o) => o.index))) {
      const finals = visible.map((sig, k) => group.find((o) => o.signature === k && o.index === index)?.to ?? (sig.parameters[index]?.name.getText(sf) ?? ""));
      const p = impl.parameters[index];
      if (!p || !ts.isIdentifier(p.name)) continue;
      const target = finals[0]!;
      const olds = visible.map((sig) => sig.parameters[index]?.name.getText(sf));
      if (finals.every((f) => f === target) && p.name.text !== target && olds.includes(p.name.text)) {
        out.push({ file, pos: p.name.getStart(sf), from: p.name.text, to: target, kind: "param", label: `parameter ${p.name.text} of the implementation of ${op0.owner}` });
        note(`all overloads of ${op0.owner} now call parameter ${index + 1} ${target}, so the implementation's ${p.name.text} is renamed too`, file);
      }
    }
  }
  return out;
}

/**
 * A member that implements or overrides a member of an EXTERNAL type (TypeScript's lib, a
 * dependency) can't be renamed: the rename can't reach the other side. Returns that member's
 * description, or undefined.
 */
function externalContract(ws: Workspace, c: ts.Statement, member: string, isStatic: boolean): string | undefined {
  if (isStatic || !(ts.isClassDeclaration(c) || ts.isInterfaceDeclaration(c))) return undefined;
  const program = ws.program();
  const checker = program.getTypeChecker();
  const isExternal = (sf: ts.SourceFile) => program.isSourceFileDefaultLibrary(sf) || sf.fileName.includes("/node_modules/") || !ws.rel(sf.fileName) || ws.rel(sf.fileName).startsWith("..");
  // Walk the whole inheritance chain: an in-project base class may itself override a lib member.
  const seen = new Set<ts.Node>();
  const walk = (decl: ts.ClassLikeDeclaration | ts.InterfaceDeclaration): string | undefined => {
    if (seen.has(decl)) return undefined;
    seen.add(decl);
    for (const h of decl.heritageClauses ?? []) {
      for (const t of h.types) {
        const type = checker.getTypeAtLocation(t);
        const prop = type.getProperty(member);
        const ext = prop?.declarations?.find((d) => isExternal(d.getSourceFile()));
        if (ext) return `${t.expression.getText()}.${member} (${ws.rel(ext.getSourceFile().fileName).replace(/^.*node_modules\//, "")})`;
        for (const d of type.getSymbol()?.declarations ?? []) {
          if ((ts.isClassLike(d) || ts.isInterfaceDeclaration(d)) && !isExternal(d.getSourceFile())) {
            const found = walk(d);
            if (found) return found;
          }
        }
      }
    }
    return undefined;
  };
  return walk(c);
}

/**
 * Module references that still resolve to `file` after TypeScript's own file-rename edits, which
 * miss some forms: `declare module "<spec>"` augmentations, and specifiers written with an explicit
 * `.ts` extension. Covers imports, re-exports, `declare module`, `import()` / `import("…")` types and
 * `import x = require("…")`. Returns, per file, the string literal spans to rewrite.
 */
function remainingModuleReferences(ws: Workspace, file: string): Map<string, Array<{ start: number; end: number; spec: string; quote: string }>> {
  const out = new Map<string, Array<{ start: number; end: number; spec: string; quote: string }>>();
  for (const sf of ws.program().getSourceFiles()) {
    if (sf.fileName.includes("/node_modules/")) continue;
    const rel = ws.rel(sf.fileName);
    if (rel.startsWith("..")) continue;
    const add = (lit: ts.Node) => {
      if (!ts.isStringLiteralLike(lit) || resolveSpecifier(ws, rel, lit.text) !== file) return;
      const start = lit.getStart(sf);
      out.set(rel, [...(out.get(rel) ?? []), { start, end: lit.end, spec: lit.text, quote: sf.text[start] === "'" ? "'" : '"' }]);
    };
    const visit = (n: ts.Node): void => {
      if (ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name)) add(n.name);
      else if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) add(n.moduleSpecifier);
      else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) add(n.moduleReference.expression);
      else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) add(n.argument.literal);
      else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0]) add(n.arguments[0]);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
