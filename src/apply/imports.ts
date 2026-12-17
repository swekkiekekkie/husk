/**
 * Import/re-export editing for moves (design §7.2 phase 3).
 *
 * An ImportEditor collects all changes to one file's import and re-export declarations, then
 * rewrites each touched declaration once. Untouched declarations keep their exact text.
 * Module specifiers mirror the style the file already uses (relative / path alias, extension).
 */
import { posix } from "node:path";
import ts from "typescript";
import type { TextEdit, Workspace } from "../engine/workspace.ts";
import { attachedCommentStart, prologueEnd } from "../backends/typescript/syntax/ast.ts";

export interface NamedBinding {
  /** Exported name. */
  name: string;
  /** Local alias (`name as alias`), if any. */
  alias?: string;
  typeOnly: boolean;
}

export type Binding = ({ kind: "named" } & NamedBinding) | { kind: "default"; local: string } | { kind: "namespace"; local: string };

const EXT_RE = /\.(d\.)?(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function stripExt(p: string): string {
  return p.replace(EXT_RE, "");
}

/** The extension an import specifier should carry for `target`, mirroring `styleSpec`. */
function extensionFor(target: string, styleSpec: string | undefined): string {
  if (!styleSpec) return "";
  const m = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.exec(styleSpec);
  if (!m) return "";
  const ext = /\.(mts|cts|ts|tsx|js|jsx|mjs|cjs)$/.exec(target)?.[1] ?? "ts";
  if (m[1] === "ts" || m[1] === "tsx" || m[1] === "mts" || m[1] === "cts") return `.${ext}`;
  // `.js`-style specifiers (NodeNext / ESM)
  return ext === "mts" || ext === "mjs" ? ".mjs" : ext === "cts" || ext === "cjs" ? ".cjs" : ".js";
}

/** Resolve a module specifier from a file to a repo-relative path, or undefined (packages, unresolved). */
export function resolveSpecifier(ws: Workspace, fromFile: string, spec: string): string | undefined {
  const host: ts.ModuleResolutionHost = {
    fileExists: (f) => ws.exists(ws.rel(f)),
    readFile: (f) => (ws.exists(ws.rel(f)) ? ws.read(ws.rel(f)) : undefined),
    directoryExists: (d) => ts.sys.directoryExists(d),
    getCurrentDirectory: () => ws.root,
  };
  const r = ts.resolveModuleName(spec, ws.abs(fromFile), ws.options, host).resolvedModule;
  if (!r || r.isExternalLibraryImport) return undefined;
  const rel = ws.rel(r.resolvedFileName);
  return rel.startsWith("..") ? undefined : rel;
}

/**
 * A specifier from `fromFile` to `target`. `hint` is an existing specifier (and what it resolves to)
 * whose style to mirror: a path alias (`@/util/a`), an extension (`./a.js`), or plain relative.
 */
export function specifierFor(ws: Workspace, fromFile: string, target: string, hint?: { spec: string; resolved: string }): string {
  const candidates: string[] = [];
  const ext = extensionFor(target, hint?.spec ?? projectStyle(ws, fromFile));
  if (hint && !hint.spec.startsWith(".")) {
    // Path alias: find the alias prefix by matching the specifier's tail against the resolved path.
    const specNoExt = stripExt(hint.spec).split("/");
    const resolvedNoExt = stripExt(hint.resolved).split("/");
    for (let k = Math.min(specNoExt.length, resolvedNoExt.length); k >= 1; k--) {
      const tail = specNoExt.slice(-k).join("/");
      if (resolvedNoExt.slice(-k).join("/") !== tail) continue;
      const specPrefix = specNoExt.slice(0, -k).join("/");
      const pathPrefix = resolvedNoExt.slice(0, -k).join("/");
      const t = stripExt(target);
      if (specPrefix !== "" && (pathPrefix === "" || t.startsWith(`${pathPrefix}/`))) {
        candidates.push(`${specPrefix}/${pathPrefix === "" ? t : t.slice(pathPrefix.length + 1)}${ext}`);
      }
      break;
    }
  }
  let rel = posix.relative(posix.dirname(fromFile), stripExt(target));
  if (!rel.startsWith(".")) rel = `./${rel}`;
  candidates.push(`${rel}${ext}`);
  candidates.push(`${rel}${extensionFor(target, "x.js")}`, rel);
  for (const c of candidates) if (resolveSpecifier(ws, fromFile, c) === target) return c;
  return candidates[0]!;
}

const RELATIVE_IMPORT = /from\s+["'](\.{1,2}\/[^"']+)["']/;
const projectStyles = new WeakMap<Workspace, string | null>();

/**
 * The extension style of a file's existing relative imports (".js", ".ts" or none), or, for a file
 * without any, of the project's: under `nodenext` an import without an extension doesn't resolve.
 */
function projectStyle(ws: Workspace, file: string): string | undefined {
  const own = ws.exists(file) ? RELATIVE_IMPORT.exec(ws.read(file))?.[1] : undefined;
  if (own !== undefined) return own;
  if (!projectStyles.has(ws)) {
    const found = ws
      .program()
      .getSourceFiles()
      .filter((f) => !f.isDeclarationFile && !f.fileName.includes("/node_modules/"))
      // As written by the project, not by an earlier phase of this apply.
      .map((f) => RELATIVE_IMPORT.exec(ws.original(ws.rel(f.fileName)) ?? f.text)?.[1])
      .find((spec) => spec !== undefined);
    projectStyles.set(ws, found ?? null);
  }
  return projectStyles.get(ws) ?? undefined;
}

interface ImportState {
  node: ts.ImportDeclaration;
  defaultName?: string | undefined;
  namespace?: string | undefined;
  named: NamedBinding[];
  touched: boolean;
}

interface ReexportState {
  node: ts.ExportDeclaration;
  named: NamedBinding[];
  touched: boolean;
}

interface NewDecl {
  /** Sort key: the position of the import this one replicates (keeps the source file's order). */
  order: number;
  spec: string;
  resolved: string | undefined;
  typeOnly: boolean;
  defaultName?: string;
  namespace?: string;
  named: NamedBinding[];
  reexport: boolean;
}

export class ImportEditor {
  private readonly imports = new Map<ts.ImportDeclaration, ImportState>();
  private readonly reexports = new Map<ts.ExportDeclaration, ReexportState>();
  private readonly added: NewDecl[] = [];
  private readonly ws: Workspace;
  readonly sf: ts.SourceFile;
  readonly file: string;

  constructor(ws: Workspace, file: string, sf: ts.SourceFile) {
    this.ws = ws;
    this.file = file;
    this.sf = sf;
  }

  private importState(decl: ts.ImportDeclaration): ImportState {
    let s = this.imports.get(decl);
    if (!s) {
      const c = decl.importClause;
      const nb = c?.namedBindings;
      s = {
        node: decl,
        defaultName: c?.name?.text,
        namespace: nb && ts.isNamespaceImport(nb) ? nb.name.text : undefined,
        named:
          nb && ts.isNamedImports(nb)
            ? nb.elements.map((e) => ({ name: (e.propertyName ?? e.name).getText(this.sf), ...(e.propertyName ? { alias: e.name.text } : {}), typeOnly: e.isTypeOnly }))
            : [],
        touched: false,
      };
      this.imports.set(decl, s);
    }
    return s;
  }

  private reexportState(decl: ts.ExportDeclaration): ReexportState {
    let s = this.reexports.get(decl);
    if (!s) {
      const ec = decl.exportClause;
      s = {
        node: decl,
        named: ec && ts.isNamedExports(ec) ? ec.elements.map((e) => ({ name: (e.propertyName ?? e.name).getText(this.sf), ...(e.propertyName ? { alias: e.name.getText(this.sf) } : {}), typeOnly: e.isTypeOnly })) : [],
        touched: false,
      };
      this.reexports.set(decl, s);
    }
    return s;
  }

  /** Remove a named import (by local name), the default import, or the namespace import. */
  removeImport(decl: ts.ImportDeclaration, local: string): void {
    const s = this.importState(decl);
    if (s.defaultName === local) s.defaultName = undefined;
    else if (s.namespace === local) s.namespace = undefined;
    else s.named = s.named.filter((n) => (n.alias ?? n.name) !== local);
    s.touched = true;
  }

  removeReexport(decl: ts.ExportDeclaration, exportedName: string): void {
    const s = this.reexportState(decl);
    s.named = s.named.filter((n) => (n.alias ?? n.name) !== exportedName);
    s.touched = true;
  }

  /** Existing import declaration that resolves to `target`, usable for merging. */
  private existingImport(target: string, typeOnly: boolean): ts.ImportDeclaration | undefined {
    for (const st of this.sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue;
      if (!!st.importClause.isTypeOnly !== typeOnly && st.importClause.isTypeOnly) continue; // can't add values to `import type`
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) continue;
      if (resolveSpecifier(this.ws, this.file, st.moduleSpecifier.text) === target) return st;
    }
    return undefined;
  }

  /** True when the file already imports exactly this binding from `target`. */
  hasImport(target: string, b: Binding): boolean {
    for (const st of this.sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      if (resolveSpecifier(this.ws, this.file, st.moduleSpecifier.text) !== target) continue;
      const s = this.importState(st);
      if (b.kind === "default" && s.defaultName === b.local) return true;
      if (b.kind === "namespace" && s.namespace === b.local) return true;
      if (b.kind === "named" && s.named.some((n) => n.name === b.name && n.alias === b.alias)) return true;
    }
    return this.added.some((a) => a.resolved === target && (b.kind === "named" ? a.named.some((n) => n.name === b.name && n.alias === b.alias) : b.kind === "default" ? a.defaultName === b.local : a.namespace === b.local));
  }

  /**
   * Import a binding from `target` (a repo file) or from a package specifier (target undefined).
   * `hint` mirrors an existing specifier's style.
   */
  addImport(target: string | undefined, b: Binding, opts: { packageSpec?: string; hint?: { spec: string; resolved: string }; order?: number } = {}): void {
    if (target === this.file) return;
    if (target !== undefined && this.hasImport(target, b)) return;
    if (target === undefined && opts.packageSpec !== undefined && this.mergePackageImport(opts.packageSpec, b)) return;
    const typeOnly = b.kind === "named" && b.typeOnly;
    if (target !== undefined && b.kind === "named") {
      const existing = this.existingImport(target, typeOnly);
      if (existing) {
        const s = this.importState(existing);
        const declTypeOnly = !!existing.importClause?.isTypeOnly;
        s.named.push({ name: b.name, ...(b.alias ? { alias: b.alias } : {}), typeOnly: b.typeOnly && !declTypeOnly });
        s.touched = true;
        return;
      }
    }
    const spec = opts.packageSpec ?? specifierFor(this.ws, this.file, target!, opts.hint);
    let nd = this.added.find((a) => !a.reexport && a.spec === spec && (b.kind !== "namespace" ? a.namespace === undefined : false));
    if (!nd || b.kind === "namespace") {
      nd = { order: opts.order ?? Number.MAX_SAFE_INTEGER, spec, resolved: target, typeOnly: false, named: [], reexport: false };
      this.added.push(nd);
    }
    if (b.kind === "default") nd.defaultName = b.local;
    else if (b.kind === "namespace") nd.namespace = b.local;
    else nd.named.push({ name: b.name, ...(b.alias ? { alias: b.alias } : {}), typeOnly: b.typeOnly });
  }

  /** For package imports: skip when already imported, or merge into an existing import of that package. */
  private mergePackageImport(spec: string, b: Binding): boolean {
    for (const st of this.sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== spec || !st.importClause) continue;
      const s = this.importState(st);
      if (b.kind === "default" && s.defaultName === b.local) return true;
      if (b.kind === "namespace" && s.namespace === b.local) return true;
      if (b.kind === "named") {
        if (s.named.some((n) => n.name === b.name && n.alias === b.alias)) return true;
        const nb = st.importClause.namedBindings;
        if ((!nb || ts.isNamedImports(nb)) && !(st.importClause.isTypeOnly && !b.typeOnly)) {
          s.named.push({ name: b.name, ...(b.alias ? { alias: b.alias } : {}), typeOnly: b.typeOnly && !st.importClause.isTypeOnly });
          s.touched = true;
          return true;
        }
      }
    }
    return this.added.some((a) => a.spec === spec && (b.kind === "named" ? a.named.some((n) => n.name === b.name && n.alias === b.alias) : b.kind === "default" ? a.defaultName === b.local : a.namespace === b.local));
  }

  /** Re-export a name from `target`, merging into an existing `export { … } from` of that module. */
  addReexport(target: string, b: NamedBinding, hint?: { spec: string; resolved: string }): void {
    if (target === this.file) return;
    for (const st of this.sf.statements) {
      if (!ts.isExportDeclaration(st) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier) || !st.exportClause || !ts.isNamedExports(st.exportClause)) continue;
      if (st.isTypeOnly && !b.typeOnly) continue;
      if (resolveSpecifier(this.ws, this.file, st.moduleSpecifier.text) !== target) continue;
      const s = this.reexportState(st);
      if (!s.named.some((n) => n.name === b.name && n.alias === b.alias)) s.named.push({ ...b, typeOnly: b.typeOnly && !st.isTypeOnly });
      s.touched = true;
      return;
    }
    const spec = specifierFor(this.ws, this.file, target, hint);
    let nd = this.added.find((a) => a.reexport && a.spec === spec);
    if (!nd) {
      nd = { order: Number.MAX_SAFE_INTEGER, spec, resolved: target, typeOnly: false, named: [], reexport: true };
      this.added.push(nd);
    }
    if (!nd.named.some((n) => n.name === b.name && n.alias === b.alias)) nd.named.push(b);
  }

  private quote(): string {
    const first = this.sf.statements.find((s) => (ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) && s.moduleSpecifier);
    const spec = first && (first as ts.ImportDeclaration).moduleSpecifier;
    return spec && this.sf.text[spec.getStart(this.sf)] === "'" ? "'" : '"';
  }

  private semi(): string {
    const first = this.sf.statements.find((s) => ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || ts.isVariableStatement(s));
    return first && !first.getText(this.sf).trimEnd().endsWith(";") ? "" : ";";
  }

  /** Whether this file writes `{a, b}` (no spaces inside braces) rather than `{ a, b }`. */
  private tightBraces(): boolean {
    for (const st of this.sf.statements) {
      if (!ts.isImportDeclaration(st) && !ts.isExportDeclaration(st)) continue;
      const nb = ts.isImportDeclaration(st) ? st.importClause?.namedBindings : st.exportClause;
      if (nb && (ts.isNamedImports(nb) || ts.isNamedExports(nb)) && !nb.getText(this.sf).includes("\n")) return /^\{\S/.test(nb.getText(this.sf));
    }
    return false;
  }

  private namedText(named: NamedBinding[], multiline: boolean): string {
    const parts = named.map((n) => `${n.typeOnly ? "type " : ""}${n.name}${n.alias ? ` as ${n.alias}` : ""}`);
    if (multiline) return `{\n${parts.map((p) => `  ${p},`).join("\n")}\n}`;
    return this.tightBraces() ? `{${parts.join(", ")}}` : `{ ${parts.join(", ")} }`;
  }

  /** All edits for this file (to be combined with other edits on the same snapshot). */
  edits(): TextEdit[] {
    const out: TextEdit[] = [];
    const text = this.sf.text;
    const lineRange = (node: ts.Node) => {
      const start = node.getStart(this.sf);
      let end = node.end;
      if (text[end] === "\r") end++;
      if (text[end] === "\n") end++;
      return { start, end };
    };
    for (const s of this.imports.values()) {
      if (!s.touched) continue;
      const decl = s.node;
      const original = decl.getText(this.sf);
      if (!s.defaultName && !s.namespace && s.named.length === 0) {
        out.push({ ...lineRange(decl), text: "" });
        continue;
      }
      const c = decl.importClause!;
      const multiline = !!(c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.getText(this.sf).includes("\n"));
      const parts = [s.defaultName, s.namespace ? `* as ${s.namespace}` : undefined, s.named.length > 0 ? this.namedText(s.named, multiline) : undefined].filter(Boolean);
      const semi = original.trimEnd().endsWith(";") ? ";" : "";
      out.push({ start: decl.getStart(this.sf), end: decl.end, text: `import ${c.isTypeOnly ? "type " : ""}${parts.join(", ")} from ${decl.moduleSpecifier.getText(this.sf)}${semi}` });
    }
    for (const s of this.reexports.values()) {
      if (!s.touched) continue;
      const decl = s.node;
      if (s.named.length === 0) {
        out.push({ ...lineRange(decl), text: "" });
        continue;
      }
      const multiline = !!decl.exportClause?.getText(this.sf).includes("\n");
      const semi = decl.getText(this.sf).trimEnd().endsWith(";") ? ";" : "";
      out.push({ start: decl.getStart(this.sf), end: decl.end, text: `export ${decl.isTypeOnly ? "type " : ""}${this.namedText(s.named, multiline)} from ${decl.moduleSpecifier!.getText(this.sf)}${semi}` });
    }
    if (this.added.length > 0) {
      const q = this.quote();
      const semi = this.semi();
      const lines = [...this.added].sort((x, y) => x.order - y.order).map((a) => {
        if (a.reexport) return `export ${this.namedText(a.named, false)} from ${q}${a.spec}${q}${semi}`;
        const allTypes = !a.defaultName && !a.namespace && a.named.length > 0 && a.named.every((n) => n.typeOnly);
        const named = allTypes ? a.named.map((n) => ({ ...n, typeOnly: false })) : a.named;
        const parts = [a.defaultName, a.namespace ? `* as ${a.namespace}` : undefined, named.length > 0 ? this.namedText(named, false) : undefined].filter(Boolean);
        return `import ${allTypes ? "type " : ""}${parts.join(", ")} from ${q}${a.spec}${q}${semi}`;
      });
      // After the last import / re-export, or at the top (after leading comments) when there is none.
      const lastImport = [...this.sf.statements].reverse().find((s) => ts.isImportDeclaration(s) || (ts.isExportDeclaration(s) && s.moduleSpecifier));
      // If that declaration is being deleted, the new imports take its place (an insertion
      // inside a deleted range would overlap).
      const deletion = lastImport && out.find((e) => e.text === "" && e.start === lastImport.getStart(this.sf));
      if (deletion) {
        deletion.text = `${lines.join("\n")}\n`;
      } else if (lastImport) {
        out.push({ start: lastImport.end, end: lastImport.end, text: `\n${lines.join("\n")}` });
      } else {
        const at = firstStatementInsertPoint(this.sf);
        const afterPrologue = prologueEnd(this.sf) > 0 && at === this.sf.statements[prologueEnd(this.sf) - 1]!.end;
        const hasCode = this.sf.statements.length > prologueEnd(this.sf);
        out.push({ start: at, end: at, text: afterPrologue ? `\n\n${lines.join("\n")}` : `${lines.join("\n")}\n${hasCode ? "\n" : ""}` });
      }
    }
    return out;
  }
}

/**
 * Where to insert the first import of a file without imports: after the directive prologue
 * (`"use client"`), and after the file header comments, but above the first statement's own
 * comments.
 */
function firstStatementInsertPoint(sf: ts.SourceFile): number {
  const i = prologueEnd(sf);
  const next = sf.statements[i];
  if (!next) {
    const last = sf.statements[i - 1];
    return last ? last.end : sf.text.length;
  }
  if (i > 0) return sf.statements[i - 1]!.end;
  return attachedCommentStart(sf, next);
}
