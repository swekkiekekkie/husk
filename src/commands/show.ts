/**
 * `husk show <file>#<name>[.member]`: print the real source of one declaration. A cheap read for
 * LLMs that work from the outline and need one body (design §8).
 */
import "../backends/index.ts";
import { readFile } from "node:fs/promises";
import type ts from "typescript";
import { join } from "node:path";
import { asContainer, findMembers, findTopLevel } from "../engine/locate.ts";
import { getDoc, parseSource } from "../backends/typescript/syntax/ast.ts";
import type { HuskConfig } from "../core/project/config.ts";
import { EditError, parseTarget } from "./edit.ts";

export async function runShow(cfg: HuskConfig, spec: string): Promise<string> {
  const t = parseTarget(spec);
  let text: string;
  try {
    text = await readFile(join(cfg.root, t.path), "utf8");
  } catch {
    throw new EditError(`no such file: ${t.path}`);
  }
  const sf = parseSource(t.path, text);
  const top = findTopLevel(sf, t.name);
  if (!top) throw new EditError(`${t.path} has no top-level ${t.name}`);
  let nodes: readonly ts.Node[] = top.statements;
  if (t.member !== undefined) {
    const c = asContainer(top.statements[0]);
    const members = c ? [...findMembers(c, t.member, false, sf), ...findMembers(c, t.member, true, sf)] : [];
    if (members.length === 0) throw new EditError(`${t.name} has no member ${t.member}`);
    nodes = members;
  }
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  const start = getDoc(sf, first)?.start ?? first.getStart(sf);
  const line = sf.getLineAndCharacterOfPosition(start).line + 1;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return `// ${t.path}:${line}\n${text.slice(lineStart, last.end)}\n`;
}
