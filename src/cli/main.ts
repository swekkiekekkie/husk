#!/usr/bin/env node
import { parseArgs } from "node:util";
import { EXIT, runOutline, type OutlineResult } from "../commands/outline.ts";
import { runApply } from "../commands/apply.ts";
import { runPlan } from "../commands/plan.ts";
import { formatDiagnostic, formatPlan } from "../plan/format.ts";
import { ConfigError, loadConfig } from "../project/config.ts";

const HELP = `husk: refactor JS/TS codebases by editing a compact outline of the code

Usage:
  husk outline [--check] [--force] [--json]   generate or refresh outlines (keeps unapplied edits)
  husk plan [--json]                           show what the edited outlines would change
  husk apply [--dry-run] [--force] [--accept-risk] [--json]
                                               apply the edited outlines to the code
  husk reset [--json]                          discard all outline edits (regenerate from source)
  husk help

Exit codes: 0 ok, 1 errors, 2 outlines stale, 3 verification failed, 4 usage error`;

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
        const { values } = parseArgs({ args: rest, options: { "dry-run": { type: "boolean" }, force: { type: "boolean" }, "accept-risk": { type: "boolean" }, json: { type: "boolean" } } });
        const r = await runApply(loadConfig(process.cwd()), { dryRun: !!values["dry-run"], force: !!values.force, acceptRisk: !!values["accept-risk"] });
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
      default:
        process.stderr.write(`unknown command "${command}"\n\n${HELP}\n`);
        return EXIT.usage;
    }
  } catch (e) {
    if (e instanceof ConfigError || (e as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      process.stderr.write(`${(e as Error).message}\n`);
      return EXIT.usage;
    }
    throw e;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/husk")) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
