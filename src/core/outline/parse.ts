/**
 * Outline text → model (design §3.3).
 *
 * This is the ONLY place structure (names, members, params, docs) is extracted. Base models
 * built from real sources go through here too (source → render → print → parse), so edited
 * and base models are guaranteed to be extracted by the same code.
 */
import ts from "typescript";
import type { Diagnostic, ExportKind, Item, ItemKind, Loc, Member, MemberKind, Param, Section } from "../model/model.ts";
import { lineCol, normalizeComment, sliceWithReplacements, type Replacement } from "../util/text.ts";
import { prepass, type Marker } from "./prepass.ts";
import { bindingIdentifiers, exportKindOf, functionGroupEnd, getDoc, hasModifier, parseErrors, parseSource, unwrapExpr } from "../../backends/typescript/syntax/ast.ts";

export interface ParseResult {
  sections: Section[];
  /** Raw text of each section (header through body, trailing blank lines trimmed), parallel to `sections`. */
  raw: string[];
  diagnostics: Diagnostic[];
}

/** A header path: bare, or quoted as a JSON string when it has whitespace, brackets, quotes or `#` (06 §4). */
const PATH = String.raw`(?:"(?:[^"\\]|\\.)*"|[^\s"\[\]#]\S*)`;
const HEADER_RE = new RegExp(String.raw`^\/\/ @file\s+(${PATH})(?:\s+\[was\s+(${PATH})\])?(?:\s+#([0-9a-f]+)(?:\.([0-9a-f]+))?)?\s*$`);

function unquote(p: string): string | undefined {
  if (!p.startsWith('"')) return p;
  try {
    const v: unknown = JSON.parse(p);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}
const REEXPORTS_PREFIX = /^\/\/ @(?:reexports|wiring) /;
const UNREADABLE_PREFIX = "// @unreadable ";

/** Parse one `.husk` file. `fileName` is used for diagnostics and locations. */
export function parseOutline(fileName: string, text: string): ParseResult {
  const sections: Section[] = [];
  const raw: string[] = [];
  const diagnostics: Diagnostic[] = [];
  const lines = text.split("\n");

  const lineStarts: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineStarts.push(off);
    off += l.length + 1;
  }

  const headerIdx: number[] = [];
  lines.forEach((l, i) => {
    if (l.startsWith("// @file")) headerIdx.push(i);
  });

  // Anything before the first header must be blank or a line comment (the banner).
  const preambleEnd = headerIdx[0] ?? lines.length;
  for (let i = 0; i < preambleEnd; i++) {
    const t = lines[i]!.trim();
    if (t !== "" && !t.startsWith("//")) {
      diagnostics.push({
        severity: "error",
        code: "outside-section",
        message: "code outside of a `// @file` section",
        file: fileName,
        line: i + 1,
        col: 1,
        fix: "move it below the `// @file <path>` header of the file it belongs to",
      });
      break;
    }
  }

  headerIdx.forEach((h, k) => {
    const headerLine = lines[h]!;
    const loc: Loc = { file: fileName, line: h + 1, col: 1 };
    const m = HEADER_RE.exec(headerLine.trimEnd());
    const path = m ? unquote(m[1]!) : undefined;
    const wasPath = m?.[2] ? unquote(m[2]) : undefined;
    if (!m || path === undefined || (m[2] && wasPath === undefined)) {
      diagnostics.push({
        severity: "error",
        code: "bad-section-header",
        message: `malformed section header: ${headerLine.trim()}`,
        ...loc,
        fix: 'write it as `// @file <path> #<hash>`, `// @file <path> [was <oldPath>] #<hash>`, or `// @file <path>` for a new file; put a path with spaces in double quotes: `// @file "src/my file.ts"`',
      });
      return;
    }
    let bodyLine = h + 1;
    const reexports: string[] = [];
    let problem: string | undefined;
    for (; bodyLine < lines.length; bodyLine++) {
      const line = lines[bodyLine]!.replace(/\r$/, "");
      const prefix = REEXPORTS_PREFIX.exec(line)?.[0];
      if (prefix) reexports.push(...line.slice(prefix.length).split("; ").map((x) => x.trim()).filter(Boolean));
      else if (line.startsWith(UNREADABLE_PREFIX)) problem = line.slice(UNREADABLE_PREFIX.length).trim();
      else break;
    }
    const endLine = headerIdx[k + 1] ?? lines.length;
    const bodyStart = lineStarts[bodyLine] ?? text.length;
    const bodyEnd = endLine < lines.length ? lineStarts[endLine]! : text.length;
    const body = text.slice(bodyStart, bodyEnd);

    const at = (offset: number): Loc => {
      const lc = lineCol(body, offset);
      return { file: fileName, line: bodyLine + lc.line, col: lc.col };
    };

    const { items, diagnostics: d } = parseSectionBody(path, body, at);
    diagnostics.push(...d);
    const section: Section = { path, hash: m[3] ?? null, reexports, items, loc };
    if (wasPath !== undefined) section.wasPath = wasPath;
    if (problem !== undefined) section.problem = problem;
    if (m[4]) section.bodyHash = m[4];
    sections.push(section);
    raw.push(text.slice(lineStarts[h]!, bodyEnd).replace(/\s+$/, ""));
  });

  const seen = new Map<string, number>();
  for (const s of sections) seen.set(s.path, (seen.get(s.path) ?? 0) + 1);
  for (const [p, n] of seen) {
    if (n > 1) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-section",
        message: `${n} sections for ${p} in this outline file`,
        file: fileName,
        fix: "merge them into a single `// @file` section",
      });
    }
  }
  return { sections, raw, diagnostics };
}

