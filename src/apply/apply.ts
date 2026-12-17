/**
 * Apply a plan to an in-memory workspace (design §7.2). Nothing is written to disk here.
 *
 * Phases run in plan order: file renames → renames (one batch) → moves (one batch) → exports →
 * reorders → docs. Ops name their subjects by node id (06 §5.2). Before the first phase every node
 * gets an anchor in the workspace, which carries it through each edit the phases make, so no
 * phase looks a declaration up by its name.
 */
import ts from "typescript";
import { itemIdOf, nodeId, parseNodeId } from "../core/model/identity.ts";
import type { Diagnostic } from "../backend-api/model.ts";
import {
  asContainer,
  bindingNodes,
  enclosingFunctionLike,
  itemAt,
  itemSignatures,
  memberGroupAt,
  memberGroups,
  memberNameNode,
  memberSignatures,
  nodeAt,
  statementAt,
  visibleSignatures,
  type Container,
  type TopLevel,
} from "../engine/locate.ts";
import { EditConflictError, type EditMap, type Workspace } from "../engine/workspace.ts";
import { defaultRenderOptions } from "../backends/typescript/syntax/render.ts";
import { baseSection } from "../core/project/base.ts";
import { parseSource } from "../backends/typescript/syntax/ast.ts";
import { memberRef } from "../core/plan/format.ts";
import { hasErrors, type Op, type Plan } from "../core/plan/plan.ts";
import { ArrangeError, ConservationError, reorderMembers, reorderTopLevel, type KeyAt } from "./arrange.ts";
import { DeclEditError, exportEdits } from "./decledit.ts";
import { checkEvalOrder, type ModuleSnapshot, type SafetyOptions } from "../check/evalorder.ts";
import { resolveSpecifier, specifierFor } from "./imports.ts";
import { computeMoves } from "./move.ts";
import { computeRenames, type RenameRequest } from "./rename.ts";
import { docEdits, docEditProblem } from "../backends/typescript/syntax/docs.ts";
import type { NodeId } from "../backend-api/model.ts";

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

class LostNode extends Error {}

/** Every node id a plan mentions. */
function idsOf(ops: readonly Op[]): NodeId[] {
  return ops.flatMap((op) => [...("node" in op ? [op.node] : []), ...("nodes" in op ? op.nodes : [])]);
}

/**
 * Anchor every item and member of each file the plan mentions, at the start of its first
 * statement or member, which is where edits never cut into it. Returns why it couldn't.
 */
function anchorNodes(ws: Workspace, ops: readonly Op[]): { code: string; file: string; message: string } | undefined {
  const hashes = new Map<string, string>();
  const stale = (file: string) => ({ code: "stale-plan", file, message: `the plan doesn't match ${file} as it is now` });
  for (const id of idsOf(ops)) {
    const { path, hash } = parseNodeId(id);
    if ((hashes.get(path) ?? hash) !== hash) return stale(path);
    hashes.set(path, hash);
  }
  for (const [path, hash] of hashes) {
    if (!ws.exists(path)) return stale(path);
    const sf = ws.sourceFile(path);
    const { section } = baseSection(path, sf.text, defaultRenderOptions);
    for (const [i, item] of section.items.entries()) {
      const st = sf.statements[statementAt(sf, item.origin!.start)];
      if (!st) return stale(path);
      ws.anchors.set(nodeId(path, hash, [i]), path, st.getStart(sf));
      const c = asContainer(st);
      const groups = c ? memberGroups(c, sf) : [];
      if (groups.length !== item.members.length) {
        return { code: "internal-lost-node", file: path, message: `husk can't match the members of ${item.names[0] ?? item.kind} in ${path} with its outline; this is a husk bug, please report it` };
      }
      for (const [k, g] of groups.entries()) ws.anchors.set(nodeId(path, hash, [i, k]), path, g[0]!.getStart(sf));
    }
  }
  return undefined;
}

/** Where a node is now: its file, source file and item; for a member also its container and group. */
interface Found {
  file: string;
  sf: ts.SourceFile;
  top: TopLevel;
  container?: Container;
  group?: ts.Node[];
}

