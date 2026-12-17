/**
 * Evaluation-order safety model (design §6). Syntax-only: works on file texts.
 *
 * Every top-level item is classified (inert / lazy / effectful) and gets the set of top-level
 * names it reads while the module is being evaluated ("eval-time deps"): initializers, class
 * heritage, decorators, static members, statements; NOT function bodies, except the bodies of
 * same-module functions it calls and the constructors of same-module classes it instantiates.
 *
 * Rules, checked on (baseline, final) pairs of module texts; only violations the refactor
 * INTRODUCES are reported:
 *   R1 eval-tdz             an eval-time dep is declared later in the module      → error
 *   R2 eval-effect-order    two effectful items swapped order                      → warning (effectOrder)
 *   R3 import-cycle         a new static import cycle                              → warning (crossModule)
 *   R4 eval-side-effect-moved an effectful item now runs in another module         → warning (crossModule)
 */
import ts from "typescript";
import type { Diagnostic } from "../backend-api/model.ts";
import { bindingNames, functionGroupEnd, hasModifier, parseSource } from "../backends/typescript/syntax/ast.ts";

export type EvalClass = "inert" | "lazy" | "effectful";

export interface EvalItem {
  key: string;
  names: string[];
  cls: EvalClass;
  /** Top-level names read at evaluation time (before closing over calls). */
  deps: Set<string>;
  calls: Set<string>;
  news: Set<string>;
  /** Function declarations: hoisted, and the names their bodies read (for calls). */
  hoisted: boolean;
  bodyDeps: Set<string>;
  bodyCalls: Set<string>;
  /** Classes: names read by the constructor and instance field initializers (for `new`). */
  constructDeps: Set<string>;
}

export interface ModuleFacts {
  items: EvalItem[];
  /** name → index of every item declaring it, in source order */
  byName: Map<string, number[]>;
}

const EFFECT_KINDS = new Set([
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.NewExpression,
  ts.SyntaxKind.TaggedTemplateExpression,
  ts.SyntaxKind.AwaitExpression,
  ts.SyntaxKind.DeleteExpression,
  ts.SyntaxKind.YieldExpression,
]);

function isAssignment(n: ts.Node): boolean {
  if (ts.isBinaryExpression(n)) return n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) return n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken;
  return false;
}

function isFunctionLike(n: ts.Node): boolean {
  return ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isConstructorDeclaration(n);
}

/** Names this identifier does NOT refer to as a variable (property names etc.). */
function isNonReference(id: ts.Identifier): boolean {
  const p = id.parent;
  return (
    (ts.isPropertyAccessExpression(p) && p.name === id) ||
    (ts.isQualifiedName(p) && p.right === id) ||
    (ts.isPropertyAssignment(p) && p.name === id) ||
    (ts.isPropertyDeclaration(p) && p.name === id) ||
    (ts.isMethodDeclaration(p) && p.name === id) ||
    ((ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) && p.name === id) ||
    (ts.isJsxAttribute(p) && p.name === id) ||
    (ts.isBindingElement(p) && p.propertyName === id) ||
    (ts.isLabeledStatement(p) && p.label === id) ||
    ((ts.isBreakStatement(p) || ts.isContinueStatement(p)) && p.label === id) ||
    (ts.isEnumMember(p) && p.name === id) ||
    (ts.isPropertySignature(p) && p.name === id)
  );
}

class Collector {
  readonly deps = new Set<string>();
  readonly calls = new Set<string>();
  readonly news = new Set<string>();
  effectful = false;
  private readonly locals: Set<string>;
  constructor(locals: Set<string>) {
    this.locals = locals;
  }

