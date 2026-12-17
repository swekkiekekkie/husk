/**
 * Text-level reordering of top-level items and container members (design §7.2 phase 4).
 *
 * A file is cut into segments, one per statement (or member), each running from the end of the
 * previous one to its own end plus trailing same-line comments. Items occupy "slots"; a reorder
 * puts the items' content (comments and doc included) into the slots in the new order, while
 * each slot keeps its own leading whitespace. Statements that are not outline items (imports,
 * re-exports, folded export lists) never move.
 *
 * Putting text into other slots can change what it means: a line comment swallows what now follows
 * it, separators end up in the wrong place, statements fuse without a semicolon. So the result is
 * parsed, and must contain exactly the same nodes in exactly the requested order.
 */
import ts from "typescript";
import type { SourceOrigin } from "../backend-api/model.ts";
import { renderSource } from "../backends/typescript/syntax/render.ts";
import { parseErrors, parseSource } from "../backends/typescript/syntax/ast.ts";
import { asContainer, containerMembers, memberGroups, statementAt } from "../engine/locate.ts";

export class ArrangeError extends Error {}

/** The arrangement would remove or invent text: never a user's error (06 §9.3). */
export class ConservationError extends Error {}

/** The rearranged text, and where each offset of the old text went. */
export interface Rearranged {
  text: string;
  map: (offset: number) => number | undefined;
}

/** Says which item or member a range of the current text is: its node id, from apply's anchors. */
export type KeyAt = (start: number, end: number) => string | undefined;

interface Segment {
  start: number;
  end: number;
  /** Key of the item/member this segment belongs to, or undefined when it is fixed. */
  key: string | undefined;
  /** Text of each statement or member in the segment. */
  nodes: string[];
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
    if (prev && s.key !== undefined && prev.key === s.key) {
      prev.end = s.end;
      prev.nodes.push(...s.nodes);
    } else out.push({ ...s, nodes: [...s.nodes] });
  }
  return out;
}

function rearrange(text: string, segs: Segment[], order: string[], what: string): Rearranged & { nodes: string[] } {
  const slots = segs.filter((s) => s.key !== undefined);
  const keys = slots.map((s) => s.key!);
  const sortedA = [...keys].sort();
  const sortedB = [...order].sort();
  if (new Set(keys).size !== keys.length || sortedA.length !== sortedB.length || sortedA.some((k, i) => k !== sortedB[i])) {
    throw new ArrangeError(`cannot reorder ${what}: the code doesn't have the items the plan expects (this is a husk bug, please report it)`);
  }
  const contentOf = new Map<string, { start: number; text: string }>();
  const nodesOf = new Map(slots.map((s) => [s.key!, s.nodes]));
  const nodes: string[] = [];
  for (const s of slots) {
    const raw = text.slice(s.start, s.end);
    const lead = raw.length - raw.trimStart().length;
    contentOf.set(s.key!, { start: s.start + lead, text: raw.slice(lead) });
  }
  // Pieces of the old text and where they land in the new one.
  const moved: Array<{ from: number; to: number; len: number }> = [];
  const head = segs[0]?.start ?? 0;
  moved.push({ from: 0, to: 0, len: head });
  let out = text.slice(0, head);
  let slot = 0;
  for (const s of segs) {
    const raw = text.slice(s.start, s.end);
    if (s.key === undefined) {
      moved.push({ from: s.start, to: out.length, len: raw.length });
      out += raw;
      nodes.push(...s.nodes);
      continue;
    }
    const leading = raw.slice(0, raw.length - raw.trimStart().length);
    moved.push({ from: s.start, to: out.length, len: leading.length });
    out += leading;
    const key = order[slot++]!;
    const content = contentOf.get(key)!;
    moved.push({ from: content.start, to: out.length, len: content.text.length });
    out += content.text;
    nodes.push(...nodesOf.get(key)!);
  }
  const tail = segs[segs.length - 1]?.end ?? 0;
  moved.push({ from: tail, to: out.length, len: text.length - tail });
  const result = out + text.slice(tail);
  conserved(text, result, moved, what);
  const map = (offset: number) => {
    if (offset === text.length) return result.length;
    const m = moved.find((x) => x.from <= offset && offset < x.from + x.len);
    return m ? m.to + offset - m.from : undefined;
  };
  return { text: result, nodes, map };
}

