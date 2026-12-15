import type { Item, Member, Param, Section } from "./model.ts";
import { normalizeCode, normalizeWs } from "./util/text.ts";

/**
 * Canonical, whitespace-insensitive form of a section, for "does this outline differ from the
 * source?" questions (clobber protection, idempotence). Source origins are ignored.
 */
export function canonicalSection(s: Section): string {
  const params = (ps: Param[][]) => ps.map((l) => l.map((p) => [p.name, p.was ?? null]));
  const member = (m: Member) => [m.kind, m.name, m.static, m.doc === null ? null : normalizeWs(m.doc), params(m.params), m.was ?? null];
  const item = (i: Item) => [
    i.kind,
    i.names,
    i.exported,
    i.doc === null ? null : normalizeWs(i.doc),
    normalizeCode(i.text),
    params(i.params),
    i.members.map(member),
    i.was ?? null,
  ];
  return JSON.stringify([s.path, s.hash, s.wasPath ?? null, s.reexports, s.items.map(item)]);
}

export function sectionsEquivalent(a: Section, b: Section): boolean {
  return canonicalSection(a) === canonicalSection(b);
}
