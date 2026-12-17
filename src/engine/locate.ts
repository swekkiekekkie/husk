/**
 * Find the syntax nodes that plan ops refer to in a source file: by position (what apply does,
 * with the anchors it tracks), or by name (what `husk show` does with a name the user typed).
 * Mirrors the grouping rules of the outline (overload groups, hidden implementations).
 */
import ts from "typescript";
import { bindingIdentifiers, functionGroupEnd, hasModifier, unwrapExpr } from "../backends/typescript/syntax/ast.ts";

export interface TopLevel {
  /** The statements making up the item (several for overload groups). */
  statements: ts.Statement[];
  /** The name node for `name`, if it has one. */
  nameNode: ts.Identifier | undefined;
}

/** Index of the top-level statement that contains `offset`, its leading trivia included; -1 if none. */
export function statementAt(sf: ts.SourceFile, offset: number): number {
  return sf.statements.findIndex((s) => s.pos <= offset && offset < s.end);
}

/** The item whose first statement contains `offset`: the statement, or its overload group. */
export function itemAt(sf: ts.SourceFile, offset: number): TopLevel | undefined {
  const i = statementAt(sf, offset);
  if (i < 0) return undefined;
  const st = sf.statements;
  const statements = st.slice(i, functionGroupEnd(st, i));
  return { statements, nameNode: bindingNodes(statements[0]!).find((n): n is ts.Identifier => ts.isIdentifier(n)) };
}

/** The name nodes of an item's bindings, in the order of `Item.names`. A quoted module name is a string literal. */
export function bindingNodes(s: ts.Statement): ts.Node[] {
  if (ts.isVariableStatement(s)) return s.declarationList.declarations.flatMap((d) => bindingIdentifiers(d.name));
  if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s) || ts.isModuleDeclaration(s)) {
    return s.name ? [s.name] : [];
  }
  return [];
}

/** The top-level declaration that binds `name`. */
export function findTopLevel(sf: ts.SourceFile, name: string): TopLevel | undefined {
  const st = sf.statements;
  for (let i = 0; i < st.length; i++) {
    const s = st[i]!;
    if (ts.isFunctionDeclaration(s) && s.name?.text === name) {
      const end = functionGroupEnd(st, i);
      return { statements: st.slice(i, end), nameNode: s.name };
    }
    if ((ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) && s.name?.text === name) {
      return { statements: [s], nameNode: s.name };
    }
    if ((ts.isClassDeclaration(s) || ts.isFunctionDeclaration(s)) && !s.name && name === "default" && hasModifier(s, ts.SyntaxKind.DefaultKeyword)) {
      return { statements: [s], nameNode: undefined };
    }
    if (ts.isModuleDeclaration(s) && ts.isIdentifier(s.name) && s.name.text === name) return { statements: [s], nameNode: s.name };
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        const id = bindingIdentifiers(d.name).find((x) => x.text === name);
        if (id) return { statements: [s], nameNode: id };
      }
    }
  }
  return undefined;
}

export type Container = ts.ClassDeclaration | ts.InterfaceDeclaration | ts.EnumDeclaration | ts.TypeAliasDeclaration;

export function containerMembers(c: Container): readonly ts.Node[] {
  if (ts.isClassDeclaration(c) || ts.isInterfaceDeclaration(c)) return c.members;
  if (ts.isEnumDeclaration(c)) return c.members;
  return ts.isTypeLiteralNode(c.type) ? c.type.members : [];
}

export function asContainer(s: ts.Statement | undefined): Container | undefined {
  if (!s) return undefined;
  if (ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isEnumDeclaration(s)) return s;
  if (ts.isTypeAliasDeclaration(s) && ts.isTypeLiteralNode(s.type)) return s;
  return undefined;
}

export function memberName(m: ts.Node, sf: ts.SourceFile): string {
  if (ts.isConstructorDeclaration(m)) return "constructor";
  const name = (m as { name?: ts.PropertyName }).name;
  if (!name) return "";
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  return name.getText(sf);
}

export function isStaticMember(m: ts.Node): boolean {
  return hasModifier(m, ts.SyntaxKind.StaticKeyword);
}

