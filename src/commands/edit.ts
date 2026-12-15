/**
 * Imperative ops (design §8): `husk rename`, `husk mv`, `husk reorder`.
 *
 * They are outline edits: they rewrite `.husk` text exactly like a person or LLM would, then
 * report the resulting plan. Nothing is applied. One pipeline, and commands mix freely with
 * hand edits. Outlines are generated first when there are none.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Item, Member, Section } from "../model.ts";
import { parseOutline } from "../outline/parse.ts";
import type { HuskConfig } from "../project/config.ts";
import { readOutlines, runOutline } from "./outline.ts";
import { runPlan, type PlanResult } from "./plan.ts";

export class EditError extends Error {}

interface Located {
  file: string; // outline file (relative to the outline dir)
  section: Section;
  item: Item;
  /** 0-based, inclusive line range of the item's block (doc included) in the outline file. */
  start: number;
  end: number;
}

interface Doc {
  files: Map<string, string[]>;
  sections: Array<{ file: string; section: Section; headerLine: number; endLine: number }>;
}

function load(texts: Map<string, string>): Doc {
  const files = new Map<string, string[]>();
  const sections: Doc["sections"] = [];
  for (const [f, text] of texts) {
    const lines = text.split("\n");
    files.set(f, lines);
    const parsed = parseOutline(f, text);
    const errors = parsed.diagnostics.filter((d) => d.severity === "error");
    if (errors.length > 0) throw new EditError(`${f} has errors; fix them first (\`husk plan\` lists them)`);
    parsed.sections.forEach((s, i) => {
      const headerLine = s.loc!.line - 1;
      const next = parsed.sections[i + 1];
      let endLine = next ? next.loc!.line - 2 : lines.length - 1;
      while (endLine > headerLine && lines[endLine]!.trim() === "") endLine--;
      sections.push({ file: f, section: s, headerLine, endLine });
    });
  }
  return { files, sections };
}

function blockOf(item: Item): { start: number; end: number } {
  const docLines = item.doc ? item.doc.split("\n").length : 0;
  const first = item.loc!.line - 1;
  return { start: first - docLines, end: first + item.text.split("\n").length - 1 };
}

function findSection(doc: Doc, path: string) {
  const s = doc.sections.find((x) => x.section.path === path);
  if (!s) throw new EditError(`no outline section for ${path}`);
  return s;
}

function findItem(doc: Doc, path: string, name: string): Located {
  const s = findSection(doc, path);
  const item = s.section.items.find((i) => i.names.includes(name));
  if (!item) {
    const names = s.section.items.flatMap((i) => i.names);
    throw new EditError(`${path} has no top-level ${name} in the outline${names.length ? ` (it has: ${names.slice(0, 12).join(", ")})` : ""}`);
  }
  const b = blockOf(item);
  return { file: s.file, section: s.section, item, ...b };
}

/** `src/a.ts#name`, `src/a.ts#Owner.member` → parts. */
export function parseTarget(spec: string): { path: string; name: string; member?: string } {
  const hash = spec.lastIndexOf("#");
  if (hash <= 0 || hash === spec.length - 1) throw new EditError(`expected <file>#<name>, got "${spec}"`);
  const path = spec.slice(0, hash);
  const rest = spec.slice(hash + 1);
  const dot = rest.indexOf(".");
  return dot > 0 ? { path, name: rest.slice(0, dot), member: rest.slice(dot + 1) } : { path, name: rest };
}

