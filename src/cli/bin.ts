#!/usr/bin/env node
// The executable entry point (package.json "bin"). Kept separate from main.ts so importing the
// CLI module (tests, tools) never starts it.
import { main } from "./main.ts";

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`husk: internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\nPlease report this at https://github.com/swekkiekekkie/husk/issues\n`);
    process.exit(70);
  },
);
