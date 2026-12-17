/**
 * The plan: an ordered list of operations derived from an edited outline (design §5.7).
 *
 * Identity (06 §5.2): every op names its subject by node id (`node`, `nodes`), which is what apply
 * uses. Ids mean something only against the base snapshot the plan was made from. The other fields
 * are for display, and name the subject by its ORIGINAL path and name, except `reorder` and
 * `reorderMembers`, which show the FINAL arrangement with final paths and names. `move.to` is a
 * final path.
 */
import type { Diagnostic, ExportKind } from "../../backend-api/model.ts";
import type { NodeId } from "../../backend-api/model.ts";

export type Op =
  | { op: "renameFile"; from: string; to: string }
  | { op: "rename"; node: NodeId; binding: number; file: string; name: string; to: string }
  | { op: "renameMember"; node: NodeId; file: string; owner: string; member: string; static: boolean; to: string }
  | {
      op: "renameParam";
      /** The function-like item, or the member when the parameter belongs to a method or constructor. */
      node: NodeId;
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
  | { op: "move"; node: NodeId; file: string; name: string; to: string }
  | { op: "setExport"; node: NodeId; file: string; name: string; from: ExportKind; to: ExportKind }
  /** `nodes` is the final order; `order` shows it by name. */
  | { op: "reorder"; file: string; order: string[]; nodes: NodeId[] }
  | { op: "reorderMembers"; node: NodeId; file: string; owner: string; order: string[]; nodes: NodeId[] }
  /** `node` is the item, or the member when `member` is set. */
  | { op: "doc"; node: NodeId; file: string; name: string; member?: string; static?: boolean; doc: string | null };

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
