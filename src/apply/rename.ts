/**
 * Batch renames (design §7.2 phase 2).
 *
 * All rename locations are computed against ONE snapshot and applied together, so swaps
 * (`a→b`, `b→a`) and chains are correct. Semantics (spike S2b): prefix/suffix text is used,
 * so shorthand properties and destructuring keep their object shape, but aliases that TS
 * would introduce at export specifiers just to keep the old public name are dropped, and the
 * rename cascades to the consumers of that export. A husk rename changes the name everywhere.
 *
 * TypeScript does not check whether the new name collides with something; husk does.
 */
import ts from "typescript";
import type { Diagnostic } from "../model.ts";
import type { TextEdit, Workspace } from "../engine/workspace.ts";

export interface RenameRequest {
  /** Current (post file-rename) repo-relative path of the declaring file. */
  file: string;
  /** Start offset of the name node in the current text. */
  pos: number;
  from: string;
  to: string;
  kind: "symbol" | "member" | "param";
  /** Human description for messages, e.g. "src/a.ts:foo". */
  label: string;
  /** For member renames: the container's name node position (for collision checks). */
  containerPos?: number;
  isStatic?: boolean;
}

export interface RenameResult {
  edits: Map<string, TextEdit[]>;
  diagnostics: Diagnostic[];
  /** Number of locations per request (for reporting). */
  counts: number[];
}

const PREFS: ts.UserPreferences = { providePrefixAndSuffixTextForRename: true };

/** Deepest node whose span contains [pos, pos+1). */
function nodeAt(sf: ts.SourceFile, pos: number): ts.Node {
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

function insideJsDoc(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) if (ts.isJSDoc(n)) return true;
  return false;
}