function memberKindOf(m: ts.Node): string | undefined {
  if (ts.isConstructorDeclaration(m)) return "constructor";
  if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) return "method";
  if (ts.isGetAccessorDeclaration(m)) return "getter";
  if (ts.isSetAccessorDeclaration(m)) return "setter";
  if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) return "property";
  if (ts.isIndexSignatureDeclaration(m)) return "index-signature";
  if (ts.isCallSignatureDeclaration(m)) return "call-signature";
  if (ts.isConstructSignatureDeclaration(m)) return "construct-signature";
  if (ts.isClassStaticBlockDeclaration(m)) return "static-block";
  if (ts.isEnumMember(m)) return "enum-member";
  return undefined; // `;` in a class body
}

/**
 * The members of a container as the outline lists them, one group per outline member: adjacent
 * signatures of one method are one member, together with their implementation. Mirrors the parser.
 */
export function memberGroups(c: Container, sf: ts.SourceFile): ts.Node[][] {
  const inClass = ts.isClassDeclaration(c);
  const out: ts.Node[][] = [];
  let prev: string | undefined;
  for (const m of containerMembers(c)) {
    const kind = memberKindOf(m);
    if (kind === undefined) continue;
    const groupable = ts.isEnumDeclaration(c) ? false : inClass ? kind === "method" || kind === "constructor" : kind !== "property" && kind !== "index-signature";
    const signature = `${kind}\0${memberName(m, sf)}\0${isStaticMember(m)}`;
    if (groupable && signature === prev) out[out.length - 1]!.push(m);
    else out.push([m]);
    prev = groupable ? signature : undefined;
  }
  return out;
}

/** The member group that contains `offset`. */
export function memberGroupAt(c: Container, sf: ts.SourceFile, offset: number): ts.Node[] | undefined {
  return memberGroups(c, sf).find((g) => g.some((m) => m.pos <= offset && offset < m.end));
}

/** The signatures of an item as the outline numbers them (top-level function-likes). */
export function itemSignatures(top: TopLevel): ts.SignatureDeclaration[] {
  const first = top.statements[0]!;
  if (ts.isFunctionDeclaration(first)) return visibleSignatures(top.statements as ts.FunctionDeclaration[]);
  if (ts.isVariableStatement(first)) {
    const init = first.declarationList.declarations[0]?.initializer;
    const fn = init && unwrapExpr(init);
    return fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? [fn] : [];
  }
  return [];
}

/** The signatures of a member group as the outline numbers them. */
export function memberSignatures(group: readonly ts.Node[]): ts.SignatureDeclaration[] {
  return visibleSignatures(group.filter((m): m is ts.SignatureDeclaration => ts.isFunctionLike(m)));
}

/** All member nodes with the given name and staticness (overloads, implementations, accessor pairs). */
export function findMembers(c: Container, name: string, isStatic: boolean, sf: ts.SourceFile): ts.Node[] {
  return containerMembers(c).filter((m) => memberName(m, sf) === name && isStaticMember(m) === isStatic);
}

/** Name node of a member (for rename positions). */
export function memberNameNode(m: ts.Node): ts.Node | undefined {
  if (ts.isConstructorDeclaration(m)) return undefined;
  return (m as { name?: ts.Node }).name;
}

/**
 * The signatures as the outline numbers them: overload signatures when there are any
 * (the implementation is hidden), else the declarations themselves.
 */
function visibleSignatures<T extends ts.SignatureDeclaration>(decls: T[]): T[] {
  const withoutBody = decls.filter((d) => !("body" in d) || !(d as { body?: unknown }).body);
  return withoutBody.length > 0 && withoutBody.length < decls.length ? withoutBody : decls;
}

/** Deepest node whose span (without leading trivia) contains `pos`. */
export function nodeAt(sf: ts.SourceFile, pos: number): ts.Node {
  let node: ts.Node = sf;
  for (;;) {
    let next: ts.Node | undefined;
    ts.forEachChild(node, (c) => {
      if (!next && c.getStart(sf) <= pos && pos < c.end) next = c;
    });
    if (!next) return node;
    node = next;
  }
}

/** The function-like whose parameters an implementation location belongs to. */
export function enclosingFunctionLike(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodSignature(n)) return n;
    if (ts.isPropertyDeclaration(n) || ts.isPropertyAssignment(n)) {
      const init = n.initializer;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return init;
      return undefined;
    }
    if (ts.isClassDeclaration(n) || ts.isSourceFile(n)) return undefined;
  }
  return undefined;
}

export { visibleSignatures };