function locate(ws: Workspace, id: NodeId, sf?: ts.SourceFile): Found {
  const item = ws.anchors.get(itemIdOf(id));
  if (!item) throw new LostNode(id);
  sf ??= ws.sourceFile(item.file);
  const top = itemAt(sf, item.offset);
  if (!top) throw new LostNode(id);
  if (itemIdOf(id) === id) return { file: item.file, sf, top };
  const member = ws.anchors.get(id);
  const container = asContainer(top.statements[0]);
  const group = member && container ? memberGroupAt(container, sf, member.offset) : undefined;
  if (!container || !group) throw new LostNode(id);
  return { file: item.file, sf, top, container, group };
}

/** Says which item (or member) a range of a file is, by the one item (or member) anchor inside it. */
function keyAt(ws: Workspace, file: string, of: "item" | "member"): KeyAt {
  const anchors = ws.anchors.inFile(file).filter((a) => (itemIdOf(a.id) === a.id) === (of === "item"));
  return (start, end) => {
    const inside = anchors.filter((a) => start <= a.offset && a.offset < end);
    return inside.length === 1 ? inside[0]!.id : undefined;
  };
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
  try {
    return applyPhases(ws, plan, safety, report);
  } catch (e) {
    if (!(e instanceof LostNode)) throw e;
    report.diagnostics.push({
      severity: "error",
      code: "internal-lost-node",
      message: `husk lost track of a declaration while applying the plan (${e.message}); this is a husk bug, please report it`,
      file: parseNodeId(e.message).path,
    });
    return report;
  }
}

