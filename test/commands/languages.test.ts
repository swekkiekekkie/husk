/** `languages` in husk.config.json and the backend registry (06 §3, §11, N4). */
import { describe, expect, test } from "vitest";
import { parseOutline } from "../../src/core/outline/parse.ts";
import { resolveConfig } from "../../src/core/project/config.ts";
import { backendFor, frontendFor, registerBackends } from "../../src/core/project/registry.ts";
import { backends } from "../../src/backends/index.ts";

describe("languages", () => {
  test("without it, the project is TypeScript, configured at the top level", () => {
    const cfg = resolveConfig("/x", { tsconfig: "tsconfig.app.json" });
    expect(cfg.languages).toEqual(["typescript"]);
    expect(cfg.tsconfig).toBe("tsconfig.app.json");
  });

  test("a language's own options win", () => {
    const cfg = resolveConfig("/x", { tsconfig: "a.json", languages: { typescript: { tsconfig: "b.json" } } });
    expect(cfg.languages).toEqual(["typescript"]);
    expect(cfg.tsconfig).toBe("b.json");
  });

  test.each([
    [{ python: {} }, 'unknown language "python"'],
    [{ typescript: { strict: true } }, 'unknown option "languages.typescript.strict"'],
    [{ typescript: { tsconfig: 3 } }, '"languages.typescript.tsconfig" must be a string'],
    [{}, "lists no language"],
    [["typescript"], "must be an object"],
  ])("%j is refused", (languages, message) => {
    expect(() => resolveConfig("/x", { languages })).toThrow(message);
  });
});

describe("registry", () => {
  test("each file has the backend that owns its extension", () => {
    for (const p of ["a.ts", "b/c.TSX", "d.mjs", "e.cts"]) expect(backendFor(p)?.id).toBe("typescript");
    expect(backendFor("notes.md")).toBeUndefined();
    expect(() => frontendFor("main.py")).toThrow("no backend reads main.py");
  });

  test("two backends can't own one extension", () => {
    const twin = { ...backends[0]!, id: "twin" };
    expect(() => registerBackends([...backends, twin])).toThrow(".ts files are claimed by both the typescript and the twin backend");
    registerBackends(backends);
  });

  test("an outline section for a file no backend reads is refused, not a crash", () => {
    const r = parseOutline("o.husk", "// @file notes.md\n# Notes\n");
    expect(r.diagnostics.map((d) => d.code)).toEqual(["no-backend"]);
  });
});
