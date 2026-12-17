/**
 * An in-memory overlay over the project's files plus a TypeScript language service on top
 * (design §7.1). All apply phases edit the overlay; nothing touches the disk until commit.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";
import { toPosix } from "../core/util/text.ts";

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export class EditConflictError extends Error {}

/** Where offsets of a text are after a batch of edits. */
export interface EditMap {
  /**
   * Where an offset of the old text is in the new one. An offset where text was inserted ends up
   * after the insertion; the start of a replaced range maps to the start of its replacement; an
   * offset strictly inside a replaced range has no position (undefined).
   */
  map(offset: number): number | undefined;
  /** Where the text of one of the edits starts in the new text. */
  startOf(edit: TextEdit): number;
}

/** Apply non-overlapping edits (spans refer to the original text), and say where everything went. */
export function applyEditsMapped(text: string, edits: readonly TextEdit[]): { text: string; map: EditMap } {
  const sorted = edits.map((e, i) => ({ e, i })).sort((a, b) => a.e.start - b.e.start || a.i - b.i);
  let out = "";
  let pos = 0;
  const placed: Array<{ e: TextEdit; at: number }> = [];
  for (const { e } of sorted) {
    if (e.start < pos) throw new EditConflictError(`overlapping edits at offset ${e.start}`);
    out += text.slice(pos, e.start);
    placed.push({ e, at: out.length });
    out += e.text;
    pos = e.end;
  }
  const starts = new Map(placed.map((p) => [p.e, p.at]));
  const map = (offset: number): number | undefined => {
    let delta = 0;
    for (const { e, at } of placed) {
      if (offset < e.start) break;
      if (e.start < e.end && offset === e.start) return at;
      if (offset < e.end) return undefined;
      delta = at + e.text.length - e.end;
    }
    return offset + delta;
  };
  return {
    text: out + text.slice(pos),
    map: {
      map,
      startOf: (edit) => {
        const at = starts.get(edit);
        if (at === undefined) throw new Error("not one of the edits of this batch");
        return at;
      },
    },
  };
}

export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  return applyEditsMapped(text, edits).text;
}

/**
 * Positions that apply keeps track of while it edits (06 §5.2): each node's anchor, carried through
 * every edit, file rename, transfer and rearrangement, so no phase has to find a node by its name.
 */
export class Anchors {
  private readonly at = new Map<string, { file: string; offset: number }>();

  set(id: string, file: string, offset: number): void {
    this.at.set(id, { file, offset });
  }

  get(id: string): { file: string; offset: number } | undefined {
    return this.at.get(id);
  }

  delete(id: string): void {
    this.at.delete(id);
  }

  inFile(file: string): Array<{ id: string; offset: number }> {
    return [...this.at].filter(([, a]) => a.file === file).map(([id, a]) => ({ id, offset: a.offset }));
  }

  /** Move every anchor of a file; one without a new position is lost. */
  remap(file: string, map: (offset: number) => number | undefined): void {
    for (const { id, offset } of this.inFile(file)) {
      const now = map(offset);
      if (now === undefined) this.at.delete(id);
      else this.at.set(id, { file, offset: now });
    }
  }

  renameFile(from: string, to: string): void {
    for (const { id, offset } of this.inFile(from)) this.at.set(id, { file: to, offset });
  }
}

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  skipLibCheck: true,
};

export interface WorkspaceOptions {
  root: string;
  /** tsconfig path relative to root; ignored when missing. */
  tsconfig?: string;
  /** Repo-relative source files that must be part of the program (husk's scan). */
  sources: string[];
}

export class Workspace {
  readonly root: string;
  readonly service: ts.LanguageService;
  readonly options: ts.CompilerOptions;
  private readonly overlay = new Map<string, { text: string; version: number }>();
  private readonly deleted = new Set<string>();
  private readonly diskCache = new Map<string, string | undefined>();
  private readonly rootFiles: Set<string>;
  /** Original (disk) text of every file the overlay changed; null for files that did not exist. */
  private readonly originals = new Map<string, string | null>();
  readonly renames: Array<{ from: string; to: string }> = [];
  readonly anchors = new Anchors();
  /** Why the edits made now are made, e.g. the apply phase. Recorded with each range written. */
  reason: string | undefined;
  /** Ranges of the current texts that edits wrote, with their reason (06 §9.2, §9.3). */
  private readonly written = new Map<string, Array<{ start: number; end: number; reason: string | undefined }>>();

