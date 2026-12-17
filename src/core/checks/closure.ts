/**
 * Outline closure (06 §9.2): outlining the result must give the edited outline, up to the
 * declared renames and the changes the semantic phases derived. Checked on the applied workspace,
 * before anything is written, whatever went wrong on the way there.
 *
 * Strict: which declarations and members a file has, in which order, with which names, kinds and
 * export. Content (text, docs, parameters) may differ only inside a declaration that a semantic
 * phase wrote into: a rename reaches a shorthand property, a moved call loses its namespace
 * qualifier, a parameter rename is carried to an implementation. Those are judged by the binding
 * check (N6). Arrange and docs never explain a difference.
 */
import type { Diagnostic, Item, Section } from "../../backend-api/model.ts";
import { addRename, firstDifference, type RenameMap } from "../diff/compare.ts";
import type { Op } from "../plan/plan.ts";
import { normalizeComment } from "../util/text.ts";

/** Phases whose edits may change what an outline shows of a declaration, beyond the plan. */
const DERIVING = new Set(["file", "rename", "move", "export"]);

export interface ClosureInput {
  base: readonly Section[];
  edited: readonly Section[];
  ops: readonly Op[];
  /** Final path → base section of the applied text (with origins), for every file to check. */
  outline: (path: string) => Section | undefined;
  /** Files the apply changed, by final path. */
  changed: ReadonlySet<string>;
  /** The ranges of a file's final text that edits wrote, and why. */
  written: (path: string) => ReadonlyArray<{ start: number; end: number; reason: string | undefined }>;
  /** `path\0name` of declarations husk exported because moved code needs them. */
  autoExported: ReadonlySet<string>;
}

export function checkClosure(input: ClosureInput): Diagnostic[] {
  const { base, edited, ops } = input;
  const renames: RenameMap = new Map();
  const finalPath = new Map<string, string>();
  const touched = new Set<string>();
  const movedOut = new Set<string>();
  for (const op of ops) {
    if (op.op === "rename") addRename(renames, op.to, op.name);
    if (op.op === "renameMember") addRename(renames, op.to, op.member);
    if (op.op === "renameParam") addRename(renames, op.to, op.name);
    if (op.op === "renameFile") finalPath.set(op.from, op.to);
    if (op.op === "move") {
      movedOut.add(op.node);
      touched.add(op.to);
    }
  }
  for (const op of ops) {
    if (op.op === "reorder") touched.add(op.file);
    else if (op.op === "renameFile") touched.add(op.to);
    else if ("node" in op && op.op !== "move") touched.add(finalPath.get(op.file) ?? op.file);
  }

  // What each file should outline to: its edited section, or, for a file the outlines left out,
  // its old outline without what moved away.
  const intended = new Map<string, Section>();
  for (const s of edited) intended.set(s.path, s);
  for (const s of base) {
    const path = finalPath.get(s.path) ?? s.path;
    if (intended.has(path) || !input.changed.has(path)) continue;
    intended.set(path, { ...s, items: s.items.filter((i) => !movedOut.has(i.id!)) });
  }

  const out: Diagnostic[] = [];
  for (const [path, want] of intended) {
    if (!input.changed.has(path) && !touched.has(path)) continue;
    if (want.problem !== undefined) continue; // no outline to compare with (06 §4); the write boundary judges its bytes
    const got = input.outline(path);
    const why = got ? mismatch(path, want, got, renames, input) : "the file is missing";
    if (why) {
      out.push({
        severity: "error",
        code: "closure-mismatch",
        message: `the result would not match the edited outline of ${path}: ${why}. This is a husk bug, please report it; nothing was written`,
        file: path,
      });
    }
  }
  return out;
}

function mismatch(path: string, want: Section, got: Section, renames: RenameMap, input: ClosureInput): string | null {
  const label = (i: Item) => i.names.join(", ") || i.kind;
  if (want.items.length !== got.items.length) {
    return `it would have ${got.items.length} top-level declarations and statements instead of ${want.items.length} (${got.items.map(label).join(", ")})`;
  }
  const written = input.written(path).filter((r) => DERIVING.has(r.reason ?? ""));
  for (let i = 0; i < want.items.length; i++) {
    const a = want.items[i]!;
    const b = got.items[i]!;
    const at = `item ${i + 1} (${label(a)})`;
    const origin = b.origin!;
    const derived = written.some((r) => r.start <= origin.end && r.end >= origin.start);
    // The name of `declare module "./x"` is a path: a file rename rewires it.
    const pathName = a.kind === "namespace" && /^(export\s+)?declare\s+module\s+["']/.test(a.text) && derived;
    if (a.kind !== b.kind || (a.names.join(",") !== b.names.join(",") && !pathName)) return `${at} would be ${b.kind} ${label(b)}`;
    const exportOk = a.exported === b.exported || (a.exported === "no" && b.exported === "named" && input.autoExported.has(`${path}\0${a.names[0]}`));
    if (!exportOk) return `${at} would be exported as "${b.exported}" instead of "${a.exported}"`;
    const members = (x: Item) => x.members.map((m) => `${m.static ? "static " : ""}${m.kind} ${m.name}`).join("; ");
    if (members(a) !== members(b)) return `${at} would have the members [${members(b)}] instead of [${members(a)}]`;
    const content = contentDifference(a, b, path, renames);
    if (content && !derived) return `${at}: ${content}`;
  }
  return null;
}

/** Where two declarations with the same structure differ in what they say, modulo renames. */
function contentDifference(a: Item, b: Item, path: string, renames: RenameMap): string | null {
  const old = (w: string) => {
    const olds = renames.get(w);
    return olds && olds.size === 1 ? [...olds][0]! : w;
  };
  const words = (t: string | null) => (t === null ? null : normalizeComment(t).replace(/[\p{L}$_#][\p{L}\p{N}$_]*/gu, old));
  if (words(a.doc) !== words(b.doc)) return "its doc would differ";
  const d = firstDifference(a.text, b.text, path, renames, { ignoreExport: true });
  if (d) return `its code would read \`${d.edited}\` where the outline has \`${d.base}\``;
  const params = (x: { params: Array<Array<{ name: string }>> }) => JSON.stringify(x.params.map((s) => s.map((p) => old(p.name))));
  if (params(a) !== params(b)) return "its parameters would differ";
  for (let k = 0; k < a.members.length; k++) {
    const am = a.members[k]!;
    const bm = b.members[k]!;
    if (words(am.doc) !== words(bm.doc)) return `the doc of ${am.name || am.kind} would differ`;
    if ((am.comments ?? "") !== (bm.comments ?? "")) return `the comments of ${am.name || am.kind} would differ`;
    if (params(am) !== params(bm)) return `the parameters of ${am.name || am.kind} would differ`;
  }
  return null;
}