  /** Walk at evaluation time: skip function bodies (unless immediately invoked) and types. */
  evalWalk(n: ts.Node): void {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    if (EFFECT_KINDS.has(n.kind) || isAssignment(n)) this.effectful = true;
    if (ts.isCallExpression(n)) {
      const callee = ts.isParenthesizedExpression(n.expression) ? n.expression.expression : n.expression;
      if (ts.isIdentifier(callee)) this.calls.add(callee.text);
      if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) {
        // IIFE: its body runs now
        this.anyWalk(callee.body);
        n.arguments.forEach((a) => this.evalWalk(a));
        return;
      }
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression)) this.news.add(n.expression.text);
    if (isFunctionLike(n)) {
      // Parameters' default values and the body run later; decorators would run now but
      // only apply to classes/members handled by the class walk.
      return;
    }
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) {
      this.classEval(n);
      return;
    }
    if (ts.isIdentifier(n)) {
      if (!isNonReference(n) && !this.locals.has(n.text)) this.deps.add(n.text);
      return;
    }
    if (ts.isShorthandPropertyAssignment(n)) {
      if (!this.locals.has(n.name.text)) this.deps.add(n.name.text);
      return;
    }
    ts.forEachChild(n, (c) => this.evalWalk(c));
  }

  /** Walk everything (function bodies included): what a function reads when called. */
  anyWalk(n: ts.Node): void {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
    if (ts.isIdentifier(n)) {
      if (!isNonReference(n) && !this.locals.has(n.text)) this.deps.add(n.text);
      return;
    }
    if (ts.isShorthandPropertyAssignment(n) && !this.locals.has(n.name.text)) this.deps.add(n.name.text);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) this.calls.add(n.expression.text);
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression)) this.news.add(n.expression.text);
    ts.forEachChild(n, (c) => this.anyWalk(c));
  }

  /** The parts of a class evaluated when its declaration runs. */
  classEval(c: ts.ClassLikeDeclaration): void {
    for (const m of ts.getModifiers(c) ?? []) this.evalWalk(m);
    for (const d of ts.getDecorators(c) ?? []) {
      this.effectful = true;
      this.evalWalk(d.expression);
    }
    for (const h of c.heritageClauses ?? []) if (h.token === ts.SyntaxKind.ExtendsKeyword) h.types.forEach((t) => this.evalWalk(t.expression));
    for (const m of c.members) {
      for (const d of ts.canHaveDecorators(m) ? (ts.getDecorators(m) ?? []) : []) {
        this.effectful = true;
        this.evalWalk(d.expression);
      }
      if (m.name && ts.isComputedPropertyName(m.name)) this.evalWalk(m.name.expression);
      const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword);
      if (ts.isPropertyDeclaration(m) && isStatic && m.initializer) this.evalWalk(m.initializer);
      if (ts.isClassStaticBlockDeclaration(m)) {
        this.effectful = true;
        this.anyWalkStatements(m.body);
      }
    }
  }

  private anyWalkStatements(b: ts.Block): void {
    for (const s of b.statements) this.evalWalk(s);
  }
}

function classConstructDeps(c: ts.ClassLikeDeclaration, locals: Set<string>): Set<string> {
  const col = new Collector(locals);
  for (const m of c.members) {
    if (ts.isConstructorDeclaration(m) && m.body) col.anyWalk(m.body);
    if (ts.isPropertyDeclaration(m) && !hasModifier(m, ts.SyntaxKind.StaticKeyword) && m.initializer) col.anyWalk(m.initializer);
  }
  return col.deps;
}

/** Top-level items of a module with their eval-time facts. Imports are skipped (always initialized). */
export function analyzeModule(path: string, text: string): ModuleFacts {
  const sf = parseSource(path, text);
  const items: EvalItem[] = [];
  const st = sf.statements;
  let stmtNo = 0;
  for (let i = 0; i < st.length; ) {
    const s = st[i]!;
    if (ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s) || (ts.isExportDeclaration(s) && s.moduleSpecifier)) {
      i++;
      continue;
    }
    let group = [s];
    if (ts.isFunctionDeclaration(s) && s.name) {
      group = st.slice(i, functionGroupEnd(st, i));
    }
    i += group.length;
    const names = declaredNames(s);
    const locals = new Set(names);
    const col = new Collector(locals);
    let cls: EvalClass = "lazy";
    let hoisted = false;
    const body = new Collector(locals);
    let constructDeps = new Set<string>();
    if (ts.isFunctionDeclaration(s)) {
      hoisted = true;
      cls = "inert";
      for (const f of group) if ((f as ts.FunctionDeclaration).body) body.anyWalk((f as ts.FunctionDeclaration).body!);
    } else if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || hasModifier(s, ts.SyntaxKind.DeclareKeyword) || (ts.isExportDeclaration(s) && !s.moduleSpecifier)) {
      cls = "inert";
    } else if (ts.isClassDeclaration(s)) {
      col.classEval(s);
      constructDeps = classConstructDeps(s, locals);
      cls = col.effectful ? "effectful" : "lazy";
    } else {
      col.evalWalk(s);
      // Declarations are lazy unless their initializers do something; namespaces and plain
      // statements are always treated as effectful (their position is what they mean).
      const declaration = ts.isVariableStatement(s) || ts.isEnumDeclaration(s) || ts.isExportAssignment(s);
      cls = declaration && !col.effectful ? "lazy" : "effectful";
    }
    const key = names[0] ?? `stmt:${s.getText(sf).replace(/\s+/g, " ").slice(0, 60)}#${stmtNo++}`;
    items.push({ key, names, cls, deps: col.deps, calls: col.calls, news: col.news, hoisted, bodyDeps: body.deps, bodyCalls: body.calls, constructDeps });
  }
  const byName = new Map<string, number[]>();
  items.forEach((it, idx) => it.names.forEach((n) => byName.set(n, [...(byName.get(n) ?? []), idx])));
  return { items, byName };
}

