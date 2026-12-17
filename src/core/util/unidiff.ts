/**
 * Minimal unified diff (Myers, line-based) for `husk apply --dry-run`. No dependencies.
 */

type Edit = { kind: " " | "-" | "+"; line: string };

function myers(a: string[], b: string[]): Edit[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[k - 1 + max]! < v[k + 1 + max]!) ? v[k + 1 + max]! : v[k - 1 + max]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + max] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, max);
    }
  }
  return [];
}

function backtrack(trace: Int32Array[], a: string[], b: string[], max: number): Edit[] {
  const out: Edit[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[k - 1 + max]! < v[k + 1 + max]!) ? k + 1 : k - 1;
    const prevX = v[prevK + max]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) out.push({ kind: " ", line: a[--x]! }), y--;
    if (d > 0) {
      if (x === prevX) out.push({ kind: "+", line: b[--y]! });
      else out.push({ kind: "-", line: a[--x]! });
    }
  }
  return out.reverse();
}

/** Unified diff of two texts; "" when equal. `null` means the file does not exist on that side. */
export function unifiedDiff(path: string, before: string | null, after: string | null, context = 3): string {
  if (before === after) return "";
  // A final newline terminates the last line; it is not an extra empty line.
  const lines = (t: string | null) => (t === null || t === "" ? [] : (t.endsWith("\n") ? t.slice(0, -1) : t).split("\n"));
  const a = lines(before);
  const b = lines(after);
  const edits = myers(a, b);
  // line numbers (1-based) of each edit on both sides
  const pos: Array<{ a: number; b: number }> = [];
  let la = 1;
  let lb = 1;
  for (const e of edits) {
    pos.push({ a: la, b: lb });
    if (e.kind !== "+") la++;
    if (e.kind !== "-") lb++;
  }
  const changes = edits.map((e, i) => (e.kind === " " ? -1 : i)).filter((i) => i >= 0);
  // group changes whose distance is small enough to share context
  const groups: Array<[number, number]> = [];
  for (const c of changes) {
    const g = groups[groups.length - 1];
    if (g && c - g[1] <= 2 * context) g[1] = c;
    else groups.push([c, c]);
  }
  let out = `--- ${before === null ? "/dev/null" : `a/${path}`}\n+++ ${after === null ? "/dev/null" : `b/${path}`}\n`;
  for (const [first, last] of groups) {
    const from = Math.max(0, first - context);
    const to = Math.min(edits.length - 1, last + context);
    const slice = edits.slice(from, to + 1);
    const ac = slice.filter((e) => e.kind !== "+").length;
    const bc = slice.filter((e) => e.kind !== "-").length;
    const start = pos[from]!;
    out += `@@ -${ac === 0 ? start.a - 1 : start.a},${ac} +${bc === 0 ? start.b - 1 : start.b},${bc} @@\n`;
    out += slice.map((e) => `${e.kind}${e.line}\n`).join("");
  }
  return out;
}
