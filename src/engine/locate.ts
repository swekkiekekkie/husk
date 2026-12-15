/**
 * Find the syntax nodes that plan ops refer to, by name, in a source file.
 * Mirrors the grouping rules of the outline (overload groups, hidden implementations).
 */
import ts from "typescript";
import { bindingIdentifiers, functionGroupEnd, hasModifier, unwrapExpr } from "../outline/syntax.ts";

export interface TopLevel {
  /** The statements making up the item (several for overload groups). */
  statements: ts.Statement[];
  /** The name node for `name`, if it has one. */
  nameNode: ts.Identifier | undefined;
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

type Container = ts.ClassDeclaration | ts.InterfaceDeclaration | ts.EnumDeclaration | ts.TypeAliasDeclaration;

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

/** Parameter `index` of signature `signature` of a top-level function-like, or a member. */
export function findParameter(
  sf: ts.SourceFile,
  owner: string,
  member: { name: string; static: boolean } | undefined,
  signature: number,
  index: number,
): ts.ParameterDeclaration | undefined {
  const top = findTopLevel(sf, owner);
  if (!top) return undefined;
  let sigs: ts.SignatureDeclaration[];
  if (member) {
    const c = asContainer(top.statements[0]);
    if (!c) return undefined;
    sigs = visibleSignatures(findMembers(c, member.name, member.static, sf).filter((m): m is ts.SignatureDeclaration => ts.isFunctionLike(m)));
  } else {
    const first = top.statements[0]!;
    if (ts.isFunctionDeclaration(first)) sigs = visibleSignatures(top.statements as ts.FunctionDeclaration[]);
    else if (ts.isVariableStatement(first)) {
      const init = first.declarationList.declarations[0]?.initializer;
      const fn = init && unwrapExpr(init);
      sigs = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? [fn] : [];
    } else sigs = [];
  }
  return sigs[signature]?.parameters[index];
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