function declaredNames(s: ts.Statement): string[] {
  if (ts.isVariableStatement(s)) return s.declarationList.declarations.flatMap((d) => bindingNames(d.name));
  if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name) return [s.name.text];
  if (ts.isModuleDeclaration(s) && ts.isIdentifier(s.name)) return [s.name.text];
  return [];
}

/** Names an item needs initialized when it runs, following calls into same-module functions. */
function requiredAt(m: ModuleFacts, item: EvalItem): Map<string, string> {
  // name → "via" explanation
  const need = new Map<string, string>();
  for (const d of item.deps) need.set(d, "");
  const seen = new Set<string>();
  const follow = (fname: string, via: string) => {
    if (seen.has(fname)) return;
    seen.add(fname);
    for (const idx of m.byName.get(fname) ?? []) {
      const f = m.items[idx]!;
      if (!f.hoisted) continue;
      for (const d of f.bodyDeps) if (!need.has(d)) need.set(d, `${via}${fname}()`);
      for (const c of f.bodyCalls) follow(c, `${via}${fname}() → `);
    }
  };
  for (const c of item.calls) follow(c, "");
  for (const n of item.news) {
    for (const idx of m.byName.get(n) ?? []) {
      for (const d of m.items[idx]!.constructDeps) if (!need.has(d)) need.set(d, `new ${n}()`);
    }
  }
  return need;
}

/** R1 violations of one module: "item uses dep" pairs where dep is declared later. */
export function tdzViolations(m: ModuleFacts): Array<{ item: string; dep: string; via: string; decl?: number }> {
  const out: Array<{ item: string; dep: string; via: string; decl?: number }> = [];
  m.items.forEach((item, i) => {
    if (item.hoisted || item.cls === "inert") return;
    for (const [dep, via] of requiredAt(m, item)) {
      (m.byName.get(dep) ?? []).forEach((j, nth) => {
        if (j <= i) return; // declared before (or by this item)
        const d = m.items[j]!;
        // Function declarations are hoisted; inert items (types, ambient declarations) have no TDZ.
        if (d.hoisted || d.cls === "inert") return;
        // `decl`: which of several declarations of the name, so that a new violation isn't taken for an old one.
        out.push({ item: item.key, dep, via, ...(nth > 0 ? { decl: nth } : {}) });
      });
    }
  });
  return out;
}

const violationKey = (v: { item: string; dep: string; decl?: number }) => `${v.item}\0${v.dep}\0${v.decl ?? 0}`;

export type Level = "warn" | "error" | "off";

export interface SafetyOptions {
  effectOrder: Level;
  crossModule: Level;
}

export interface ModuleSnapshot {
  /** repo-relative path → text */
  files: Map<string, string>;
  /** resolve a static import specifier from a file, against this snapshot */
  resolve: (from: string, spec: string) => string | undefined;
}

function importEdges(path: string, text: string, resolve: ModuleSnapshot["resolve"]): string[] {
  const sf = parseSource(path, text);
  const out: string[] = [];
  for (const s of sf.statements) {
    let spec: string | undefined;
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const c = s.importClause;
      const typeOnly = !!c && (c.isTypeOnly || (!c.name && !!c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)));
      if (!typeOnly) spec = s.moduleSpecifier.text;
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) && !s.isTypeOnly) {
      spec = s.moduleSpecifier.text;
    }
    if (spec === undefined) continue;
    const r = resolve(path, spec);
    if (r) out.push(r);
  }
  return out;
}

/** Strongly connected components with more than one module (or a self-import). */
function cycles(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || (graph.get(v) ?? []).includes(v)) out.push(comp.sort());
    }
  };
  for (const v of [...graph.keys()].sort()) if (!idx.has(v)) strong(v);
  return out;
}

function levelToSeverity(l: Level): Diagnostic["severity"] | undefined {
  return l === "off" ? undefined : l === "error" ? "error" : "warning";
}

/**
 * Compare a baseline and a final snapshot. `changed` lists the files that differ (only modules
 * involved in a change are examined, so pre-existing problems elsewhere are never reported).
 */
