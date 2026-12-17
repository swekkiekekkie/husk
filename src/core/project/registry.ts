/**
 * Which backend owns a file (06 §3, §11). Core can't import backends (a test enforces it), so
 * they register themselves through `src/backends/index.ts`, which entry points import.
 */
import type { Backend } from "../../backend-api/backend.ts";
import type { SyntaxFrontend } from "../../backend-api/syntax.ts";

let registered: readonly Backend[] = [];

/** Each extension must have exactly one owner. */
export function registerBackends(list: readonly Backend[]): void {
  const owner = new Map<string, string>();
  for (const b of list) {
    for (const lang of b.languages) {
      for (const ext of lang.extensions) {
        const prev = owner.get(ext);
        if (prev !== undefined && prev !== b.id) throw new Error(`${ext} files are claimed by both the ${prev} and the ${b.id} backend`);
        owner.set(ext, b.id);
      }
    }
  }
  registered = list;
}

export function backends(): readonly Backend[] {
  return registered;
}

/** The backend whose languages own this path's extension. */
export function backendFor(path: string): Backend | undefined {
  const lower = path.toLowerCase();
  return registered.find((b) => b.languages.some((l) => l.extensions.some((e) => lower.endsWith(e))));
}

export function frontendFor(path: string): SyntaxFrontend {
  const b = backendFor(path);
  if (!b) throw new Error(registered.length === 0 ? "no backends registered: import src/backends/index.ts first" : `no backend reads ${path}`);
  return b.syntax;
}