/** Conservation for arrange: the result is the old text cut into pieces and put back in another order, every piece exactly once. */
function conserved(before: string, after: string, pieces: ReadonlyArray<{ from: number; to: number; len: number }>, what: string): void {
  const contiguous = (key: "from" | "to", total: number) => {
    let at = 0;
    for (const p of [...pieces].filter((x) => x.len > 0).sort((x, y) => x[key] - y[key])) {
      if (p[key] !== at) return false;
      at += p.len;
    }
    return at === total;
  };
  const same = pieces.every((p) => before.slice(p.from, p.from + p.len) === after.slice(p.to, p.to + p.len));
  if (!contiguous("from", before.length) || !contiguous("to", after.length) || !same) {
    throw new ConservationError(`reordering ${what} would not keep the code exactly as it is, only in another order; this is a husk bug, please report it`);
  }
}

/** The reordered text, if it still says the same things in the requested order. */
function checked(before: ts.SourceFile, after: Rearranged & { nodes: string[] }, nodesIn: (sf: ts.SourceFile) => readonly ts.Node[], what: string): Rearranged {
  const sf = parseSource(before.fileName, after.text);
  const found = nodesIn(sf).map((n) => n.getText(sf));
  if (parseErrors(sf).length > parseErrors(before).length || found.length !== after.nodes.length || found.some((t, i) => t !== after.nodes[i])) {
    throw new ArrangeError(
      `cannot reorder ${what}: with its separators, semicolons and comments where they are, the code would break in that order. Restore the order, or reorder it in the code`,
    );
  }
  return { text: after.text, map: after.map };
}

/** Reorder the top-level items of a file. `order` lists the keys `keyAt` gives the items. */
export function reorderTopLevel(path: string, text: string, order: string[], keyAt: KeyAt): Rearranged {
  const sf = parseSource(path, text);
  const items = renderSource(path, text).items.map((it) => ({ key: keyOf(keyAt, it.origin, path), origin: it.origin }));
  const keyOfStatement = (s: ts.Statement): string | undefined => items.find((i) => i.origin.start <= s.getStart(sf) && s.end <= i.origin.end)?.key;

  const segs: Segment[] = [];
  let prevEnd = 0;
  sf.statements.forEach((s, k) => {
    const key = keyOfStatement(s);
    let start = prevEnd;
    if (k === 0) {
      // Comments before the first item (license headers) stay at the top of the file.
      const item = items.find((i) => i.key === key);
      start = key !== undefined && item ? item.origin.start : 0;
      if (start > 0) segs.push({ start: 0, end: start, key: undefined, nodes: [] });
    }
    const end = trailingEnd(text, s.end);
    segs.push({ start, end, key, nodes: [s.getText(sf)] });
    prevEnd = end;
  });
  return checked(sf, rearrange(text, mergeSegments(segs), order, path), (f) => f.statements, path);
}

function keyOf(keyAt: KeyAt, at: SourceOrigin, what: string): string {
  const key = keyAt(at.start, at.end);
  if (key === undefined) throw new ArrangeError(`cannot reorder ${what}: husk lost track of one of its items (this is a husk bug, please report it)`);
  return key;
}

/**
 * Reorder the members of the container whose statement contains `containerAt` (`owner`, for
 * messages). `order` lists the keys `keyAt` gives the members.
 */
export function reorderMembers(path: string, text: string, containerAt: number, owner: string, order: string[], keyAt: KeyAt): Rearranged {
  const sf = parseSource(path, text);
  const index = statementAt(sf, containerAt);
  const c = asContainer(sf.statements[index]);
  const what = `${owner} in ${path}`;
  if (!c) throw new ArrangeError(`cannot reorder ${what}: husk lost track of their container (this is a husk bug, please report it)`);
  const keys = new Map<ts.Node, string>();
  for (const g of memberGroups(c, sf)) {
    const key = keyOf(keyAt, { start: g[0]!.getStart(sf), end: g[g.length - 1]!.end }, what);
    for (const m of g) keys.set(m, key);
  }
  const members = containerMembers(c);
  const segs: Segment[] = [];
  let prevEnd = members[0]?.pos ?? 0;
  members.forEach((m) => {
    const end = trailingEnd(text, m.end);
    segs.push({ start: prevEnd, end, key: keys.get(m), nodes: [m.getText(sf)] });
    prevEnd = end;
  });
  const membersIn = (f: ts.SourceFile) => {
    const container = asContainer(f.statements[index]);
    return container ? containerMembers(container) : [];
  };
  return checked(sf, rearrange(text, mergeSegments(segs), order, what), membersIn, what);
}
