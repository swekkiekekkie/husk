/**
 * Node identity (06 §5.2). A node is identified by its position in one base snapshot: the file,
 * the hash of the source it was read from, and its child index path (item, then member). Ids are
 * never printed in outlines and mean something only against the snapshot they were made from,
 * which is all a stateless plan needs. Names are for display.
 */

/** `src/a.ts#3f9c1a7e:2` (the third item), `src/a.ts#3f9c1a7e:2.1` (its second member). */
export type NodeId = string;

export interface ParsedNodeId {
  path: string;
  hash: string;
  /** Item index, then member index. */
  indices: number[];
}

export function nodeId(path: string, hash: string, indices: readonly number[]): NodeId {
  return `${path}#${hash}:${indices.join(".")}`;
}

export function parseNodeId(id: NodeId): ParsedNodeId {
  const hashAt = id.lastIndexOf("#");
  const colon = id.indexOf(":", hashAt);
  if (hashAt <= 0 || colon < 0) throw new Error(`not a node id: ${id}`);
  return { path: id.slice(0, hashAt), hash: id.slice(hashAt + 1, colon), indices: id.slice(colon + 1).split(".").map(Number) };
}

/** The id of the item that contains a member, or the item itself. */
export function itemIdOf(id: NodeId): NodeId {
  const { path, hash, indices } = parseNodeId(id);
  return nodeId(path, hash, indices.slice(0, 1));
}

export function isMemberId(id: NodeId): boolean {
  return parseNodeId(id).indices.length > 1;
}