export function computeRenames(ws: Workspace, requests: RenameRequest[]): RenameResult {
  const diagnostics: Diagnostic[] = [];
  const program = ws.program();
  const checker = program.getTypeChecker();
  const edits = new Map<string, TextEdit[]>();
  const counts: number[] = [];
  // declarations being renamed (so a swap partner is not a "conflict")
  const renamedDecls = new Set(requests.map((r) => `${ws.abs(r.file)}:${r.pos}`));
  const isRenamedAway = (s: ts.Symbol): boolean => {
    const target = s.flags & ts.SymbolFlags.Alias ? safeAliased(checker, s) : s;
    return [s, target].some((x) =>
      (x?.declarations ?? []).some((d) => {
        const n = ts.getNameOfDeclaration(d);
        return n !== undefined && renamedDecls.has(`${d.getSourceFile().fileName}:${n.getStart(d.getSourceFile())}`);
      }),
    );
  };
  // (file, new name) → requests introducing that name there (module-level collisions between renames)
  const introduced = new Map<string, Set<number>>();
  const owner = new Map<string, number>(); // "file:start" → request index (overlap detection)

  requests.forEach((req, ri) => {
    const abs = ws.abs(req.file);
    const info = ws.service.getRenameInfo(abs, req.pos, PREFS);
    if (!info.canRename) {
      diagnostics.push({ severity: "error", code: "cannot-rename", message: `cannot rename ${req.label}: ${info.localizedErrorMessage}`, file: req.file });
      counts.push(0);
      return;
    }

    const work: Array<{ file: string; pos: number }> = [{ file: abs, pos: req.pos }];
    const seen = new Set<string>();
    let n = 0;
    while (work.length > 0) {
      const w = work.shift()!;
      const locs = ws.service.findRenameLocations(w.file, w.pos, false, false, PREFS) ?? [];
      for (const loc of locs) {
        const key = `${loc.fileName}:${loc.textSpan.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sf = program.getSourceFile(loc.fileName);
        if (!sf) continue;
        const node = nodeAt(sf, loc.textSpan.start);
        let prefix = loc.prefixText ?? "";
        let suffix = loc.suffixText ?? "";
        const inExportSpecifier = node.parent && ts.isExportSpecifier(node.parent);
        if (inExportSpecifier && req.kind === "symbol" && (suffix === ` as ${req.from}` || prefix === `${req.from} as `)) {
          // TS keeps the old public name; husk renames it and follows the export to its consumers.
          prefix = "";
          suffix = "";
          work.push({ file: loc.fileName, pos: loc.textSpan.start });
        }
        const rel = ws.rel(loc.fileName);
        const edit: TextEdit = { start: loc.textSpan.start, end: loc.textSpan.start + loc.textSpan.length, text: `${prefix}${req.to}${suffix}` };
        const list = edits.get(rel) ?? [];
        const dup = list.find((e) => e.start === edit.start);
        if (dup) {
          if (dup.text !== edit.text && dup.end === edit.end) {
            const other = owner.get(`${rel}:${edit.start}`);
            diagnostics.push({
              severity: "error",
              code: "name-conflict",
              message: `${req.label} and ${other === undefined ? "another rename" : requests[other]!.label} both rename the same reference in ${rel}`,
              file: rel,
            });
          }
          continue;
        }
        list.push(edit);
        edits.set(rel, list);
        owner.set(`${rel}:${edit.start}`, ri);
        n++;

        // Conflict checks.
        if (insideJsDoc(node)) continue;
        if (req.kind === "member") continue; // checked per container below
        if (node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) continue;
        let inScope: ts.Symbol[] = [];
        try {
          inScope = checker.getSymbolsInScope(node, ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias);
        } catch {
          inScope = [];
        }
        const clash = inScope.find((s) => s.name === req.to && !isRenamedAway(s));
        if (clash) {
          const lc = sf.getLineAndCharacterOfPosition(edit.start);
          diagnostics.push({
            severity: "error",
            code: "name-conflict",
            message: `renaming ${req.label} to ${req.to} would collide with an existing ${req.to} visible at ${rel}:${lc.line + 1}:${lc.character + 1}`,
            file: rel,
            line: lc.line + 1,
            col: lc.character + 1,
            fix: `choose a different name than ${req.to}, or rename the existing ${req.to} too`,
          });
        }
        if (req.kind === "symbol") {
          const k = `${rel}\0${req.to}`;
          const set = introduced.get(k) ?? new Set();
          set.add(ri);
          introduced.set(k, set);
        }
      }
    }
    counts.push(n);

    if (req.kind === "member" && req.containerPos !== undefined) {
      const sf = program.getSourceFile(abs)!;
      const cname = nodeAt(sf, req.containerPos);
      const sym = checker.getSymbolAtLocation(cname);
      if (sym) {
        const props = req.isStatic || sym.flags & ts.SymbolFlags.Enum ? checker.getPropertiesOfType(checker.getTypeOfSymbol(sym)) : checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(sym));
        const clash = props.find((p) => p.name === req.to && !isRenamedAway(p));
        if (clash) {
          diagnostics.push({
            severity: "error",
            code: "name-conflict",
            message: `renaming ${req.label} to ${req.to}: ${cname.getText(sf)} already has a member named ${req.to}${clash.declarations?.some((d) => d.getSourceFile() !== sf || !d.parent || ts.getNameOfDeclaration(d.parent as ts.Declaration)?.getText() !== cname.getText(sf)) ? " (possibly inherited)" : ""}`,
            file: req.file,
            fix: `choose a different name than ${req.to}`,
          });
        }
      }
    }
  });

  for (const [k, set] of introduced) {
    if (set.size > 1) {
      const [file, name] = k.split("\0");
      diagnostics.push({
        severity: "error",
        code: "name-conflict",
        message: `${[...set].map((i) => requests[i]!.label).join(" and ")} would all be called ${name} in ${file}`,
        file,
        fix: "give them different names",
      });
    }
  }
  return { edits, diagnostics, counts };
}

function safeAliased(checker: ts.TypeChecker, s: ts.Symbol): ts.Symbol | undefined {
  try {
    return checker.getAliasedSymbol(s);
  } catch {
    return undefined;
  }
}