export function checkEvalOrder(before: ModuleSnapshot, after: ModuleSnapshot, changed: Set<string>, opts: SafetyOptions): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const isSource = (p: string) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(p) && !p.endsWith(".d.ts");
  const factsBefore = new Map<string, ModuleFacts>();
  const factsAfter = new Map<string, ModuleFacts>();
  const fb = (p: string) => {
    if (!factsBefore.has(p)) factsBefore.set(p, analyzeModule(p, before.files.get(p)!));
    return factsBefore.get(p)!;
  };
  const fa = (p: string) => {
    if (!factsAfter.has(p)) factsAfter.set(p, analyzeModule(p, after.files.get(p)!));
    return factsAfter.get(p)!;
  };

  // R1
  for (const p of changed) {
    if (!after.files.has(p) || !isSource(p)) continue;
    const old = new Set(before.files.has(p) ? tdzViolations(fb(p)).map(violationKey) : []);
    for (const v of tdzViolations(fa(p))) {
      if (old.has(violationKey(v))) continue;
      diags.push({
        severity: "error",
        code: "eval-tdz",
        message: `${v.item} reads ${v.dep}${v.via ? ` (through ${v.via})` : ""} while ${p} loads, but ${v.dep} would now be declared after it`,
        file: p,
        fix: `keep ${v.dep} above ${v.item} in the outline`,
      });
    }
  }

  // R2
  const sev2 = levelToSeverity(opts.effectOrder);
  if (sev2) {
    for (const p of changed) {
      if (!after.files.has(p) || !before.files.has(p) || !isSource(p)) continue;
      const a = fa(p).items.filter((i) => i.cls === "effectful").map((i) => i.key);
      const bKeys = fb(p).items.filter((i) => i.cls === "effectful").map((i) => i.key);
      const common = a.filter((k) => bKeys.includes(k));
      const bCommon = bKeys.filter((k) => common.includes(k));
      for (let i = 0; i < common.length; i++) {
        if (common[i] !== bCommon[i]) {
          const x = bCommon[i]!;
          const y = common[i]!;
          diags.push({
            severity: sev2,
            code: "eval-effect-order",
            message: `${p}: ${y} now runs before ${x}; both have side effects when the module loads, so their order may matter`,
            file: p,
            fix: `keep ${x} above ${y} in the outline, or accept the risk`,
          });
          break;
        }
      }
    }
  }

  const sev3 = levelToSeverity(opts.crossModule);
  if (sev3) {
    // R4: effectful items that changed module
    const where = (snap: ModuleSnapshot, facts: (p: string) => ModuleFacts, files: string[]) => {
      const m = new Map<string, string>();
      for (const p of files) if (snap.files.has(p) && isSource(p)) for (const it of facts(p).items) if (it.cls === "effectful" && it.names.length > 0) m.set(it.key, p);
      return m;
    };
    const was = where(before, fb, [...changed]);
    const now = where(after, fa, [...changed]);
    for (const [k, p] of now) {
      const old = was.get(k);
      if (old && old !== p) {
        diags.push({
          severity: sev3,
          code: "eval-side-effect-moved",
          message: `${k} has side effects when its module loads; it moved from ${old} to ${p}, so it now runs when ${p} is first imported (or not at all if nothing imports it)`,
          file: p,
          fix: "make sure that is intended, or leave it where it was",
        });
      }
    }
    // R3: new import cycles involving changed modules
    const graphOf = (snap: ModuleSnapshot) => {
      const g = new Map<string, string[]>();
      for (const [p, t] of snap.files) if (isSource(p)) g.set(p, importEdges(p, t, snap.resolve));
      return g;
    };
    const beforeCycles = cycles(graphOf(before));
    const sameBefore = (a: string, b: string) => beforeCycles.some((c) => c.includes(a) && c.includes(b));
    for (const c of cycles(graphOf(after))) {
      if (!c.some((p) => changed.has(p))) continue;
      const isNew = c.length === 1 ? !beforeCycles.some((b) => b.includes(c[0]!)) : c.some((a) => c.some((b) => a !== b && !sameBefore(a, b)));
      if (!isNew) continue;
      diags.push({
        severity: sev3,
        code: "import-cycle",
        message: `new import cycle: ${[...c, c[0]].join(" → ")}; modules in a cycle may see each other's exports before they are initialized`,
        file: c[0]!,
        fix: "move the shared declarations into a module both can import, or accept the risk",
      });
    }
  }
  return diags;
}

export const RISK_CODES = new Set(["eval-effect-order", "eval-side-effect-moved", "import-cycle"]);
