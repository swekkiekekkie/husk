/**
 * Source file → outline text per top-level item (design §3.2).
 *
 * Rendering never builds new syntax: an item's outline text is its source text with some
 * ranges (bodies, long initializers) replaced by `…` placeholders. That keeps signatures
 * byte-identical to the source, including the author's formatting.
 */
import ts from "typescript";
import type { SourceOrigin } from "../../../backend-api/model.ts";
import { contentHash, sliceWithReplacements, type Replacement } from "../../../core/util/text.ts";
import { declName, functionGroupEnd, getDoc, hasModifier, parseSource, bindingNames } from "./ast.ts";

export interface RenderOptions {
  /** Initializers longer than this (or multi-line) are elided. */
  maxInitChars: number;
  /** Top-level statements longer than this (or multi-line) are elided. */
  maxStmtChars: number;
}

export const defaultRenderOptions: RenderOptions = { maxInitChars: 60, maxStmtChars: 80 };

/**
 * Bump whenever rendering output changes for the same input. Section hashes include it, so
 * outlines written by an older husk become *stale* (regenerated) rather than looking edited.
 */
export const RENDER_VERSION = 1;

/** Section hash: covers the source text AND everything that influences its rendering. */
export function sectionHash(sourceText: string, opts: RenderOptions): string {
  return contentHash(`${RENDER_VERSION}\0${opts.maxInitChars}\0${opts.maxStmtChars}\0${sourceText}`);
}

export interface RenderedItem {
  doc: string | null;
  text: string;
  origin: SourceOrigin;
}

export interface RenderedSection {
  path: string;
  hash: string;
  reexports: string[];
  items: RenderedItem[];
}

const ELIDED_BLOCK = "{…}";
const ELLIPSIS = "…";

export function renderSource(path: string, text: string, opts: RenderOptions = defaultRenderOptions): RenderedSection {
  const sf = parseSource(path, text);
  const r = new Renderer(sf, opts);
  return { path, hash: sectionHash(text, opts), reexports: r.reexports(), items: r.items() };
}

class Renderer {
  private readonly sf: ts.SourceFile;
  private readonly opts: RenderOptions;
  private readonly text: string;

  constructor(sf: ts.SourceFile, opts: RenderOptions) {
    this.sf = sf;
    this.opts = opts;
    this.text = sf.text;
  }

  reexports(): string[] {
    const out: string[] = [];
    for (const s of this.sf.statements) {
      if (ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) out.push(formatReexport(s));
    }
    return out;
  }

  items(): RenderedItem[] {
    const statements = this.sf.statements;
    const folded = this.foldableExports();
    const out: RenderedItem[] = [];

    for (let i = 0; i < statements.length; ) {
      const s = statements[i]!;

      if (ts.isImportDeclaration(s) || (ts.isImportEqualsDeclaration(s) && !hasModifier(s, ts.SyntaxKind.ExportKeyword))) {
        i++;
        continue;
      }
      if (ts.isExportDeclaration(s) && (s.moduleSpecifier || folded.lists.has(s))) {
        i++; // re-exports go to the header; folded lists are expressed as `export` modifiers
        continue;
      }

      if (ts.isFunctionDeclaration(s) && s.name) {
        const end = functionGroupEnd(statements, i);
        const group = statements.slice(i, end) as ts.FunctionDeclaration[];
        out.push(this.renderFunctionGroup(group, folded.statements.has(s)));
        i = end;
        continue;
      }

      out.push(this.renderSingle(s, folded.statements.has(s)));
      i++;
    }
    return out;
  }

