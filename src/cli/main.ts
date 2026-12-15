#!/usr/bin/env node
import { parseArgs } from "node:util";
import type { Diagnostic } from "../model.ts";
import { EXIT, runOutline, type OutlineResult } from "../commands/outline.ts";
import { ConfigError, loadConfig } from "../project/config.ts";

const HELP = `husk: refactor JS/TS codebases by editing a compact outline of the code

Usage:
  husk outline [--check] [--force] [--json]   generate or refresh outlines
  husk reset [--json]                          discard pending outline edits (regenerate from source)
  husk help

Exit codes: 0 ok, 1 errors, 2 outlines stale, 3 verification failed, 4 usage error`;

export function formatDiagnostic(d: Diagnostic): string {
  const where = d.file ? `${d.file}${d.line ? `:${d.line}:${d.col ?? 1}` : ""} ` : "";
  return `${where}${d.severity} ${d.code}: ${d.message}${d.fix ? `\n  fix: ${d.fix}` : ""}`;
}

function report(r: OutlineResult, json: boolean, check: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return;
  }
  for (const d of r.diagnostics) process.stderr.write(`${formatDiagnostic(d)}\n`);
  for (const p of r.pending) process.stderr.write(`  pending: ${p}\n`);
  if (check) {
    if (r.stale.length === 0 && r.exitCode === EXIT.ok) process.stdout.write("outlines are up to date\n");
    else for (const f of r.stale) process.stdout.write(`stale: ${f}\n`);
    return;
  }
  if (r.exitCode === EXIT.ok) {
    process.stdout.write(`outlines: ${r.written.length} written, ${r.removed.length} removed, ${r.unchanged.length} unchanged\n`);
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
        report(r, !!values.json, check);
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
