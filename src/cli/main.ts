import { readFileSync } from "node:fs";
import "../backends/index.ts";
import { parseArgs } from "node:util";
import { EXIT, OutlineEncodingError, runOutline, type OutlineResult } from "../commands/outline.ts";
import { runApply } from "../commands/apply.ts";
import { EditError, runMove, runRename, runReorder } from "../commands/edit.ts";
import { runInit } from "../commands/init.ts";
import { runPlan } from "../commands/plan.ts";
import { runShow } from "../commands/show.ts";
import { formatDiagnostic, formatPlan } from "../core/plan/format.ts";
import { ConfigError, loadConfig } from "../core/project/config.ts";

/** The installed version, read from package.json (two levels up from both src/cli and dist/cli). */
export function version(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
}

const HELP = `husk: read, restructure and document JavaScript/TypeScript code through a compact outline

Usage:
  husk outline [--check] [--force] [--json]   generate or refresh outlines (keeps unapplied edits)
  husk plan [--json]                           show what the edited outlines would change
  husk apply [--dry-run] [--verify[=full]] [--accept-risk] [--force] [--allow-guarded] [--json]
                                               apply the edited outlines to the code
  husk reset [--json]                          discard all outline edits (regenerate from source)

Outline edits from the command line (each prints the resulting plan; nothing is applied):
  husk rename <file>#<name>[.<member>] <newName>
  husk mv <file>#<name>[,<name>…] <toFile> [--after <name>]
  husk reorder <file> <name> (--before|--after) <name>

  husk show <file>#<name>[.<member>]           print the source of one declaration
  husk init [--mode committed|ephemeral] [--layout per-file|per-dir|packed|single] [--hook]
  husk help | --version

Exit codes: 0 ok, 1 errors, 2 outlines stale, 3 verification failed, 4 usage error
Documentation: https://github.com/swekkiekekkie/husk#readme`;

