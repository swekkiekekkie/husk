/** F11: a failed write leaves the project as it was, or says exactly what it left (06 N0). */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { chain, project, sub } from "./helpers.ts";

const fault = vi.hoisted(() => ({ at: Infinity, sticky: false, calls: 0 }));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const renameSync: typeof real.renameSync = (from, to) => {
    const n = ++fault.calls;
    if (n === fault.at || (fault.sticky && n > fault.at)) throw new Error("injected rename failure");
    real.renameSync(from, to);
  };
  return { ...real, renameSync, default: { ...real, renameSync } };
});
beforeEach(() => Object.assign(fault, { at: Infinity, sticky: false, calls: 0 }));

const files = {
  "src/user.ts": "export function getUser() {\n  return 1;\n}\nexport const limit = 2;\n",
  "src/a.ts": 'import { getUser } from "./user";\nexport const a = getUser();\n',
  "src/b.ts": 'import { getUser } from "./user";\nexport const b = getUser();\n',
};
/** A rename, a file rename into a new directory, and a move into another new directory. */
const edit = chain(
  sub("function getUser(", "function fetchUser[was getUser]("),
  sub("// @file src/user.ts", "// @file src/users/service.ts [was src/user.ts]"),
  sub("export const limit = 2;", ""),
  (t) => `${t}\n// @file src/config/deep/limit.ts\nexport const limit = 2;\n`,
);

async function setup(git: boolean) {
  const p = project(files);
  const run = (...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: p.root, encoding: "utf8" }).stdout;
  if (git) {
    p.write(".gitignore", "husk/\n");
    run("init", "-q");
    run("add", "-A");
    run("commit", "-qm", "init");
  }
  await p.refresh();
  p.edit(edit);
  return { p, run };
}

describe.each([false, true])("F11 (git: %s)", (git) => {
  test("a failure at any step of the swap rolls everything back", async () => {
    let failures = 0;
    for (let at = 1; at < 50; at++) {
      const { p, run } = await setup(git);
      const before = p.everything();
      Object.assign(fault, { at, sticky: false, calls: 0 });
      const r = await p.apply();
      if (r.exitCode === 0) {
        expect(fault.calls).toBeLessThan(at);
        expect(Object.keys(p.everything()).filter((f) => f.includes(".husk-"))).toEqual([]);
        break;
      }
      failures++;
      expect(r.diagnostics.find((d) => d.code === "write-failed")?.message).toContain("nothing was changed");
      expect(p.everything(), `failure at rename ${at}`).toEqual(before);
      if (git) expect(run("status", "--porcelain"), `git index after failure at rename ${at}`).toBe("");
    }
    expect(failures).toBeGreaterThanOrEqual(3);
  });

  test("when undoing fails too, it says so and keeps the originals", async () => {
    const { p } = await setup(git);
    Object.assign(fault, { at: 3, sticky: true, calls: 0 });
    const r = await p.apply();
    const message = r.diagnostics.find((d) => d.code === "write-failed")!.message;
    expect(r.exitCode).not.toBe(0);
    expect(message).not.toContain("nothing was changed");
    const kept = readdirSync(p.root, { recursive: true, encoding: "utf8" }).filter((f) => f.includes(".husk-bak-"));
    expect(kept.length).toBeGreaterThan(0);
    for (const k of kept) expect(message).toContain(k.replace(/\\/g, "/"));
  });
});

test("F11: an undo that can't restore git's index doesn't claim nothing changed", async () => {
  const { p } = await setup(true);
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = join(p.top, "bin");
  mkdirSync(bin);
  // git mv works once, for the swap, and not for the undo.
  writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ "$1" = mv ]; then [ -e ${bin}/used ] && exit 1; : > ${bin}/used; fi\nexec ${real} "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    Object.assign(fault, { at: 2, sticky: false, calls: 0 });
    const message = (await p.apply()).diagnostics.find((d) => d.code === "write-failed")!.message;
    expect(message).not.toContain("nothing was changed");
    expect(message).toContain("git's index");
  } finally {
    process.env.PATH = path;
  }
});
