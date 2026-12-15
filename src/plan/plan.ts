/**
 * The plan: an ordered list of operations derived from an edited outline (design §5.7).
 *
 * Identity convention: every op names its subject by its ORIGINAL identity: the file path and
 * name before any op runs. The exceptions are `reorder` / `reorderMembers`, which describe the
 * FINAL arrangement and therefore use final paths and final names. `move.to` is a final path.
 */
import type { Diagnostic, ExportKind } from "../model.ts";

export type Op =
  | { op: "renameFile"; from: string; to: string }
  | { op: "rename"; file: string; name: string; to: string }
  | { op: "renameMember"; file: string; owner: string; member: string; static: boolean; to: string }
  | {
      op: "renameParam";
      file: string;
      owner: string;
      /** Member name when the parameter belongs to a method/constructor; absent for top-level functions. */
      member?: string;
      static?: boolean;
      signature: number;
      index: number;
      name: string;
      to: string;
    }
  | { op: "move"; file: string; name: string; to: string }
  | { op: "setExport"; file: string; name: string; from: ExportKind; to: ExportKind }
  | { op: "reorder"; file: string; order: string[] }
  | { op: "reorderMembers"; file: string; owner: string; order: string[] }
  | { op: "doc"; file: string; name: string; member?: string; static?: boolean; doc: string | null };

export type OpKind = Op["op"];

/** Phase order in which ops are listed and applied (design §7.2). */
export const PHASES: OpKind[] = ["renameFile", "rename", "renameMember", "renameParam", "move", "setExport", "reorder", "reorderMembers", "doc"];

export interface Plan {
  ops: Op[];
  diagnostics: Diagnostic[];
}

export function hasErrors(p: { diagnostics: Diagnostic[] }): boolean {
  return p.diagnostics.some((d) => d.severity === "error");
}

/** Stable sort of ops into phase order (keeps the relative order within a phase). */
export function sortOps(ops: Op[]): Op[] {
  return ops
    .map((op, i) => ({ op, i }))
    .sort((a, b) => PHASES.indexOf(a.op.op) - PHASES.indexOf(b.op.op) || a.i - b.i)
    .map((x) => x.op);
}

/** Key used in `reorder` orders for items without a name (pinned statements, export lists). */
export function stmtKey(index: number): string {
  return `#stmt${index}`;
}