type Locate = (offset: number) => Loc;

export function parseSectionBody(path: string, body: string, at: Locate): { items: Item[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const pre = prepass(body, path);
  for (const d of pre.diagnostics) {
    const { offset, ...rest } = d;
    diagnostics.push({ ...rest, ...at(offset) });
  }
  const sf = parseSource(path, pre.cleaned);
  for (const e of parseErrors(sf)) {
    diagnostics.push({
      severity: "error",
      code: "syntax",
      message: ts.flattenDiagnosticMessageText(e.messageText, " "),
      ...at(e.start),
      fix: "outline sections must be valid TypeScript apart from `[was …]` markers and `…` placeholders",
    });
  }
  const ex = new Extractor(sf, body, pre.markers, at);
  const items = ex.items();
  diagnostics.push(...ex.diagnostics);
  for (const mk of pre.markers) {
    if (!ex.usedMarkers.has(mk)) {
      diagnostics.push({
        severity: "error",
        code: "was-misplaced",
        message: `[was ${mk.old}] is not attached to a declaration, member or parameter name`,
        ...at(mk.start),
        fix: "put the marker directly after the NEW name of a top-level declaration, class/interface/enum member or parameter",
      });
    }
  }
  return { items, diagnostics };
}

interface Span {
  start: number;
  end: number;
}

class Extractor {
  readonly diagnostics: Diagnostic[] = [];
  readonly usedMarkers = new Set<Marker>();
  private readonly sf: ts.SourceFile;
  private readonly original: string;
  private readonly at: Locate;
  private readonly markerByEnd = new Map<number, Marker>();
  private readonly markerRepls: Replacement[];

  constructor(sf: ts.SourceFile, original: string, markers: Marker[], at: Locate) {
    this.sf = sf;
    this.original = original;
    this.at = at;
    for (const m of markers) this.markerByEnd.set(m.identEnd, m);
    this.markerRepls = markers.map((m) => ({ start: m.start, end: m.end, text: "" }));
  }

  /** Original outline text of a range, with markers removed (placeholders kept). */
  private slice(start: number, end: number, cut: Span[] = []): string {
    const inCut = (r: Replacement) => cut.some((c) => r.start >= c.start && r.end <= c.end);
    const repls = [...this.markerRepls.filter((r) => !inCut(r)), ...cut.map((c) => ({ ...c, text: "" }))];
    return sliceWithReplacements(this.original, start, end, repls);
  }

  private error(code: string, message: string, node: ts.Node, fix: string): void {
    this.diagnostics.push({ severity: "error", code, message, ...this.at(node.getStart(this.sf)), fix });
  }

  private wasAt(nameNode: ts.Node | undefined): string | undefined {
    if (!nameNode) return undefined;
    const m = this.markerByEnd.get(nameNode.end);
    if (!m) return undefined;
    this.usedMarkers.add(m);
    return m.old;
  }

  private doc(node: ts.Node): string | null {
    return getDoc(this.sf, node)?.text ?? null;
  }

  /**
   * A member's span with everything that travels with it when members are reordered: its doc,
   * the comments directly above it, and comments on its last line. The comments, which can only
   * move with it, are returned too (06 §6.1).
   */
  private memberSpan(node: ts.Node): { span: Span; comments: string[] } {
    const text = this.sf.text;
    const siblings: readonly ts.Node[] = (node.parent as { members?: ts.NodeArray<ts.Node> }).members ?? [];
    const prev = siblings[siblings.indexOf(node) - 1];
    const prevTrailing = new Set((prev ? (ts.getTrailingCommentRanges(text, prev.end) ?? []) : []).map((r) => r.pos));
    const doc = getDoc(this.sf, node);
    const leading = (ts.getLeadingCommentRanges(text, node.pos) ?? []).filter((r) => !prevTrailing.has(r.pos) && r.pos !== doc?.start);
    const trailing = ts.getTrailingCommentRanges(text, node.end) ?? [];
    const start = Math.min(leading[0]?.pos ?? Infinity, doc?.start ?? Infinity, node.getStart(this.sf));
    const end = trailing.length > 0 ? trailing[trailing.length - 1]!.end : node.end;
    return { span: { start, end }, comments: [...leading, ...trailing].map((r) => normalizeComment(this.slice(r.pos, r.end))) };
  }

  items(): Item[] {
    const out: Item[] = [];
    const st = this.sf.statements;
    for (let i = 0; i < st.length; ) {
      const s = st[i]!;
      if (ts.isImportDeclaration(s) || (ts.isImportEqualsDeclaration(s) && !hasModifier(s, ts.SyntaxKind.ExportKeyword))) {
        this.diagnostics.push({
          severity: "warning",
          code: "import-ignored",
          message: "imports are managed by husk; this line is ignored",
          ...this.at(s.getStart(this.sf)),
          fix: "remove the import line from the outline",
        });
        i++;
        continue;
      }
      if (ts.isExportDeclaration(s) && s.moduleSpecifier) {
        this.error("reexport-in-body", "re-exports are managed by husk and cannot be edited in the outline", s, "remove this line; re-exports are listed read-only in the `// @reexports` header line");
        i++;
        continue;
      }
      if (ts.isFunctionDeclaration(s) && s.name) {
        const end = functionGroupEnd(st, i);
        out.push(this.functionGroup(st.slice(i, end) as ts.FunctionDeclaration[]));
        i = end;
        continue;
      }
      out.push(this.single(s));
      i++;
    }
    return out;
  }

  private base(kind: ItemKind, node: ts.Statement, names: string[], exported: ExportKind, end = node.end): Item {
    return {
      kind,
      names,
      exported,
      doc: this.doc(node),
      text: this.slice(node.getStart(this.sf), end),
      params: [],
      members: [],
      loc: this.at(node.getStart(this.sf)),
    };
  }

  private setWas(item: Item, name: string, nameNode: ts.Node | undefined): void {
    const w = this.wasAt(nameNode);
    if (w !== undefined) (item.was ??= {})[name] = w;
  }

  private functionGroup(group: ts.FunctionDeclaration[]): Item {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const name = first.name!.text;
    const item = this.base("function", first, [name], exportKindOf(first), last.end);
    item.params = group.map((f) => this.params(f.parameters));
    this.setWas(item, name, first.name);
    for (const f of group.slice(1)) {
      const w = this.wasAt(f.name);
      if (w !== undefined && item.was?.[name] !== w) {
        this.error("was-mismatch", `overloads of ${name} disagree about the old name`, f.name!, "put a single `[was oldName]` marker on the first overload only");
      }
    }
    return item;
  }

  /** Attach members and the member-free shell text to a container item. */
  private container(item: Item, node: ts.Node, members: Array<{ member: Member; span: Span }>): void {
    item.members = members.map((m) => m.member);
    item.shell = this.slice(node.getStart(this.sf), node.end, members.map((m) => m.span));
  }

  private single(s: ts.Statement): Item {
    if (ts.isClassDeclaration(s)) {
      const name = s.name?.text ?? "default";
      const item = this.base("class", s, [name], exportKindOf(s));
      this.setWas(item, name, s.name);
      this.container(item, s, this.classMembers(s.members));
      return item;
    }
    if (ts.isInterfaceDeclaration(s)) {
      const item = this.base("interface", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      this.container(item, s, this.typeMembers(s.members));
      return item;
    }
    if (ts.isTypeAliasDeclaration(s)) {
      const item = this.base("type", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      if (ts.isTypeLiteralNode(s.type)) this.container(item, s, this.typeMembers(s.type.members));
      return item;
    }
    if (ts.isEnumDeclaration(s)) {
      const item = this.base("enum", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      this.container(
        item,
        s,
        s.members.map((m) => ({
          member: {
            kind: "enum-member" as const,
            name: m.name.getText(this.sf),
            static: false,
            doc: this.doc(m),
            params: [],
            text: this.slice(m.getStart(this.sf), m.end),
            loc: this.at(m.getStart(this.sf)),
            ...this.memberWas(m.name),
            ...this.comments(this.memberSpan(m).comments),
          },
          span: this.memberSpan(m).span,
        })),
      );
      return item;
    }
    if (ts.isVariableStatement(s)) {
      const ids = s.declarationList.declarations.flatMap((d) => bindingIdentifiers(d.name));
      const item = this.base("variable", s, ids.map((i) => i.text), exportKindOf(s));
      for (const id of ids) this.setWas(item, id.text, id);
      const decls = s.declarationList.declarations;
      if (decls.length === 1 && decls[0]!.initializer) {
        const init = unwrapExpr(decls[0]!.initializer);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) item.params = [this.params(init.parameters)];
      }
      return item;
    }
    if (ts.isModuleDeclaration(s)) {
      const name = s.name.text;
      const item = this.base("namespace", s, [name], exportKindOf(s));
      this.setWas(item, name, s.name);
      return item;
    }
    if (ts.isExportAssignment(s)) {
      return this.base("export-default", s, [s.isExportEquals ? "=" : "default"], "default");
    }
    if (ts.isExportDeclaration(s)) {
      return this.base("export-list", s, [], "no");
    }
    return this.base("stmt", s, [], "no");
  }

  private comments(list: string[]): { comments?: string } {
    return list.length > 0 ? { comments: list.join("\n\0") } : {};
  }

  private memberWas(nameNode: ts.Node | undefined): { was?: string } {
    const w = this.wasAt(nameNode);
    return w === undefined ? {} : { was: w };
  }

  private params(ps: ts.NodeArray<ts.ParameterDeclaration>): Param[] {
    return ps.map((p) => {
      const name = ts.isIdentifier(p.name) ? p.name.text : this.slice(p.name.getStart(this.sf), p.name.end);
      const w = ts.isIdentifier(p.name) ? this.wasAt(p.name) : undefined;
      return w === undefined ? { name } : { name, was: w };
    });
  }

  private memberName(name: ts.PropertyName | undefined): string {
    if (!name) return "";
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
    return this.slice(name.getStart(this.sf), name.end);
  }

  /** Group consecutive same-key signatures (overloads) into one member. */
  private pushMember(out: Array<{ member: Member; span: Span; textStart: number }>, node: ts.Node, m: Omit<Member, "text" | "loc">, groupable: boolean): void {
    const prev = out[out.length - 1];
    const { span, comments } = this.memberSpan(node);
    if (groupable && prev && prev.member.kind === m.kind && prev.member.name === m.name && prev.member.static === m.static) {
      prev.member.params.push(...m.params);
      if (m.was !== undefined && prev.member.was === undefined) prev.member.was = m.was;
      prev.span.end = span.end;
      prev.member.text = this.slice(prev.textStart, node.end);
      // Comments above a later signature are part of the text now; those after it are not.
      const after = (ts.getTrailingCommentRanges(this.sf.text, node.end) ?? []).map((r) => normalizeComment(this.slice(r.pos, r.end)));
      Object.assign(prev.member, this.comments([...(prev.member.comments?.split("\n\0") ?? []), ...after]));
      return;
    }
    const start = node.getStart(this.sf);
    out.push({ member: { ...m, ...this.comments(comments), text: this.slice(start, node.end), loc: this.at(start) }, span, textStart: start });
  }

  private classMembers(members: ts.NodeArray<ts.ClassElement>): Array<{ member: Member; span: Span }> {
    const out: Array<{ member: Member; span: Span; textStart: number }> = [];
    for (const m of members) {
      const isStatic = hasModifier(m, ts.SyntaxKind.StaticKeyword);
      const doc = this.doc(m);
      let kind: MemberKind;
      let params: Param[][] = [];
      if (ts.isConstructorDeclaration(m)) {
        kind = "constructor";
        params = [this.params(m.parameters)];
      } else if (ts.isMethodDeclaration(m)) {
        kind = "method";
        params = [this.params(m.parameters)];
      } else if (ts.isGetAccessorDeclaration(m)) kind = "getter";
      else if (ts.isSetAccessorDeclaration(m)) {
        kind = "setter";
        params = [this.params(m.parameters)];
      } else if (ts.isPropertyDeclaration(m)) kind = "property";
      else if (ts.isIndexSignatureDeclaration(m)) kind = "index-signature";
      else if (ts.isClassStaticBlockDeclaration(m)) kind = "static-block";
      else continue; // semicolon class elements
      const name = kind === "constructor" ? "constructor" : this.memberName(m.name);
      this.pushMember(out, m, { kind, name, static: isStatic, doc, params, ...this.memberWas(m.name) }, kind === "method" || kind === "constructor");
    }
    return out;
  }

  private typeMembers(members: ts.NodeArray<ts.TypeElement>): Array<{ member: Member; span: Span }> {
    const out: Array<{ member: Member; span: Span; textStart: number }> = [];
    for (const m of members) {
      const doc = this.doc(m);
      let kind: MemberKind;
      let params: Param[][] = [];
      if (ts.isPropertySignature(m)) kind = "property";
      else if (ts.isMethodSignature(m)) {
        kind = "method";
        params = [this.params(m.parameters)];
      } else if (ts.isCallSignatureDeclaration(m)) {
        kind = "call-signature";
        params = [this.params(m.parameters)];
      } else if (ts.isConstructSignatureDeclaration(m)) {
        kind = "construct-signature";
        params = [this.params(m.parameters)];
      } else if (ts.isIndexSignatureDeclaration(m)) kind = "index-signature";
      else if (ts.isGetAccessorDeclaration(m)) kind = "getter";
      else if (ts.isSetAccessorDeclaration(m)) {
        kind = "setter";
        params = [this.params(m.parameters)];
      } else continue;
      this.pushMember(out, m, { kind, name: this.memberName(m.name), static: false, doc, params, ...this.memberWas(m.name) }, kind !== "property" && kind !== "index-signature");
    }
    return out;
  }
}
