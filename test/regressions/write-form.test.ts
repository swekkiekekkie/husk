/** F12 and the rest of the write boundary (06 §10, N2): a file keeps its form, and the disk must still be the snapshot. */
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { ChangedOnDiskError, writeChanges } from "../../src/apply/commit.ts";
import { Workspace } from "../../src/engine/workspace.ts";
import { errorCodes, project, sub } from "./helpers.ts";

const rename = sub("function f(", "function g[was f](");

describe("F12: a rewritten file keeps its form", () => {
  test("its mode", async () => {
    const p = project({ "a.ts": "export function f() {}\n" });
    chmodSync(join(p.root, "a.ts"), 0o755);
    await p.refresh();
    p.edit(rename);
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(statSync(join(p.root, "a.ts")).mode & 0o777).toBe(0o755);
  });

  test("its CRLF line endings, in the lines husk adds too", async () => {
    const p = project({ "a.ts": "export function f() {}\r\nexport const keep = 1;\r\n" });
    await p.refresh();
    p.edit(sub("export function f() {}", "/** Doc\n * on two lines. */\nexport function f() {}"));
    expect(errorCodes(await p.apply())).toEqual([]);
    expect(p.read("a.ts")).toBe("/** Doc\r\n * on two lines. */\r\nexport function f() {}\r\nexport const keep = 1;\r\n");
  });

  test("its byte order mark, when an import goes on top", async () => {
    const p = project({ "a.ts": "export function f() {}\nexport const z = 1;\n", "b.ts": "﻿export const b = 1;\n" });
    await p.refresh();
    p.edit((t) => t.replace("export function f() {}\n", "").replace("export const b = 1;", "export const b = 1;\nexport function f() {}"));
    expect(errorCodes(await p.apply())).toEqual([]);
    const b = p.read("b.ts");
    expect(b.startsWith("﻿")).toBe(true);
    expect(b.slice(1)).not.toContain("﻿");
  });

  test("a linked source file is not replaced by a copy: the apply is refused", async () => {
    const p = project({ "real.ts": "export function f() {}\n", "a.ts": { linkTo: "real.ts" } }, { exclude: ["real.ts"] });
    await p.refresh();
    p.edit(rename);
    const before = p.everything();
    expect(errorCodes(await p.apply())).toEqual(["unsafe-path"]);
    expect(p.everything()).toEqual(before);
  });
});

describe("the snapshot must still be on disk when husk writes", () => {
  test("a file changed in the meantime aborts the write, and nothing is written", () => {
    const p = project({ "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n" });
    const ws = new Workspace({ root: p.root, sources: ["a.ts", "b.ts"] });
    ws.edit("a.ts", [{ start: 0, end: 0, text: "// husk\n" }]);
    ws.edit("b.ts", [{ start: 0, end: 0, text: "// husk\n" }]);
    writeFileSync(join(p.root, "b.ts"), "export const b = 2;\n");
    expect(() => writeChanges(ws)).toThrow(ChangedOnDiskError);
    expect(readFileSync(join(p.root, "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(readFileSync(join(p.root, "b.ts"), "utf8")).toBe("export const b = 2;\n");
  });
});
