/** Holes a second review found in the fixes for the first one. */
import { chmodSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { runMove } from "../../src/commands/edit.ts";
import { runOutline } from "../../src/commands/outline.ts";
import { runPlan } from "../../src/commands/plan.ts";
import { checkChanges } from "../../src/core/write/boundary.ts";
import { chain, errorCodes, lines, project, sub } from "./helpers.ts";

const fault = vi.hoisted(() => ({ at: Infinity, calls: 0 }));
vi.mock("node:fs/promises", async (load) => {
  const real = await load<typeof import("node:fs/promises")>();
  const rename: typeof real.rename = async (from, to) => {
    if (++fault.calls === fault.at) throw new Error("injected rename failure");
    await real.rename(from, to);
  };
  return { ...real, rename, default: { ...real, rename } };
});
beforeEach(() => Object.assign(fault, { at: Infinity, calls: 0 }));

const A = "export const a = 1;\n";

describe("outline files", () => {
  test("a refresh that fails half-way keeps the edit it was carrying to another file", async () => {
    const p = project({ "src/b.ts": A, "src/c.ts": A, "src/d.ts": A }, { layout: "packed", packed: { maxSectionsPerFile: 2 } });
    await p.refresh();
    const first = "husk/src.1.dir.husk";
    p.write(first, p.read(first).replace(/(\/\/ @file src\/c\.ts.*\n)/, "$1/** Mine. */\n"));
    p.write("src/a.ts", A);
    const before = p.everything({ outlines: true });
    Object.assign(fault, { at: 2, calls: 0 });
    await expect(runOutline(p.cfg)).rejects.toThrow("injected");
    expect(p.everything({ outlines: true })).toEqual(before);
  });

  test("their mode is kept", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    chmodSync(join(p.root, "husk/outline.husk"), 0o600);
    p.write("a.ts", `${A}export const b = 2;\n`);
    await p.refresh();
    expect(statSync(join(p.root, "husk/outline.husk")).mode & 0o777).toBe(0o600);
  });

  test("names near the file system's limit still work", async () => {
    const p = project({ [`${"x".repeat(232)}.ts`]: A }, { layout: "per-file" });
    expect(errorCodes(await p.refresh())).toEqual([]);
  });

  test("a .git inside the outline directory is never written", async () => {
    const p = project({ "a.ts": A, "husk/evil.husk": "// @file .git/refs/heads/pwn.ts\n" }, { layout: "per-file" });
    mkdirSync(join(p.root, "husk/.git"));
    const before = p.everything({ outlines: true });
    expect(errorCodes(await p.refresh())).toEqual(["unsafe-path"]);
    expect(p.everything({ outlines: true })).toEqual(before);
  });
});

describe("paths", () => {
  test("a case-only rename doesn't depend on the case of the root's path", () => {
    const p = project({ "button.ts": A });
    // The colliding key appeared only in an all-lowercase absolute path, so compare below the root.
    const found = checkChanges(p.cfg, [{ path: "button.ts", original: A }, { path: "Button.ts", original: null }]);
    expect(found).toEqual([]);
  });

  test.each([["gen", "gen"], ["**/gen", "gen"], ["generated", "src/generated"]])("no new file inside an excluded directory (%s)", async (exclude, dir) => {
    const p = project({ "a.ts": A }, { exclude: [exclude] });
    await p.refresh();
    p.edit((t) => `${t.replace("export const a = 1;", "")}\n// @file ${dir}/new.ts\nexport const a = 1;\n`);
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
  });

  test("shell syntax is only refused where a hook puts paths on a command line", async () => {
    const p = project({ "src/Q&A/old.ts": A });
    await p.refresh();
    p.edit(sub("// @file src/Q&A/old.ts", "// @file src/Q&A/new.ts [was src/Q&A/old.ts]"));
    expect(errorCodes(await runPlan(p.cfg).then((r) => r.plan))).toEqual([]);
  });

  test("husk mv checks the new path before it saves", async () => {
    const p = project({ "a.ts": A });
    await p.refresh();
    const before = p.outline();
    await expect(runMove(p.cfg, "a.ts#a", "./src/new.ts")).rejects.toThrow("normal form");
    expect(p.outline()).toBe(before);
  });
});

describe("what moved code needs exported", () => {
  test.each([
    ["a computed name in a type is a value use", lines('const key = "k";', "type key = typeof key;", "export function f(o: { [key]: 1 }) {", "  return o;", "}"), "export function f(o: { [key]: 1 }) {…}"],
    ["merged declarations are exported together", lines("function Fmt() {}", "namespace Fmt {", "  export type O = 1;", "  export const d = 1;", "}", "Fmt();", "export function f(o: Fmt.O) {", "  return o;", "}"), "export function f(o: Fmt.O) {…}"],
  ])("%s", async (_name, source, moved) => {
    const p = project({ "a.ts": source, "b.ts": A });
    await p.refresh();
    p.edit(chain(sub(moved, ""), sub("export const a = 1;", `export const a = 1;\n${moved}`)));
    expect(errorCodes(await p.apply({ verify: "full" }))).toEqual([]);
  });
});
