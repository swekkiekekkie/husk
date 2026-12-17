import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defaultLayout, type LayoutMode, type LayoutOptions } from "../outline/print.ts";
import type { RenderOptions } from "../../backend-api/syntax.ts";

export interface HuskConfig {
  /** Absolute project root (directory of husk.config.json, or cwd). */
  root: string;
  /** Backends whose files husk reads (06 §11): the keys of `languages`, or `typescript`. */
  languages: string[];
  tsconfig: string;
  include: string[];
  exclude: string[];
  mode: "committed" | "ephemeral";
  outlineDir: string;
  layout: LayoutOptions;
  maxInitChars: number;
  maxStmtChars: number;
  /** Evaluation-order rule levels (design §6). */
  evalOrder: SafetyOptions;
  /** When true, risk warnings block `husk apply` until accepted with --accept-risk. */
  strict: boolean;
  /** Globs of files whose path is meaningful (e.g. framework routes): never renamed, default export never moved out. */
  pinnedFiles: string[];
  /** Shell commands run after husk changes files (see src/core/project/hooks.ts). */
  hooks: { postApply: string[]; postOutline: string[] };
}

export const CONFIG_FILE = "husk.config.json";

const DEFAULT_EXCLUDE = ["**/node_modules/**", "**/dist/**", "**/build/**", "**/coverage/**", "**/*.d.ts", "**/.git/**"];

export class ConfigError extends Error {}

/** Find husk.config.json walking up from `from`; the project root is its directory (or `from`). */
export function findRoot(from: string): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(from);
    dir = up;
  }
}

export function loadConfig(from: string): HuskConfig {
  const root = findRoot(from);
  const file = join(root, CONFIG_FILE);
  let raw: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch (e) {
      throw new ConfigError(`${CONFIG_FILE}: invalid JSON (${(e as Error).message})`);
    }
  }
  return resolveConfig(root, raw);
}

export function resolveConfig(root: string, raw: Record<string, unknown>): HuskConfig {
  const known = new Set(["languages", "tsconfig", "include", "exclude", "mode", "outlineDir", "layout", "packed", "maxInitChars", "maxStmtChars", "evalOrder", "strict", "pinnedFiles", "hooks", "$schema"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new ConfigError(`${CONFIG_FILE}: unknown option "${k}"`);

  const mode = raw.mode ?? "committed";
  if (mode !== "committed" && mode !== "ephemeral") throw new ConfigError(`${CONFIG_FILE}: "mode" must be "committed" or "ephemeral"`);
  const layoutMode = (raw.layout ?? defaultLayout.mode) as LayoutMode;
  if (!["per-file", "per-dir", "packed", "single"].includes(layoutMode)) {
    throw new ConfigError(`${CONFIG_FILE}: "layout" must be one of per-file, per-dir, packed, single`);
  }
  const strings = (k: string, d: string[]): string[] => {
    const v = raw[k] ?? d;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new ConfigError(`${CONFIG_FILE}: "${k}" must be an array of strings`);
    return v as string[];
  };
  const num = (k: string, d: number): number => {
    const v = raw[k] ?? d;
    if (typeof v !== "number" || v < 0) throw new ConfigError(`${CONFIG_FILE}: "${k}" must be a non-negative number`);
    return v;
  };
  const outlineDir = (raw.outlineDir as string | undefined) ?? (mode === "ephemeral" ? ".husk" : "husk");
  const evalRaw = (raw.evalOrder ?? {}) as Record<string, unknown>;
  const level = (k: string): Level => {
    const v = evalRaw[k] ?? "warn";
    if (v !== "warn" && v !== "error" && v !== "off") throw new ConfigError(`${CONFIG_FILE}: "evalOrder.${k}" must be "warn", "error" or "off"`);
    return v;
  };
  for (const k of Object.keys(evalRaw)) if (k !== "effectOrder" && k !== "crossModule") throw new ConfigError(`${CONFIG_FILE}: unknown option "evalOrder.${k}"`);
  if (raw.strict !== undefined && typeof raw.strict !== "boolean") throw new ConfigError(`${CONFIG_FILE}: "strict" must be true or false`);
  const hooksRaw = (raw.hooks ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(hooksRaw)) if (k !== "postApply" && k !== "postOutline") throw new ConfigError(`${CONFIG_FILE}: unknown hook "hooks.${k}" (known: postApply, postOutline)`);
  const hook = (k: string): string[] => {
    const v = hooksRaw[k];
    if (v === undefined || v === null) return [];
    if (typeof v === "string") return [v];
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
    throw new ConfigError(`${CONFIG_FILE}: "hooks.${k}" must be a command string or an array of command strings`);
  };
  const languages = languageBlocks(raw.languages);
  const tsOptions = languages.get("typescript") ?? {};
  return {
    root,
    languages: [...languages.keys()],
    tsconfig: (tsOptions.tsconfig as string | undefined) ?? (raw.tsconfig as string | undefined) ?? "tsconfig.json",
    include: strings("include", ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"]),
    exclude: [...DEFAULT_EXCLUDE, `${outlineDir}/**`, ...strings("exclude", [])],
    mode,
    outlineDir,
    layout: { mode: layoutMode, packed: { ...defaultLayout.packed, ...((raw.packed as object | undefined) ?? {}) } },
    maxInitChars: num("maxInitChars", defaultRenderOptions.maxInitChars),
    maxStmtChars: num("maxStmtChars", defaultRenderOptions.maxStmtChars),
    evalOrder: { effectOrder: level("effectOrder"), crossModule: level("crossModule") },
    strict: (raw.strict as boolean | undefined) ?? true,
    pinnedFiles: strings("pinnedFiles", []),
    hooks: { postApply: hook("postApply"), postOutline: hook("postOutline") },
  };
}

/** Options each backend takes in its block under `languages`. */
const LANGUAGE_OPTIONS: Record<string, Record<string, "string">> = { typescript: { tsconfig: "string" } };

/**
 * `languages` (06 §11): listed, never detected at run time, so upgrading husk doesn't add outlines.
 * Without it the project is TypeScript, configured by the top-level options as before.
 */
function languageBlocks(raw: unknown): Map<string, Record<string, unknown>> {
  if (raw === undefined) return new Map([["typescript", {}]]);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ConfigError(`${CONFIG_FILE}: "languages" must be an object with one entry per language, e.g. { "typescript": {} }`);
  const out = new Map<string, Record<string, unknown>>();
  for (const [id, block] of Object.entries(raw)) {
    const options = LANGUAGE_OPTIONS[id];
    if (!options) throw new ConfigError(`${CONFIG_FILE}: unknown language "${id}" in "languages" (known: ${Object.keys(LANGUAGE_OPTIONS).join(", ")})`);
    if (typeof block !== "object" || block === null || Array.isArray(block)) throw new ConfigError(`${CONFIG_FILE}: "languages.${id}" must be an object`);
    for (const [k, v] of Object.entries(block)) {
      if (!(k in options)) throw new ConfigError(`${CONFIG_FILE}: unknown option "languages.${id}.${k}"`);
      if (typeof v !== options[k]) throw new ConfigError(`${CONFIG_FILE}: "languages.${id}.${k}" must be a ${options[k]}`);
    }
    out.set(id, block as Record<string, unknown>);
  }
  if (out.size === 0) throw new ConfigError(`${CONFIG_FILE}: "languages" lists no language`);
  return out;
}

export const defaultRenderOptions: RenderOptions = { maxInitChars: 60, maxStmtChars: 80 };
export type Level = "warn" | "error" | "off";

export interface SafetyOptions {
  effectOrder: Level;
  crossModule: Level;
}