  constructor(opts: WorkspaceOptions) {
    this.root = resolve(opts.root);
    const configPath = opts.tsconfig ? join(this.root, opts.tsconfig) : undefined;
    let options: ts.CompilerOptions = { ...DEFAULT_OPTIONS };
    let configFiles: string[] = [];
    if (configPath && existsSync(configPath)) {
      const read = ts.readConfigFile(configPath, ts.sys.readFile);
      if (!read.error) {
        const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath));
        options = parsed.options;
        configFiles = parsed.fileNames;
      }
    }
    // husk must see JS sources too, and never emits.
    this.options = { ...options, allowJs: true, checkJs: options.checkJs ?? false, noEmit: true, declaration: false, composite: false, incremental: false };
    this.rootFiles = new Set([...configFiles.map((f) => resolve(f)), ...opts.sources.map((s) => this.abs(s))]);

    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => [...this.rootFiles],
      getScriptVersion: (f) => String(this.overlay.get(resolve(f))?.version ?? 0),
      getScriptSnapshot: (f) => {
        const t = this.readAbs(resolve(f));
        return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t);
      },
      getCurrentDirectory: () => this.root,
      getCompilationSettings: () => this.options,
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
      fileExists: (f) => this.readAbs(resolve(f)) !== undefined,
      readFile: (f) => this.readAbs(resolve(f)),
      directoryExists: (d) => ts.sys.directoryExists(d) || [...this.overlay.keys()].some((k) => k.startsWith(`${resolve(d)}/`)),
      getDirectories: (d) => ts.sys.getDirectories(d),
      readDirectory: (p, ext, ex, inc, depth) => ts.sys.readDirectory(p, ext, ex, inc, depth),
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    };
    this.service = ts.createLanguageService(host, ts.createDocumentRegistry());
  }

  abs(rel: string): string {
    return isAbsolute(rel) ? resolve(rel) : resolve(this.root, rel);
  }

  rel(abs: string): string {
    return toPosix(relative(this.root, abs));
  }

  private readAbs(abs: string): string | undefined {
    if (this.deleted.has(abs)) return undefined;
    const o = this.overlay.get(abs);
    if (o) return o.text;
    if (!this.diskCache.has(abs)) {
      let t: string | undefined;
      try {
        t = readFileSync(abs, "utf8");
      } catch {
        t = undefined;
      }
      this.diskCache.set(abs, t);
    }
    return this.diskCache.get(abs);
  }

  /** Current text of a repo-relative file. */
  read(rel: string): string {
    const t = this.readAbs(this.abs(rel));
    if (t === undefined) throw new Error(`no such file: ${rel}`);
    return t;
  }

  exists(rel: string): boolean {
    return this.readAbs(this.abs(rel)) !== undefined;
  }

  /**
   * Replace a file's text. `map` says where the old offsets went; without it, the file's anchors
   * are lost if the text changed.
   */
  write(rel: string, text: string, map?: (offset: number) => number | undefined): void {
    const before = this.readAbs(this.abs(rel));
    this.put(rel, text);
    if (map) {
      this.anchors.remap(rel, map);
      const ranges = (this.written.get(rel) ?? []).flatMap((r) => {
        const start = map(r.start);
        const end = map(r.end);
        return start === undefined || end === undefined ? [] : [{ start, end, reason: r.reason }];
      });
      this.written.set(rel, ranges);
    } else if (before !== text) {
      this.anchors.remap(rel, () => undefined);
      this.written.set(rel, [{ start: 0, end: text.length, reason: this.reason }]);
    }
  }

  /** The ranges of a file's current text that edits wrote, and why. */
  writtenIn(rel: string): ReadonlyArray<{ start: number; end: number; reason: string | undefined }> {
    return this.written.get(rel) ?? [];
  }

  private put(rel: string, text: string): void {
    const abs = this.abs(rel);
    if (!this.originals.has(abs)) this.originals.set(abs, this.deleted.has(abs) ? null : (this.readAbs(abs) ?? null));
    this.deleted.delete(abs);
    const prev = this.overlay.get(abs);
    this.overlay.set(abs, { text, version: (prev?.version ?? 0) + 1 });
    this.rootFiles.add(abs);
  }

  edit(rel: string, edits: readonly TextEdit[]): EditMap {
    const r = applyEditsMapped(this.read(rel), edits);
    if (edits.length > 0) {
      this.write(rel, r.text, r.map.map);
      const ranges = this.written.get(rel) ?? [];
      for (const e of edits) ranges.push({ start: r.map.startOf(e), end: r.map.startOf(e) + e.text.length, reason: this.reason });
      this.written.set(rel, ranges);
    }
    return r.map;
  }

  /** Apply a batch of TS file text changes (spans refer to the current overlay text). */
  applyFileChanges(changes: readonly ts.FileTextChanges[]): void {
    const byFile = new Map<string, TextEdit[]>();
    for (const fc of changes) {
      const list = byFile.get(fc.fileName) ?? [];
      for (const c of fc.textChanges) list.push({ start: c.span.start, end: c.span.start + c.span.length, text: c.newText });
      byFile.set(fc.fileName, list);
    }
    for (const [f, edits] of byFile) {
      const rel = this.rel(resolve(f));
      if (!this.exists(rel)) this.write(rel, applyEdits("", edits));
      else this.edit(rel, edits);
    }
  }

  renameFile(from: string, to: string): void {
    const text = this.read(from);
    const absFrom = this.abs(from);
    if (!this.originals.has(absFrom)) this.originals.set(absFrom, text);
    this.overlay.delete(absFrom);
    this.deleted.add(absFrom);
    this.rootFiles.delete(absFrom);
    this.put(to, text);
    this.anchors.renameFile(from, to);
    this.written.set(to, this.written.get(from) ?? []);
    this.written.delete(from);
    this.renames.push({ from, to });
  }

  /** Files whose content differs from disk: repo-relative path → new text (null = deleted). */
  changes(): Map<string, string | null> {
    const out = new Map<string, string | null>();
    for (const [abs, original] of this.originals) {
      const now = this.deleted.has(abs) ? null : (this.overlay.get(abs)?.text ?? null);
      if (now !== original) out.set(this.rel(abs), now);
    }
    return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  /** Original text of a changed file (null when it did not exist before). */
  original(rel: string): string | null | undefined {
    return this.originals.get(this.abs(rel));
  }

  program(): ts.Program {
    const p = this.service.getProgram();
    if (!p) throw new Error("language service has no program");
    return p;
  }

  sourceFile(rel: string): ts.SourceFile {
    const sf = this.program().getSourceFile(this.abs(rel));
    if (!sf) throw new Error(`not part of the program: ${rel}`);
    return sf;
  }
}