function applyPhases(ws: Workspace, plan: Plan, safety: SafetyOptions, report: ApplyReport): ApplyReport {
  const fail = (code: string, message: string, file?: string, fix?: string) =>
    report.diagnostics.push({ severity: "error", code, message, ...(file ? { file } : {}), ...(fix ? { fix } : {}) });
  const ops = plan.ops;
  const of = <K extends Op["op"]>(k: K) => ops.filter((o): o is Extract<Op, { op: K }> => o.op === k);

  const unanchored = anchorNodes(ws, ops);
  if (unanchored !== undefined) {
    fail(unanchored.code, unanchored.message, unanchored.file, unanchored.code === "stale-plan" ? "make the plan again: run `husk plan`" : undefined);
    return report;
  }

  // Phase 1: file renames.
  ws.reason = "file";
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
    report.applied.push(`file    ${op.from} → ${op.to}${changes.length > 0 ? ` (${changes.length} file(s) updated)` : ""}`);
  }
  if (hasErrors(report)) return report;

  // Phase 2: all renames in one batch against one snapshot.
  ws.reason = "rename";
  const requests: RenameRequest[] = [];
  /** Name positions each top-level rename may change: every declaration of its item. */
  const mayRename = new Set<string>();
  for (const op of ops) {
    if (op.op !== "rename" && op.op !== "renameMember" && op.op !== "renameParam") continue;
    const at = locate(ws, op.node);
    const { file, sf, top } = at;
    if (op.op === "rename") {
      const name = bindingNodes(top.statements[0]!)[op.binding];
      if (!name || !ts.isIdentifier(name)) {
        fail("cannot-rename", `${op.file}:${op.name} has no name that can be renamed`, file);
        continue;
      }
      requests.push({ file, pos: name.getStart(sf), from: op.name, to: op.to, kind: "symbol", label: `${op.file}:${op.name}` });
      mayRename.add(`${file}:${name.getStart(sf)}`);
      for (const s of top.statements.slice(1)) for (const n of bindingNodes(s)) mayRename.add(`${file}:${n.getStart(sf)}`);
    } else if (op.op === "renameMember") {
      const c = at.container!;
      const nameNode = at.group!.map(memberNameNode).find((n) => n !== undefined);
      if (!nameNode) {
        fail("cannot-rename", `cannot find the name of ${memberRef(op.owner, op.member, op.static)} in ${file}`, file);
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
    } else {
      const sigs = at.group ? memberSignatures(at.group) : itemSignatures(top);
      const p = sigs[op.signature]?.parameters[op.index];
      if (!p || !ts.isIdentifier(p.name)) {
        fail("cannot-rename", `cannot find parameter ${op.name} of ${op.member ? memberRef(op.owner, op.member, op.static) : op.owner} in ${file}`, file);
        continue;
      }
      requests.push({ file, pos: p.name.getStart(sf), from: op.name, to: op.to, kind: "param", label: `parameter ${op.name} of ${op.file}:${op.member ? memberRef(op.owner, op.member, op.static) : op.owner}` });
    }
  }
  if (hasErrors(report)) return report;
  requests.push(...propagateParamRenames(ws, ops, report));
  if (requests.length > 0) {
    const r = computeRenames(ws, requests);
    report.diagnostics.push(...r.diagnostics);
    for (const d of mergedDeclarations(ws, r.edits, mayRename)) fail("merged-declaration", d.message, d.file, d.fix);
    if (hasErrors(report)) return report;
    for (const [file, edits] of r.edits) ws.edit(file, edits);
    requests.forEach((req, i) => report.applied.push(`rename  ${req.label} → ${req.to} (${r.counts[i]} reference${r.counts[i] === 1 ? "" : "s"})`));
  }

  // Checkpoint for the evaluation-order checks: renames cannot change evaluation order, so the
  // state after them is the baseline that moves and reorders are compared against.
  const baselineFiles = new Map(projectFiles(ws).map((p) => [p, ws.read(p)] as const));

  // Phase 3: moves, all in one batch.
  ws.reason = "move";
  const moveOps = of("move");
  if (moveOps.length > 0) {
    const r = computeMoves(
      ws,
      moveOps.map((op) => {
        const at = ws.anchors.get(op.node);
        if (!at) throw new LostNode(op.node);
        return { file: at.file, pos: at.offset, to: op.to, label: `${op.file}:${op.name}` };
      }),
    );
    report.diagnostics.push(...r.diagnostics);
    if (hasErrors(report)) return report;
    // Anchors in moved text go with it.
    const carried = r.transfers.flatMap((t) =>
      ws.anchors.inFile(t.from.file).filter((a) => t.from.start <= a.offset && a.offset < t.from.end).map((a) => ({ ...a, t, rel: a.offset - t.from.start })),
    );
    for (const a of carried) ws.anchors.delete(a.id);
    const maps = new Map<string, EditMap>();
    for (const [file, edits] of r.edits) {
      try {
        maps.set(file, ws.edit(file, edits));
      } catch (e) {
        if (!(e instanceof EditConflictError)) throw e;
        fail("internal-edit-conflict", `husk computed overlapping edits for the moves in ${file} (${e.message}); this is a husk bug, please report it`, file);
        return report;
      }
    }
    for (const { id, t, rel } of carried) {
      const added = t.exportsAddedAt.filter((at) => at <= rel).length * "export ".length;
      ws.anchors.set(id, t.to, maps.get(t.to)!.startOf(t.edit) + t.offset + rel + added);
    }
    for (const op of moveOps) report.applied.push(`move    ${op.file}:${op.name} → ${op.to}`);
    for (const a of r.autoExported) {
      report.diagnostics.push({ severity: "info", code: "export-added", message: `exported ${a.name} in ${a.file}: ${a.reason}`, file: a.file });
    }
  }

  // Phase 4: export changes. Un-exporting (or changing the export kind of) a symbol others import is refused.
  ws.reason = "export";
  for (const op of of("setExport")) {
    const { file, sf, top } = locate(ws, op.node);
    const name = top.nameNode?.text ?? op.name;
    if (op.from !== "no") {
      const importers = new Set(
        bindingNodes(top.statements[0]!)
          .filter((n) => ts.isIdentifier(n))
          .flatMap((n) => ws.service.findReferences(ws.abs(file), n.getStart(sf)) ?? [])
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

  // Phase 5: reorders, by identity.
  ws.reason = "arrange";
  for (const op of of("reorder")) {
    try {
      const r = reorderTopLevel(op.file, ws.read(op.file), op.nodes, keyAt(ws, op.file, "item"));
      ws.write(op.file, r.text, r.map);
      report.applied.push(`reorder ${op.file}`);
    } catch (e) {
      if (e instanceof ConservationError) fail("unexplained-edit", e.message, op.file);
      else if (e instanceof ArrangeError) fail("cannot-reorder", e.message, op.file);
      else throw e;
    }
  }
  for (const op of of("reorderMembers")) {
    const at = ws.anchors.get(op.node);
    if (!at) throw new LostNode(op.node);
    try {
      const r = reorderMembers(at.file, ws.read(at.file), at.offset, op.owner, op.nodes, keyAt(ws, at.file, "member"));
      ws.write(at.file, r.text, r.map);
      report.applied.push(`reorder ${op.file}:${op.owner}`);
    } catch (e) {
      if (e instanceof ConservationError) fail("unexplained-edit", e.message, at.file);
      else if (e instanceof ArrangeError) fail("cannot-reorder", e.message, at.file);
      else throw e;
    }
  }
  if (hasErrors(report)) return report;

  // Phase 6: docs.
  ws.reason = "doc";
  for (const op of of("doc")) {
    const item = ws.anchors.get(itemIdOf(op.node));
    if (!item) throw new LostNode(op.node);
    const at = locate(ws, op.node, parseSource(item.file, ws.read(item.file)));
    const node = at.group?.[0] ?? at.top.statements[0]!;
    const edits = docEdits(at.sf, node, op.doc);
    const problem = docEditProblem(at.sf, node, edits);
    if (problem) {
      fail("unexplained-edit", `the doc of ${op.file}:${op.member ? memberRef(op.name, op.member, op.static) : op.name}: ${problem}; this is a husk bug, please report it`, at.file);
      continue;
    }
    ws.edit(at.file, edits);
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

/**
 * TypeScript merges the declarations of one name (a type and a const, two interfaces, a function
 * and a namespace), and renaming one renames them all. A rename that reaches a top-level
 * declaration other than the one renamed would change a declaration the outline didn't change.
 */
function mergedDeclarations(ws: Workspace, edits: Map<string, Array<{ start: number }>>, mayRename: Set<string>): Array<{ message: string; file: string; fix: string }> {
  const out: Array<{ message: string; file: string; fix: string }> = [];
  for (const [file, list] of edits) {
    const sf = ws.sourceFile(file);
    for (const e of list) {
      if (mayRename.has(`${file}:${e.start}`)) continue;
      const node = nodeAt(sf, e.start);
      const top = sf.statements[statementAt(sf, e.start)];
      if (!top || !bindingNodes(top).includes(node)) continue;
      const line = sf.getLineAndCharacterOfPosition(e.start).line + 1;
      out.push({
        message: `renaming ${node.getText(sf)} would also rename the declaration of it at ${file}:${line}, because TypeScript merges declarations of one name`,
        file,
        fix: `rename that declaration in the outline too, with the same \`[was ${node.getText(sf)}]\` marker, or neither`,
      });
    }
  }
  return out;
}

/**
 * Consistency service, apply side (design §5.6):
 *  - a parameter renamed on an interface / type-literal / abstract member is renamed in every
 *    implementation whose parameter at that position had the old name (others are reported);
 *  - when every overload signature now agrees on a parameter's new name, the hidden
 *    implementation's parameter follows if it had one of the old names.
 */
function propagateParamRenames(ws: Workspace, ops: Op[], report: ApplyReport): RenameRequest[] {
  const out: RenameRequest[] = [];
  const params = ops.filter((o): o is Extract<Op, { op: "renameParam" }> => o.op === "renameParam");
  const note = (message: string, file: string) => report.diagnostics.push({ severity: "info", code: "param-propagated", message, file });
  const program = ws.program();
  const seen = new Set<string>();

  for (const op of params) {
    if (op.member === undefined) continue;
    const { file, sf, container: c, group: members } = locate(ws, op.node);
    if (!c || !members) continue;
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
  const groups = new Map<NodeId, Array<Extract<Op, { op: "renameParam" }>>>();
  for (const op of params) groups.set(op.node, [...(groups.get(op.node) ?? []), op]);
  for (const group of groups.values()) {
    const op0 = group[0]!;
    const { file, sf, top, group: members } = locate(ws, op0.node);
    const decls = (members ?? top.statements).filter((m): m is ts.SignatureDeclaration => ts.isFunctionLike(m));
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
