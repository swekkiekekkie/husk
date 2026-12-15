/**
 * Hooks (design §7.2 post-processing): shell commands run after husk changes files, e.g. to
 * regenerate API documentation or run a formatter on what changed.
 *
 *   "hooks": { "postApply": "typedoc", "postOutline": ["…", "…"] }
 *
 * `{files}` in a command is replaced by the changed files (shell-quoted, space-separated); they
 * are also available as HUSK_FILES (newline-separated). Output goes to stderr so `--json` output
 * on stdout stays clean. A failing hook is reported as a warning: husk's own work is already done.
 */
import { spawnSync } from "node:child_process";
import type { Diagnostic } from "../model.ts";
import type { HuskConfig } from "./config.ts";

export type HookName = "postApply" | "postOutline";

const quote = (s: string) => (/^[\w./@+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

export function runHooks(cfg: HuskConfig, hook: HookName, files: string[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const command of cfg.hooks[hook]) {
    const cmd = command.replace(/\{files\}/g, files.map(quote).join(" "));
    const r = spawnSync(cmd, {
      shell: true,
      cwd: cfg.root,
      encoding: "utf8",
      env: { ...process.env, HUSK_FILES: files.join("\n"), HUSK_HOOK: hook },
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (r.stdout) process.stderr.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.error || r.status !== 0) {
      const tail = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim().split("\n").slice(-3).join(" | ");
      out.push({
        severity: "warning",
        code: "hook-failed",
        message: `the ${hook} hook \`${command}\` failed (${r.error ? r.error.message : `exit code ${r.status}`})${tail ? `: ${tail}` : ""}; husk's own changes were made`,
        fix: `fix the command in husk.config.json "hooks.${hook}", then run it by hand`,
      });
    }
  }
  return out;
}
