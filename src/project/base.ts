/**
 * The base model: what the outline of the current sources is. Defined as
 * parse(print(render(source))), so it is extracted by exactly the same code as edited outlines.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { nodeId } from "../identity.ts";
import type { Diagnostic, Section } from "../model.ts";
import { parseOutline } from "../outline/parse.ts";
import { printSection } from "../outline/print.ts";
import { renderSource, type RenderOptions } from "../outline/render.ts";

export interface BaseSection extends Section {
  /** The printed outline text of this section (no trailing newline). */
  printed: string;
}

export function baseSection(path: string, sourceText: string, opts: RenderOptions): { section: BaseSection; diagnostics: Diagnostic[] } {
  const rendered = renderSource(path, sourceText, opts);
  const printed = printSection(rendered);
  const parsed = parseOutline(path, printed);
  const diagnostics: Diagnostic[] = parsed.diagnostics.map((d) => ({
    ...d,
    severity: "error",
    code: "internal-render",
    message: `husk produced an outline it cannot read back for ${path}: ${d.message} (this is a husk bug or unsupported syntax; please report it)`,
    file: path,
  }));
  const section = parsed.sections[0];
  if (!section || section.items.length !== rendered.items.length) {
    diagnostics.push({
      severity: "error",
      code: "internal-render",
      message: `outline round-trip changed the item count for ${path} (${rendered.items.length} → ${section?.items.length ?? 0}); this is a husk bug`,
      file: path,
    });
    return { section: { path, hash: rendered.hash, reexports: rendered.reexports, items: [], printed }, diagnostics };
  }
  section.items.forEach((it, i) => {
    it.origin = rendered.items[i]!.origin;
    it.id = nodeId(path, rendered.hash, [i]);
    it.members.forEach((m, k) => {
      m.id = nodeId(path, rendered.hash, [i, k]);
    });
  });
  return { section: { ...section, printed }, diagnostics };
}

export async function buildBase(root: string, files: string[], opts: RenderOptions): Promise<{ sections: BaseSection[]; diagnostics: Diagnostic[] }> {
  const sections: BaseSection[] = [];
  const diagnostics: Diagnostic[] = [];
  const texts = await Promise.all(files.map((f) => readFile(join(root, f), "utf8")));
  files.forEach((f, i) => {
    const r = baseSection(f, texts[i]!, opts);
    sections.push(r.section);
    diagnostics.push(...r.diagnostics);
  });
  return { sections, diagnostics };
}