  /**
   * Local `export { a, b }` lists whose names all refer to plain top-level declarations are
   * folded into `export` modifiers on those declarations. Anything else (aliases, type-only,
   * overloads, partially exported multi-binding statements) stays as a pinned export-list item.
   */
  private foldableExports(): { lists: Set<ts.Statement>; statements: Set<ts.Statement> } {
    const statements = this.sf.statements;
    const byName = new Map<string, ts.Statement>();
    for (let i = 0; i < statements.length; i++) {
      const s = statements[i]!;
      if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) for (const n of bindingNames(d.name)) byName.set(n, s);
      } else if (ts.isFunctionDeclaration(s)) {
        // overload groups are never folded
        if (functionGroupEnd(statements, i) === i + 1 && s.name) byName.set(s.name.text, s);
        else if (s.name) byName.set(s.name.text, undefined as unknown as ts.Statement);
      } else if (ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) {
        const n = declName(s);
        if (n) byName.set(n, s);
      }
    }

    const lists = new Set<ts.Statement>();
    const targets = new Set<ts.Statement>();
    const namesPerTarget = new Map<ts.Statement, Set<string>>();
    for (const s of statements) {
      if (!ts.isExportDeclaration(s) || s.moduleSpecifier || s.isTypeOnly || !s.exportClause || !ts.isNamedExports(s.exportClause)) continue;
      const els = s.exportClause.elements;
      const ok = els.every((e) => {
        if (e.isTypeOnly) return false;
        if (e.propertyName && e.propertyName.getText(this.sf) !== e.name.getText(this.sf)) return false;
        const t = byName.get(e.name.text);
        return t !== undefined && !hasModifier(t, ts.SyntaxKind.ExportKeyword) && !hasModifier(t, ts.SyntaxKind.DeclareKeyword);
      });
      if (!ok || els.length === 0) continue;
      lists.add(s);
      for (const e of els) {
        const t = byName.get(e.name.text)!;
        targets.add(t);
        const set = namesPerTarget.get(t) ?? new Set();
        set.add(e.name.text);
        namesPerTarget.set(t, set);
      }
    }
    // A multi-binding variable statement can only be folded if every one of its names is exported.
    for (const t of [...targets]) {
      if (!ts.isVariableStatement(t)) continue;
      const all = t.declarationList.declarations.flatMap((d) => bindingNames(d.name));
      if (!all.every((n) => namesPerTarget.get(t)!.has(n))) {
        // undo: keep every list that references this statement as a pinned item
        for (const l of [...lists]) {
          const ex = (l as ts.ExportDeclaration).exportClause as ts.NamedExports;
          if (ex.elements.some((e) => byName.get(e.name.text) === t)) lists.delete(l);
        }
      }
    }
    const statementsFolded = new Set<ts.Statement>();
    for (const l of lists) {
      for (const e of ((l as ts.ExportDeclaration).exportClause as ts.NamedExports).elements) statementsFolded.add(byName.get(e.name.text)!);
    }
    return { lists, statements: statementsFolded };
  }

  private origin(node: ts.Node, end = node.end): SourceOrigin {
    const doc = getDoc(this.sf, node);
    return { start: doc ? doc.start : node.getStart(this.sf), end };
  }

  private renderFunctionGroup(group: ts.FunctionDeclaration[], fold: boolean): RenderedItem {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const overloads = group.filter((f) => !f.body);
    const doc = getDoc(this.sf, first)?.text ?? null;
    let text: string;
    if (overloads.length > 0) {
      // Callers only see the overload signatures; the implementation signature is hidden.
      const lastOverload = overloads[overloads.length - 1]!;
      const hidden = group.filter((f) => f.body).map((f) => ({ start: f.pos, end: f.end, text: "" }));
      text = sliceWithReplacements(this.text, first.getStart(this.sf), lastOverload.end, hidden);
    } else {
      const repls = group.flatMap((f) => this.bodyReplacement(f.body));
      text = sliceWithReplacements(this.text, first.getStart(this.sf), last.end, repls);
    }
    return { doc, text: fold ? `export ${text}` : text, origin: this.origin(first, last.end) };
  }

  private renderSingle(s: ts.Statement, fold: boolean): RenderedItem {
    const doc = getDoc(this.sf, s)?.text ?? null;
    const repls = this.replacementsFor(s);
    const text = sliceWithReplacements(this.text, s.getStart(this.sf), s.end, repls);
    return { doc, text: fold ? `export ${text}` : text, origin: this.origin(s) };
  }

  private replacementsFor(s: ts.Statement): Replacement[] {
    if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) return [];
    if (ts.isClassDeclaration(s)) return this.classReplacements(s);
    if (ts.isVariableStatement(s)) {
      return s.declarationList.declarations.flatMap((d) => (d.initializer ? this.elideExpr(d.initializer, this.opts.maxInitChars) : []));
    }
    if (ts.isModuleDeclaration(s)) {
      let body: ts.ModuleBody | undefined = s.body;
      while (body && ts.isModuleDeclaration(body)) body = body.body;
      if (body && ts.isModuleBlock(body) && !this.isEmptyBraces(body)) return [{ start: body.getStart(this.sf), end: body.end, text: ELIDED_BLOCK }];
      return [];
    }
    if (ts.isExportAssignment(s)) return this.elideExpr(s.expression, this.opts.maxInitChars);
    if (ts.isFunctionDeclaration(s)) return this.bodyReplacement(s.body);
    return this.elideStatement(s);
  }

  private classReplacements(c: ts.ClassDeclaration): Replacement[] {
    const out: Replacement[] = [];
    const members = c.members;
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      if (ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m)) {
        // Overloaded method: hide the implementation, like top-level overloads.
        const key = memberKey(m, this.sf);
        const prev = members[i - 1];
        const isImplOfOverloads = m.body && prev && (ts.isMethodDeclaration(prev) || ts.isConstructorDeclaration(prev)) && !prev.body && memberKey(prev, this.sf) === key;
        if (isImplOfOverloads) {
          out.push({ start: m.pos, end: m.end, text: "" });
          continue;
        }
        out.push(...this.bodyReplacement(m.body));
      } else if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        out.push(...this.bodyReplacement(m.body));
      } else if (ts.isPropertyDeclaration(m) && m.initializer) {
        out.push(...this.elideExpr(m.initializer, this.opts.maxInitChars));
      } else if (ts.isClassStaticBlockDeclaration(m)) {
        out.push(...this.bodyReplacement(m.body));
      }
    }
    return out;
  }

  private isEmptyBraces(node: ts.Node): boolean {
    return this.text.slice(node.getStart(this.sf) + 1, node.end - 1).trim() === "";
  }

  private bodyReplacement(body: ts.Node | undefined): Replacement[] {
    if (!body || this.isEmptyBraces(body)) return [];
    return [{ start: body.getStart(this.sf), end: body.end, text: ELIDED_BLOCK }];
  }

  /** Replacements for all outermost non-empty blocks under a node (function bodies, statement blocks). */
  private blockReplacements(node: ts.Node): Replacement[] {
    const out: Replacement[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isBlock(n) || ts.isClassStaticBlockDeclaration(n)) {
        const b = ts.isBlock(n) ? n : n.body;
        if (!this.isEmptyBraces(b)) {
          out.push({ start: b.getStart(this.sf), end: b.end, text: ELIDED_BLOCK });
          return;
        }
      }
      ts.forEachChild(n, visit);
    };
    if (ts.isBlock(node)) visit(node);
    else ts.forEachChild(node, visit);
    return out;
  }

  private fits(node: ts.Node, repls: Replacement[], max: number): boolean {
    const t = sliceWithReplacements(this.text, node.getStart(this.sf), node.end, repls);
    return !t.includes("\n") && t.length <= max;
  }

  private whole(node: ts.Node, text: string): Replacement[] {
    return [{ start: node.getStart(this.sf), end: node.end, text }];
  }

  /** Elide an initializer-like expression by its shape when it is too long (design §3.2). */
  private elideExpr(expr: ts.Expression, max: number): Replacement[] {
    const blocks = this.blockReplacements(expr);
    if (this.fits(expr, blocks, max)) return blocks;
    return this.shape(expr, max);
  }

  private shape(e: ts.Expression, max: number): Replacement[] {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e)) {
      return this.shape(e.expression, max);
    }
    if (ts.isArrowFunction(e)) {
      if (ts.isBlock(e.body)) return this.bodyReplacement(e.body);
      return this.whole(e.body, ELLIPSIS);
    }
    if (ts.isFunctionExpression(e)) return this.bodyReplacement(e.body);
    if (ts.isObjectLiteralExpression(e)) return this.whole(e, ELIDED_BLOCK);
    if (ts.isArrayLiteralExpression(e)) return this.whole(e, "[…]");
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
      // Elide the arguments of every call in a chain: `z.object(…).strict()`.
      const repls: Replacement[] = [];
      let cur: ts.Expression = e;
      for (;;) {
        if ((ts.isCallExpression(cur) || ts.isNewExpression(cur)) && cur.arguments && cur.arguments.length > 0) {
          // From just after `(` up to the closing `)` (covers trailing commas and whitespace).
          repls.push({ start: cur.arguments.pos, end: cur.end - 1, text: ELLIPSIS });
        }
        if (ts.isCallExpression(cur) || ts.isNewExpression(cur) || ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur) || ts.isNonNullExpression(cur)) {
          cur = cur.expression;
        } else break;
      }
      const all = [...repls, ...this.blockReplacements(e).filter((b) => !repls.some((r) => b.start >= r.start && b.end <= r.end))];
      if (this.fits(e, all, max)) return all;
      return this.whole(e, ELLIPSIS);
    }
    return this.whole(e, ELLIPSIS);
  }

  private elideStatement(s: ts.Statement): Replacement[] {
    const max = this.opts.maxStmtChars;
    const blocks = this.blockReplacements(s);
    if (this.fits(s, blocks, max)) return blocks;
    if (ts.isExpressionStatement(s)) {
      const inner = this.shape(s.expression, max);
      if (this.fits(s, inner, max)) return inner;
    }
    const preview = sliceWithReplacements(this.text, s.getStart(this.sf), s.end, blocks).split("\n")[0]!.trim();
    const short = preview.length > 50 ? `${preview.slice(0, 50)}${ELLIPSIS}` : preview;
    return this.whole(s, `${ELLIPSIS} /* ${short.replace(/\*\//g, "*\\/")} */;`);
  }
}

function memberKey(m: ts.ClassElement, sf: ts.SourceFile): string {
  const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword) ? "static " : "";
  return isStatic + (m.name ? m.name.getText(sf) : "constructor");
}

/** Normalized one-line summary of a re-export statement, as shown in `// @reexports`. */
export function formatReexport(s: ts.ExportDeclaration): string {
  const spec = (s.moduleSpecifier as ts.StringLiteral).text;
  const type = s.isTypeOnly ? "type " : "";
  if (!s.exportClause) return `${type}* from ${spec}`;
  if (ts.isNamespaceExport(s.exportClause)) return `${type}* as ${s.exportClause.name.text} from ${spec}`;
  const els = s.exportClause.elements.map((e) => {
    const t = e.isTypeOnly ? "type " : "";
    const prop = e.propertyName ? `${ts.isIdentifier(e.propertyName) ? e.propertyName.text : e.propertyName.getText()} as ` : "";
    return `${t}${prop}${e.name.text}`;
  });
  return `${type}{ ${els.join(", ")} } from ${spec}`;
}