const IDENT = /^[\p{L}$_#][\p{L}\p{N}$_]*$/u;

/** Replace the first whole-word `name` on a line with `to[was name]` (or just the name if a marker follows). */
function renameOnLine(line: string, name: string, to: string): string {
  const re = new RegExp(`(^|[^\\p{L}\\p{N}$_#])(${name.replace(/[$#]/g, "\\$&")})(?![\\p{L}\\p{N}$_])`, "u");
  const m = re.exec(line);
  if (!m) throw new EditError(`cannot find ${name} on its outline line: ${line.trim()}`);
  const at = m.index + m[1]!.length;
  const after = line.slice(at + name.length);
  const hasMarker = /^\s*\[was\s/.test(after);
  return `${line.slice(0, at)}${to}${hasMarker ? "" : `[was ${name}]`}${after}`;
}

async function ensureOutlines(cfg: HuskConfig): Promise<Map<string, string>> {
  let texts = await readOutlines(cfg);
  if (texts.size === 0) {
    await runOutline(cfg);
    texts = await readOutlines(cfg);
  }
  return texts;
}

async function save(cfg: HuskConfig, doc: Doc): Promise<void> {
  for (const [f, lines] of doc.files) await writeFile(join(cfg.root, cfg.outlineDir, f), lines.join("\n"));
}

export async function runRename(cfg: HuskConfig, spec: string, to: string): Promise<PlanResult> {
  if (!IDENT.test(to)) throw new EditError(`"${to}" is not a valid identifier`);
  const t = parseTarget(spec);
  const doc = load(await ensureOutlines(cfg));
  const loc = findItem(doc, t.path, t.name);
  const lines = doc.files.get(loc.file)!;
  if (t.member === undefined && loc.item.kind === "namespace" && /^\s*(export\s+)?declare\s+(global\b|module\s+["'])/.test(loc.item.text)) {
    throw new EditError(`${t.name} is a \`declare global\` / \`declare module "…"\` augmentation; it has no name that can be renamed`);
  }
  if (t.member === undefined) {
    const line = loc.item.loc!.line - 1;
    lines[line] = renameOnLine(lines[line]!, t.name, to);
    // Further overload signatures carry the same name: rename them too (no second marker).
    if (loc.item.kind === "function" && loc.item.params.length > 1) {
      const re = new RegExp(`(\\bfunction\\s+)${t.name.replace(/[$]/g, "\\$&")}(?![\\p{L}\\p{N}$_])`, "u");
      for (let i = line + 1; i <= loc.end; i++) lines[i] = lines[i]!.replace(re, `$1${to}`);
    }
  } else {
    const m: Member | undefined = loc.item.members.find((x) => x.name === t.member);
    if (!m) throw new EditError(`${t.name} has no member ${t.member}${loc.item.members.length ? ` (it has: ${loc.item.members.map((x) => x.name).filter(Boolean).join(", ")})` : ""}`);
    // Getter/setter pairs: rename both.
    for (const mm of loc.item.members.filter((x) => x.name === t.member)) {
      const line = mm.loc!.line - 1;
      lines[line] = renameOnLine(lines[line]!, t.member, to);
    }
  }
  await save(cfg, doc);
  return runPlan(cfg);
}

/** Cut an item's block (and one adjacent blank line) out of its file; returns the lines. */
function cut(doc: Doc, loc: Located): string[] {
  const lines = doc.files.get(loc.file)!;
  const block = lines.slice(loc.start, loc.end + 1);
  let start = loc.start;
  let end = loc.end;
  if (lines[end + 1]?.trim() === "" && (start === 0 || lines[start - 1]?.trim() === "")) end++;
  lines.splice(start, end - start + 1);
  return block;
}

/** Insert a block after line `at` (0-based), keeping blank lines around multi-line neighbours. */
function insertAfter(lines: string[], at: number, block: string[]): void {
  const prev = lines[at];
  const blank = block.length > 1 && prev !== undefined && prev.trim() !== "" && !prev.startsWith("// @");
  lines.splice(at + 1, 0, ...(blank ? [""] : []), ...block);
}

function reload(doc: Doc): Doc {
  return load(new Map([...doc.files].map(([f, l]) => [f, l.join("\n")])));
}

export async function runMove(cfg: HuskConfig, spec: string, toPath: string, opts: { after?: string } = {}): Promise<PlanResult> {
  const t = parseTarget(spec);
  if (t.member) throw new EditError("members cannot be moved; move the whole declaration");
  const names = t.name.split(",").map((n) => n.trim()).filter(Boolean);
  let doc = load(await ensureOutlines(cfg));
  const blocks: string[][] = [];
  for (const n of names) {
    const loc = findItem(doc, t.path, n);
    blocks.push(cut(doc, loc));
    doc = reload(doc);
  }
  const target = doc.sections.find((s) => s.section.path === toPath);
  if (!target) {
    // A new file: a new section at the end of the source's outline file.
    const file = findSection(doc, t.path).file;
    const lines = doc.files.get(file)!;
    while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
    lines.push("", `// @file ${toPath}`, ...blocks.flatMap((b, i) => (i > 0 && (b.length > 1 || blocks[i - 1]!.length > 1) ? ["", ...b] : b)), "");
  } else {
    let at = target.endLine;
    if (opts.after) at = findItem(doc, toPath, opts.after).end;
    const lines = doc.files.get(target.file)!;
    for (const b of [...blocks].reverse()) insertAfter(lines, at, b);
  }
  await save(cfg, doc);
  return runPlan(cfg);
}

export async function runReorder(cfg: HuskConfig, path: string, name: string, where: { before?: string; after?: string }): Promise<PlanResult> {
  const anchor = where.before ?? where.after;
  if (!anchor || (where.before && where.after)) throw new EditError("give exactly one of --before <name> or --after <name>");
  let doc = load(await ensureOutlines(cfg));
  const block = cut(doc, findItem(doc, path, name));
  doc = reload(doc);
  const a = findItem(doc, path, anchor);
  const lines = doc.files.get(a.file)!;
  if (where.after) insertAfter(lines, a.end, block);
  else lines.splice(a.start, 0, ...block, ...(block.length > 1 ? [""] : []));
  await save(cfg, doc);
  return runPlan(cfg);
}
