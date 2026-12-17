import type { Diagnostic } from "../../backend-api/model.ts";
import { hasErrors, type Op, type Plan } from "./plan.ts";

export function formatDiagnostic(d: Diagnostic): string {
  const where = d.file ? `${d.file}${d.line ? `:${d.line}:${d.col ?? 1}` : ""} ` : "";
  return `${where}${d.severity} ${d.code}: ${d.message}${d.fix ? `\n  fix: ${d.fix}` : ""}`;
}

/** TS-like member notation: `Repo#find` (instance), `Repo.create` (static), `Repo.#rows` (private). */
export function memberRef(owner: string, member: string, isStatic?: boolean): string {
  return `${owner}${isStatic || member.startsWith("#") ? "." : "#"}${member}`;
}

export function formatOp(op: Op): string {
  const pad = (s: string) => s.padEnd(13);
  switch (op.op) {
    case "renameFile":
      return `${pad("file")}${op.from} → ${op.to}`;
    case "rename":
      return `${pad("rename")}${op.file}:${op.name} → ${op.to}`;
    case "renameMember":
      return `${pad("rename")}${op.file}:${memberRef(op.owner, op.member, op.static)} → ${op.to}`;
    case "renameParam": {
      const fn = op.member === undefined ? op.owner : memberRef(op.owner, op.member, op.static);
      const sig = op.signature > 0 ? ` (signature ${op.signature + 1})` : "";
      return `${pad("rename-param")}${op.file}:${fn}(${op.name}) → ${op.to}${sig}`;
    }
    case "move":
      return `${pad("move")}${op.file}:${op.name} → ${op.to}`;
    case "setExport":
      return `${pad("export")}${op.file}:${op.name} ${op.from} → ${op.to}`;
    case "reorder":
      return `${pad("reorder")}${op.file} [${op.order.join(", ")}]`;
    case "reorderMembers":
      return `${pad("reorder")}${op.file}:${op.owner} [${op.order.join(", ")}]`;
    case "doc": {
      const what = op.member === undefined ? op.name : memberRef(op.name, op.member, op.static);
      return `${pad("doc")}${op.file}:${what}${op.doc === null ? " (removed)" : ""}`;
    }
  }
}

export function formatPlan(plan: Plan): string {
  const errors = plan.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = plan.diagnostics.filter((d) => d.severity === "warning").length;
  const lines = [`husk plan: ${plan.ops.length} op${plan.ops.length === 1 ? "" : "s"}, ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`];
  if (!hasErrors(plan)) for (const op of plan.ops) lines.push(`  ${formatOp(op)}`);
  for (const d of plan.diagnostics) lines.push(formatDiagnostic(d));
  return `${lines.join("\n")}\n`;
}
