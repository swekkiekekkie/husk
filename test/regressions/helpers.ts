/** A throwaway project nested in its own temp dir, so tests can observe writes outside the project root. */
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach } from "vitest";
import { runApply, type ApplyOptions } from "../../src/commands/apply.ts";
import { runOutline } from "../../src/commands/outline.ts";
import type { Section } from "../../src/backend-api/model.ts";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { normalizeWs } from "../../src/core/util/text.ts";
import { resolveConfig } from "../../src/core/project/config.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export type Content = string | Buffer | { linkTo: string };

export function project(files: Record<string, Content>, config: Record<string, unknown> = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), "husk-n0-"));
  dirs.push(sandbox);
  // These tests aim paths out of the project on purpose, and must stay harmless on code that has
  // the bug: keep more directories above the project than any test climbs.
  const top = join(sandbox, "1", "2", "3", "4", "5", "6");
  mkdirSync(top, { recursive: true });
  const root = join(top, "project");
  mkdirSync(root);
  const write = (path: string, c: Content) => {
    const abs = join(root, path);
    mkdirSync(dirname(abs), { recursive: true });
    if (typeof c === "string" || Buffer.isBuffer(c)) writeFileSync(abs, c);
    else symlinkSync(c.linkTo, abs);
  };
  for (const [p, c] of Object.entries(files)) write(p, c);
  const cfg = resolveConfig(root, { layout: "single", ...config });
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const bytes = (path: string) => readFileSync(join(root, path));
  const outline = () => read("husk/outline.husk");
  const edit = (f: (text: string) => string) => {
    const was = outline();
    const now = f(was);
    if (now === was) throw new Error("the test's outline edit changed nothing");
    write("husk/outline.husk", now);
  };
  /** Everything in and around the project, byte for byte, except outlines and git's own files. */
  const everything = (opts: { outlines?: boolean } = {}) => {
    const out: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const abs = join(dir, name);
        const rel = relative(top, abs);
        if (!opts.outlines && rel === join("project", "husk")) continue;
        if (rel === join("project", ".git")) continue;
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) out[rel] = `-> ${readlinkSync(abs)}`;
        else if (st.isDirectory()) {
          out[`${rel}/`] = "";
          walk(abs);
        } else out[rel] = readFileSync(abs).toString("latin1");
      }
    };
    walk(top);
    return out;
  };
  const refresh = (force = false) => runOutline(cfg, { force });
  const apply = (opts: ApplyOptions = {}) => runApply(cfg, { force: true, acceptRisk: true, ...opts });
  /**
   * Apply the edited outline, then outline the result: what the edit says and what the code now
   * says, per section, as `expect(…).toEqual` can compare them (06 §9.2, outline closure).
   */
  const applyAndReoutline = async (opts: ApplyOptions = {}) => {
    const intended = shape(outline());
    const report = await apply(opts);
    await refresh(true);
    return { report, intended, actual: shape(outline()) };
  };
  return { top, root, cfg, write, read, bytes, outline, edit, everything, refresh, apply, applyAndReoutline };
}

export const errorCodes = (r: { diagnostics: Array<{ severity: string; code: string }> }) => [...new Set(r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code))];

/** Replace exactly one occurrence. */
export function sub(needle: string, replacement: string) {
  return (text: string) => {
    const i = text.indexOf(needle);
    if (i < 0 || text.indexOf(needle, i + 1) >= 0) throw new Error(`needle must occur exactly once: ${needle}`);
    return text.slice(0, i) + replacement + text.slice(i + needle.length);
  };
}

export const chain =
  (...fs: Array<(t: string) => string>) =>
  (t: string) =>
    fs.reduce((acc, f) => f(acc), t);

export const lines = (...l: string[]) => `${l.join("\n")}\n`;

/** What an outline says, without hashes, markers and formatting. */
function shape(text: string) {
  const doc = (d: string | null) => (d === null ? null : normalizeWs(d));
  return Object.fromEntries(
    parseOutline("outline.husk", text).sections.map((s: Section) => [
      s.path,
      s.items.map((i) => ({
        kind: i.kind,
        names: i.names,
        exported: i.exported,
        doc: doc(i.doc),
        text: normalizeWs(i.text),
        members: i.members.map((m) => ({ name: m.name, doc: doc(m.doc), text: normalizeWs(m.text) })),
      })),
    ]),
  );
}
