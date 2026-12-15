import { readFileSync } from "node:fs";
import { dep } from "../dep";
import type { Config } from "../types";

export function load(c: Config): string {
  return readFileSync(c.path, "utf8") + dep();
}
