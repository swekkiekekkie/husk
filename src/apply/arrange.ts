/**
 * Text-level reordering of top-level items and container members (design §7.2 phase 4).
 *
 * A file is cut into segments, one per statement (or member), each running from the end of the
 * previous one to its own end plus trailing same-line comments. Items occupy "slots"; a reorder
 * puts the items' content (comments and doc included) into the slots in the new order, while
 * each slot keeps its own leading whitespace. Statements that are not outline items (imports,
 * re-exports, folded export lists) never move.
 */
import ts from "typescript";
import { memberKey } from "../diff/diff.ts";
import type { MemberKind } from "../model.ts";
import { defaultRenderOptions } from "../outline/render.ts";
import { parseSource } from "../outline/syntax.ts";
import { stmtKey } from "../plan/plan.ts";
import { baseSection } from "../project/base.ts";
import { asContainer, containerMembers, findTopLevel, isStaticMember, memberName } from "../engine/locate.ts";

export class ArrangeError extends Error {}

interface Segment {
  start: number;
  end: number;
  /** Key of the item/member this segment belongs to, or undefined when it is fixed. */
  key: string | undefined;
}

function trailingEnd(text: string, end: number): number {
  const ranges = ts.getTrailingCommentRanges(text, end);
  return ranges && ranges.length > 0 ? ranges[ranges.length - 1]!.end : end;
}

/** Merge consecutive segments with the same key into one. */
function mergeSegments(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && s.key !== undefined && prev.key === s.key) prev.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

function rearrange(text: string, segs: Segment[], order: string[], what: string): string {
  const slots = segs.filter((s) => s.key !== undefined);
  const keys = slots.map((s) => s.key!);
  const sortedA = [...keys].sort();
  const sortedB = [...order].sort();
  if (sortedA.length !== sortedB.length || sortedA.some((k, i) => k !== sortedB[i])) {
    throw new ArrangeError(`cannot reorder ${what}: expected the items [${keys.join(", ")}], got [${order.join(", ")}]`);
  }
  const contentOf = new Map<string, string>();
  for (const s of slots) {
    const raw = text.slice(s.start, s.end);
    contentOf.set(s.key!, raw.slice(raw.length - raw.trimStart().length));
  }
  let out = text.slice(0, segs[0]?.start ?? 0);
  let slot = 0;
  for (const s of segs) {
    const raw = text.slice(s.start, s.end);
    if (s.key === undefined) {
      out += raw;
      continue;
    }
    const leading = raw.slice(0, raw.length - raw.trimStart().length);
    out += leading + contentOf.get(order[slot++]!)!;
  }
  return out + text.slice(segs[segs.length - 1]?.end ?? 0);
}

/** Reorder the top-level items of a file. `order` uses item keys: names[0], or `#stmtN` for pinned items. */
export function reorderTopLevel(path: string, text: string, order: string[]): string {
  const sf = parseSource(path, text);
  const { section } = baseSection(path, text, defaultRenderOptions);
  let pinned = 0;
  const items = section.items.map((it) => ({ key: it.names.length > 0 && !["stmt", "export-list", "export-default"].includes(it.kind) ? it.names[0]! : stmtKey(pinned++), origin: it.origin! }));
  const keyOf = (s: ts.Statement): string | undefined => items.find((i) => i.origin.start <= s.getStart(sf) && s.end <= i.origin.end)?.key;

  const segs: Segment[] = [];
  let prevEnd = 0;
  sf.statements.forEach((s, k) => {
    const key = keyOf(s);
    let start = prevEnd;
    if (k === 0) {
      // Comments before the first item (license headers) stay at the top of the file.
      const item = items.find((i) => i.key === key);
      start = key !== undefined && item ? item.origin.start : 0;
      if (start > 0) segs.push({ start: 0, end: start, key: undefined });
    }
    const end = trailingEnd(text, s.end);
    segs.push({ start, end, key });
    prevEnd = end;
  });
  return rearrange(text, mergeSegments(segs), order, path);
}

function memberKind(m: ts.Node): MemberKind {
  if (ts.isConstructorDeclaration(m)) return "constructor";
  if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) return "method";
  if (ts.isGetAccessorDeclaration(m)) return "getter";
  if (ts.isSetAccessorDeclaration(m)) return "setter";
  if (ts.isIndexSignatureDeclaration(m)) return "index-signature";
  if (ts.isCallSignatureDeclaration(m)) return "call-signature";
  if (ts.isConstructSignatureDeclaration(m)) return "construct-signature";
  if (ts.isClassStaticBlockDeclaration(m)) return "static-block";
  if (ts.isEnumMember(m)) return "enum-member";
  return "property";
}

/** Reorder the members of a container. `order` uses the diff's member keys. */
export function reorderMembers(path: string, text: string, owner: string, order: string[]): string {
  const sf = parseSource(path, text);
  const c = asContainer(findTopLevel(sf, owner)?.statements[0]);
  if (!c) throw new ArrangeError(`cannot reorder members: ${owner} is not a class, interface, enum or object type in ${path}`);
  const members = containerMembers(c);
  const segs: Segment[] = [];
  let prevEnd = members[0]?.pos ?? 0;
  for (const m of members) {
    // Overload signatures and their implementation share a key, so mergeSegments keeps them together.
    const key = memberKey({ name: memberName(m, sf), kind: memberKind(m), static: isStaticMember(m) });
    const end = trailingEnd(text, m.end);
    segs.push({ start: prevEnd, end, key });
    prevEnd = end;
  }
  return rearrange(text, mergeSegments(segs), order, `${owner} in ${path}`);
}