function reportOutline(r: OutlineResult, json: boolean, check: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return;
  }
  for (const d of r.diagnostics) process.stderr.write(`${formatDiagnostic(d)}\n`);
  if (check) {
    if (r.stale.length === 0 && r.exitCode === EXIT.ok) process.stdout.write("outlines are up to date\n");
    else for (const f of r.stale) process.stdout.write(`stale: ${f}\n`);
    return;
  }
  if (r.exitCode === EXIT.ok) {
    process.stdout.write(`outlines: ${r.written.length} written, ${r.removed.length} removed, ${r.unchanged.length} unchanged\n`);
    if (r.kept.length > 0) {
      process.stdout.write(`kept ${r.kept.length} section(s) with unapplied edits (see \`husk plan\`; \`husk reset\` discards them):\n`);
      for (const k of r.kept) process.stdout.write(`  ${k}\n`);
    }
  }
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`${version()}\n`);
    return EXIT.ok;
  }
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(`${HELP}\n`);
    return command ? EXIT.ok : EXIT.usage;
  }
  try {
    switch (command) {
      case "outline":
      case "reset": {
        const { values } = parseArgs({
          args: rest,
          options: { check: { type: "boolean" }, force: { type: "boolean" }, json: { type: "boolean" } },
        });
        const cfg = loadConfig(process.cwd());
        const check = command === "outline" && !!values.check;
        const r = await runOutline(cfg, { check, force: command === "reset" || !!values.force });
        reportOutline(r, !!values.json, check);
        return r.exitCode;
      }
      case "plan": {
        const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
        const r = await runPlan(loadConfig(process.cwd()));
        process.stdout.write(values.json ? `${JSON.stringify(r.plan, null, 2)}\n` : formatPlan(r.plan));
        return r.exitCode;
      }
      case "apply": {
        const args = rest.map((a) => (a === "--verify=full" ? "--verify-full" : a === "--verify=affected" ? "--verify" : a));
        const { values } = parseArgs({
          args,
          options: { "dry-run": { type: "boolean" }, force: { type: "boolean" }, "accept-risk": { type: "boolean" }, verify: { type: "boolean" }, "verify-full": { type: "boolean" }, "allow-guarded": { type: "boolean" }, json: { type: "boolean" } },
        });
        const verify = values["verify-full"] ? "full" : values.verify ? "affected" : undefined;
        const r = await runApply(loadConfig(process.cwd()), { dryRun: !!values["dry-run"], force: !!values.force, acceptRisk: !!values["accept-risk"], allowGuarded: !!values["allow-guarded"], ...(verify ? { verify } : {}) });
        if (values.json) {
          process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
          return r.exitCode;
        }
        for (const d of r.diagnostics) process.stderr.write(`${formatDiagnostic(d)}\n`);
        if (r.exitCode !== EXIT.ok) return r.exitCode;
        if (r.plan.ops.length === 0) {
          process.stdout.write("nothing to apply: the outlines match the code\n");
          return r.exitCode;
        }
        if (values["dry-run"]) process.stdout.write(r.diff);
        for (const line of r.applied) process.stdout.write(`${values["dry-run"] ? "would " : ""}${line}\n`);
        if (!values["dry-run"]) process.stdout.write(`applied: ${r.written.length} file(s) written, ${r.renamed.length} renamed; outlines regenerated\n`);
        return r.exitCode;
      }
      case "rename":
      case "mv":
      case "reorder": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { after: { type: "string" }, before: { type: "string" }, json: { type: "boolean" } },
        });
        const cfg = loadConfig(process.cwd());
        const need = (n: number, usage: string) => {
          if (positionals.length !== n) throw new EditError(`usage: husk ${usage}`);
        };
        let r;
        if (command === "rename") {
          need(2, "rename <file>#<name>[.<member>] <newName>");
          r = await runRename(cfg, positionals[0]!, positionals[1]!);
        } else if (command === "mv") {
          need(2, "mv <file>#<name>[,<name>…] <toFile> [--after <name>]");
          r = await runMove(cfg, positionals[0]!, positionals[1]!, values.after ? { after: values.after } : {});
        } else {
          need(2, "reorder <file> <name> (--before|--after) <name>");
          r = await runReorder(cfg, positionals[0]!, positionals[1]!, { ...(values.before ? { before: values.before } : {}), ...(values.after ? { after: values.after } : {}) });
        }
        process.stdout.write(values.json ? `${JSON.stringify(r.plan, null, 2)}\n` : formatPlan(r.plan));
        return r.exitCode;
      }
      case "show": {
        const { positionals } = parseArgs({ args: rest, allowPositionals: true, options: {} });
        if (positionals.length !== 1) throw new EditError("usage: husk show <file>#<name>[.<member>]");
        process.stdout.write(await runShow(loadConfig(process.cwd()), positionals[0]!));
        return EXIT.ok;
      }
      case "init": {
        const { values } = parseArgs({ args: rest, options: { mode: { type: "string" }, layout: { type: "string" }, hook: { type: "boolean" } } });
        if (values.mode !== undefined && values.mode !== "committed" && values.mode !== "ephemeral") throw new ConfigError('--mode must be "committed" or "ephemeral"');
        const lines = await runInit(process.cwd(), {
          ...(values.mode ? { mode: values.mode as "committed" | "ephemeral" } : {}),
          ...(values.layout ? { layout: values.layout } : {}),
          hook: !!values.hook,
        });
        for (const l of lines) process.stdout.write(`${l}\n`);
        return EXIT.ok;
      }
      default:
        process.stderr.write(`unknown command "${command}"\n\n${HELP}\n`);
        return EXIT.usage;
    }
  } catch (e) {
    if (e instanceof EditError || e instanceof OutlineEncodingError) {
      process.stderr.write(`error: ${e.message}\n`);
      return EXIT.planErrors;
    }
    if (e instanceof ConfigError || ["ERR_PARSE_ARGS_UNKNOWN_OPTION", "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL", "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"].includes((e as { code?: string }).code ?? "")) {
      process.stderr.write(`${(e as Error).message}\n`);
      return EXIT.usage;
    }
    throw e;
  }
}

