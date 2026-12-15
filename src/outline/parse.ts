/**
 * Outline text → model (design §3.3).
 *
 * This is the ONLY place structure (names, members, params, docs) is extracted. Base models
 * built from real sources go through here too (source → render → print → parse), so edited
 * and base models are guaranteed to be extracted by the same code.
 */
import ts from "typescript";
import type { Diagnostic, ExportKind, Item, ItemKind, Member, MemberKind, Param, Section } from "../model.ts";
import { lineCol, sliceWithReplacements, type Replacement } from "../util/text.ts";
import { prepass, type Marker } from "./prepass.ts";
import { bindingIdentifiers, exportKindOf, functionGroupEnd, getDoc, hasModifier, parseErrors, parseSource, unwrapExpr } from "./syntax.ts";

export interface ParseResult {
  sections: Section[];
  diagnostics: Diagnostic[];
}

const HEADER_RE = /^\/\/ @file\s+(\S+)(?:\s+\[was\s+(\S+)\])?(?:\s+#([0-9a-f]+))?\s*$/;
const REEXPORTS_PREFIX = "// @reexports ";

/** Parse one `.husk` file. `fileName` is only used for diagnostics. */
export function parseOutline(fileName: string, text: string): ParseResult {
  const sections: Section[] = [];
  const diagnostics: Diagnostic[] = [];
  const lines = text.split("\n");

  // Offsets of each line start.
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
    const m = HEADER_RE.exec(headerLine.trimEnd());
    if (!m) {
      diagnostics.push({
        severity: "error",
        code: "bad-section-header",
        message: `malformed section header: ${headerLine.trim()}`,
        file: fileName,
        line: h + 1,
        col: 1,
        fix: "write it as `// @file <path> #<hash>`, `// @file <path> [was <oldPath>] #<hash>`, or `// @file <path>` for a new file",
      });
      return;
    }
    let bodyLine = h + 1;
    const reexports: string[] = [];
    while (bodyLine < lines.length && lines[bodyLine]!.startsWith(REEXPORTS_PREFIX)) {
      reexports.push(...lines[bodyLine]!.slice(REEXPORTS_PREFIX.length).split("; ").map((x) => x.trim()).filter(Boolean));
      bodyLine++;
    }
    const endLine = headerIdx[k + 1] ?? lines.length;
    const bodyStart = lineStarts[bodyLine] ?? text.length;
    const bodyEnd = endLine < lines.length ? lineStarts[endLine]! : text.length;
    const body = text.slice(bodyStart, bodyEnd);
    const path = m[1]!;

    const at = (offset: number) => {
      const lc = lineCol(body, offset);
      return { file: fileName, line: bodyLine + lc.line, col: lc.col };
    };

    const { items, diagnostics: d } = parseSectionBody(path, body, at);
    diagnostics.push(...d);
    const section: Section = { path, hash: m[3] ?? null, reexports, items };
    if (m[2]) section.wasPath = m[2];
    sections.push(section);
  });

  // Duplicate sections for one path are ambiguous.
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
  return { sections, diagnostics };
}

type Locate = (offset: number) => { file: string; line: number; col: number };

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
  const ex = new Extractor(sf, body, pre.markers);
  const items = ex.items();
  diagnostics.push(...ex.diagnostics.map((d) => ({ ...d, ...at(d.offset) })).map(({ offset: _o, ...d }) => d));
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

class Extractor {
  readonly diagnostics: Array<Diagnostic & { offset: number }> = [];
  readonly usedMarkers = new Set<Marker>();
  private readonly sf: ts.SourceFile;
  private readonly original: string;
  private readonly markerByEnd = new Map<number, Marker>();
  private readonly markerRepls: Replacement[];

  constructor(sf: ts.SourceFile, original: string, markers: Marker[]) {
    this.sf = sf;
    this.original = original;
    for (const m of markers) this.markerByEnd.set(m.identEnd, m);
    this.markerRepls = markers.map((m) => ({ start: m.start, end: m.end, text: "" }));
  }

  /** Original outline text of a range, with markers removed (placeholders kept). */
  private slice(start: number, end: number): string {
    return sliceWithReplacements(this.original, start, end, this.markerRepls);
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
          offset: s.getStart(this.sf),
          fix: "remove the import line from the outline",
        });
        i++;
        continue;
      }
      if (ts.isExportDeclaration(s) && s.moduleSpecifier) {
        this.diagnostics.push({
          severity: "error",
          code: "reexport-in-body",
          message: "re-exports are managed by husk and cannot be edited in the outline",
          offset: s.getStart(this.sf),
          fix: "remove this line; re-exports are listed read-only in the `// @reexports` header line",
        });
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
      // A marker on a later overload's name is allowed if it agrees.
      const w = this.wasAt(f.name);
      if (w !== undefined && item.was?.[name] !== w) {
        this.diagnostics.push({
          severity: "error",
          code: "was-mismatch",
          message: `overloads of ${name} disagree about the old name`,
          offset: f.name!.getStart(this.sf),
          fix: "put a single `[was oldName]` marker on the first overload only",
        });
      }
    }
    return item;
  }

  private single(s: ts.Statement): Item {
    if (ts.isClassDeclaration(s)) {
      const name = s.name?.text ?? "default";
      const item = this.base("class", s, [name], exportKindOf(s));
      this.setWas(item, name, s.name);
      item.members = this.classMembers(s.members);
      return item;
    }
    if (ts.isInterfaceDeclaration(s)) {
      const item = this.base("interface", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      item.members = this.typeMembers(s.members);
      return item;
    }
    if (ts.isTypeAliasDeclaration(s)) {
      const item = this.base("type", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      if (ts.isTypeLiteralNode(s.type)) item.members = this.typeMembers(s.type.members);
      return item;
    }
    if (ts.isEnumDeclaration(s)) {
      const item = this.base("enum", s, [s.name.text], exportKindOf(s));
      this.setWas(item, s.name.text, s.name);
      item.members = s.members.map((m) => ({
        kind: "enum-member" as const,
        name: m.name.getText(this.sf),
        static: false,
        doc: this.doc(m),
        params: [],
        ...this.memberWas(m.name),
      }));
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
  private pushMember(out: Member[], m: Member, groupable: boolean): void {
    const prev = out[out.length - 1];
    if (groupable && prev && prev.kind === m.kind && prev.name === m.name && prev.static === m.static) {
      prev.params.push(...m.params);
      if (m.was !== undefined && prev.was === undefined) prev.was = m.was;
      return;
    }
    out.push(m);
  }

  private classMembers(members: ts.NodeArray<ts.ClassElement>): Member[] {
    const out: Member[] = [];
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
      this.pushMember(out, { kind, name, static: isStatic, doc, params, ...this.memberWas(m.name) }, kind === "method" || kind === "constructor");
    }
    return out;
  }

  private typeMembers(members: ts.NodeArray<ts.TypeElement>): Member[] {
    const out: Member[] = [];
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
      this.pushMember(out, { kind, name: this.memberName(m.name), static: false, doc, params, ...this.memberWas(m.name) }, kind !== "property" && kind !== "index-signature");
    }
    return out;
  }
}
