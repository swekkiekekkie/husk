/**
 * `husk init [--mode committed|ephemeral] [--layout …] [--hook]` (design §8).
 */
import { existsSync } from "node:fs";
import { appendFile, chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_FILE, resolveConfig } from "../project/config.ts";
import { EditError } from "./edit.ts";
import { runOutline } from "./outline.ts";

/** Never blocks a commit just because husk is not installed. */
export const HOOK = `#!/bin/sh
# Committed outlines must be up to date (husk outline --check).
if [ -x node_modules/.bin/husk ]; then exec node_modules/.bin/husk outline --check; fi
if command -v husk >/dev/null 2>&1; then exec husk outline --check; fi
echo "husk is not installed; skipping the outline check" >&2
`;

export interface InitOptions {
  mode?: "committed" | "ephemeral";
  layout?: string;
  hook?: boolean;
}

export async function runInit(root: string, opts: InitOptions): Promise<string[]> {
  const out: string[] = [];
  const configPath = join(root, CONFIG_FILE);
  if (existsSync(configPath)) throw new EditError(`${CONFIG_FILE} already exists`);
  const raw: Record<string, unknown> = { $schema: "./node_modules/husk-refactor/schema.json", mode: opts.mode ?? "committed" };
  if (opts.layout) raw.layout = opts.layout;
  const cfg = resolveConfig(root, raw); // validates
  await writeFile(configPath, `${JSON.stringify(raw, null, 2)}\n`);
  out.push(`wrote ${CONFIG_FILE}`);

  if (cfg.mode === "ephemeral") {
    const gi = join(root, ".gitignore");
    const current = existsSync(gi) ? await readFile(gi, "utf8") : "";
    if (!current.split("\n").some((l) => l.trim() === `${cfg.outlineDir}/` || l.trim() === cfg.outlineDir)) {
      await appendFile(gi, `${current === "" || current.endsWith("\n") ? "" : "\n"}${cfg.outlineDir}/\n`);
      out.push(`added ${cfg.outlineDir}/ to .gitignore`);
    }
  }
  if (opts.hook && cfg.mode === "ephemeral") {
    out.push("skipped the pre-commit hook: it keeps committed outlines fresh, and in ephemeral mode outlines are not committed");
  } else if (opts.hook) {
    const hooks = join(root, ".git", "hooks");
    const hook = join(hooks, "pre-commit");
    if (!existsSync(hooks)) out.push("no .git/hooks directory: skipped the pre-commit hook");
    else if (existsSync(hook)) out.push("a pre-commit hook already exists; add this line to it: npx husk outline --check");
    else {
      await writeFile(hook, HOOK);
      await chmod(hook, 0o755);
      out.push("installed .git/hooks/pre-commit (husk outline --check)");
    }
  }
  const r = await runOutline(cfg);
  out.push(`outlines: ${r.written.length} written to ${cfg.outlineDir}/`);
  return out;
}
