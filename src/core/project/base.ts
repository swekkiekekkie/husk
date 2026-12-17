/**
 * The base model: what the outline of the current sources is. Defined as
 * parse(print(render(source))), so it is extracted by exactly the same code as edited outlines.
 */
import { isUtf8 } from "node:buffer";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { nodeId } from "../model/identity.ts";
import type { Diagnostic, Section } from "../../backend-api/model.ts";
import { parseOutline } from "../outline/parse.ts";
import { printSection, RESERVED_LINE, sectionHash } from "../outline/print.ts";
import type { RenderOptions } from "../../backend-api/syntax.ts";
import { frontendFor } from "./registry.ts";

export interface BaseSection extends Section {
  /** The printed outline text of this section (no trailing newline). */
  printed: string;
}

/** A section for a file husk can't outline: header and problem line only (06 §4). */
function unreadable(path: string, hash: string, problem: string): BaseSection {
  const section = { path, hash, reexports: [], items: [], problem };
  return { ...section, printed: printSection(section) };
}

/**
 * The base section of one file. A file husk can't outline doesn't stop the project: its section
 * says why, and can't be edited. `utf8` is false for a file whose bytes aren't valid UTF-8.
 */
export function baseSection(path: string, sourceText: string, opts: RenderOptions, utf8 = true): { section: BaseSection; diagnostics: Diagnostic[] } {
  const frontend = frontendFor(path);
  const file = frontend.render(path, sourceText, opts);
  const rendered = { path, hash: sectionHash(sourceText, frontend.fingerprint(opts)), reexports: file.wiring, items: file.items };
  if (!utf8) {
    return { section: unreadable(path, rendered.hash, "it is not valid UTF-8"), diagnostics: [warning(path, "unreadable-file", `${path} is not valid UTF-8, so husk shows no outline for it and won't change it`)] };
  }
  const printed = printSection(rendered);
  const reserved = rendered.items.flatMap((it) => `${it.doc ?? ""}\n${it.text}`.split("\n")).find((l) => RESERVED_LINE.test(l));
  if (reserved !== undefined) {
    const problem = `a line of its code would read as husk's own: ${reserved.slice(0, 40)}`;
    return { section: unreadable(path, rendered.hash, problem), diagnostics: [warning(path, "unreadable-file", `${path}: ${problem}, so husk shows no outline for it`)] };
  }
  const parsed = parseOutline(path, printed);
  const section = parsed.sections[0];
  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (!section || errors.length > 0 || section.items.length !== rendered.items.length) {
    const why = errors[0]?.message ?? `the item count changed (${rendered.items.length} → ${section?.items.length ?? 0})`;
    return {
      section: unreadable(path, rendered.hash, "husk can't read its outline back (a husk bug)"),
      diagnostics: [warning(path, "internal-render", `husk produced an outline it cannot read back for ${path}: ${why} (this is a husk bug or unsupported syntax; please report it). The file is shown without an outline.`)],
    };
  }
  section.items.forEach((it, i) => {
    it.origin = rendered.items[i]!.origin;
    it.id = nodeId(path, rendered.hash, [i]);
    it.members.forEach((m, k) => {
      m.id = nodeId(path, rendered.hash, [i, k]);
    });
  });
  return { section: { ...section, printed }, diagnostics: [] };
}

function warning(file: string, code: string, message: string): Diagnostic {
  return { severity: "warning", code, message, file };
}

export async function buildBase(root: string, files: string[], opts: RenderOptions): Promise<{ sections: BaseSection[]; diagnostics: Diagnostic[] }> {
  const sections: BaseSection[] = [];
  const diagnostics: Diagnostic[] = [];
  const bytes = await Promise.all(files.map((f) => readFile(join(root, f))));
  files.forEach((f, i) => {
    const r = baseSection(f, bytes[i]!.toString("utf8"), opts, isUtf8(bytes[i]!));
    sections.push(r.section);
    diagnostics.push(...r.diagnostics);
  });
  return { sections, diagnostics };
}
