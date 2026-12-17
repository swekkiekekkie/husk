/**
 * Diff: (base model, edited outline model) → plan (design §5).
 *
 * Pure: no TS program, no file system. Every refusal is a diagnostic with a location in the
 * outline and a concrete fix, because the main reader of these messages is an LLM.
 */
import type { Diagnostic, Item, Loc, Member, Param, Section } from "../../backend-api/model.ts";
import { sortOps, stmtKey, type Op, type Plan } from "../plan/plan.ts";
import { normalizeComment, normalizeWs } from "../util/text.ts";
import { addRename, firstDifference, mergeRenames, type RenameMap } from "./compare.ts";
import type { NodeId } from "../../backend-api/model.ts";

interface BaseRef {
  path: string;
  item: Item;
}

interface EdRef {
  section: Section;
  /** The base path this edited section stands for (its `[was]` path or its own path); null for new files. */
  basePath: string | null;
  item: Item;
}

const PINNED_KINDS = new Set<Item["kind"]>(["stmt", "export-list", "export-default"]);
const isPinned = (i: Item) => PINNED_KINDS.has(i.kind) || i.names.length === 0;

/** `path:name~2` → { path, name, nth: 2 }; bare names have no path, unqualified ones no nth. */
function splitRef(ref: string): { path: string | undefined; name: string; nth: number | undefined } {
  const i = ref.lastIndexOf(":");
  const [path, rest] = i > 0 ? [ref.slice(0, i), ref.slice(i + 1)] : [undefined, ref];
  const q = /^(.*)~([1-9]\d*)$/.exec(rest);
  return q ? { path, name: q[1]!, nth: Number(q[2]) } : { path, name: rest, nth: undefined };
}

function where(loc: Loc | undefined): Partial<Diagnostic> {
  return loc ? { file: loc.file, line: loc.line, col: loc.col } : {};
}

/** What two declarations or members of one name are compared by when telling them apart (06 §5.3). */
interface Comparable {
  kind: string;
  text: string;
  shell?: string;
}

/**
 * The one candidate that is unmistakably `e`, or undefined. Rules 1 and 2 of 06 §5.3: the same
 * kind (a stand-in for the binding space: `type Color` is not `const Color`), then equal text,
 * then an equal shell, each modulo the names `e` declares. Never the first one found. A lone
 * candidate of another kind qualifies: the kind change is reported when the pair is compared.
 */
function unmistakable<T>(cands: readonly T[], of: (t: T) => Comparable & { names: readonly string[] }, e: Comparable & { names: readonly string[] }, path: string): T | undefined {
  const sameKind = cands.filter((c) => of(c).kind === e.kind);
  if (sameKind.length === 1) return sameKind[0];
  if (sameKind.length === 0) return cands.length === 1 ? cands[0] : undefined;
  const pool = sameKind;
  const same = (text: (x: Comparable) => string) =>
    pool.filter((c) => {
      const b = of(c);
      const renames: RenameMap = new Map();
      e.names.forEach((n, i) => {
        if (b.names[i] !== undefined && b.names[i] !== n) addRename(renames, n, b.names[i]!);
      });
      return firstDifference(text(b), text(e), path, renames, { ignoreExport: true }) === null;
    });
  const byText = same((x) => x.text);
  if (byText.length === 1) return byText[0];
  const byShell = same((x) => x.shell ?? x.text);
  return byShell.length === 1 ? byShell[0] : undefined;
}

/**
 * Rules 1 and 2 for a group of edited declarations of one name against the base declarations of
 * that name: pairs each one with a candidate only where each is the other's only match, so that
 * a lookalike can't take the one that is unmistakably someone else's.
 */
function mutualPairs<E, B>(eds: readonly E[], cands: readonly B[], ofE: (e: E) => Comparable & { names: readonly string[] }, ofB: (b: B) => Comparable & { names: readonly string[] }, path: string): Array<[E, B]> {
  const sameText = (text: (x: Comparable) => string) => (b: Comparable & { names: readonly string[] }, e: Comparable & { names: readonly string[] }) => {
    if (b.kind !== e.kind) return false;
    const renames: RenameMap = new Map();
    e.names.forEach((n, i) => {
      if (b.names[i] !== undefined && b.names[i] !== n) addRename(renames, n, b.names[i]!);
    });
    return firstDifference(text(b), text(e), path, renames, { ignoreExport: true }) === null;
  };
  const rules = [(b: Comparable, e: Comparable) => b.kind === e.kind, sameText((x) => x.text), sameText((x) => x.shell ?? x.text)];
  const pairs: Array<[E, B]> = [];
  const openE = new Set(eds);
  const openB = new Set(cands);
  for (let r = 0; r < rules.length; ) {
    const rule = rules[r]!;
    let found = false;
    for (const e of openE) {
      const bs = [...openB].filter((b) => rule(ofB(b), ofE(e)));
      if (bs.length !== 1 || [...openE].filter((x) => rule(ofB(bs[0]!), ofE(x))).length !== 1) continue;
      pairs.push([e, bs[0]!]);
      openE.delete(e);
      openB.delete(bs[0]!);
      found = true;
    }
    r = found ? 0 : r + 1;
  }
  return pairs;
}

/**
 * `key`, or `key#2`, `key#3`, … for the later ones of a repeated key: how reorders show namesakes.
 */
export function occurrenceKeys(keys: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return keys.map((k) => {
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n === 1 ? k : `${k}#${n}`;
  });
}

function excerpt(text: string): string {
  const one = normalizeWs(text);
  return one.length > 80 ? `${one.slice(0, 80)}…` : one;
}

export function diff(base: readonly Section[], edited: readonly Section[]): Plan {
  return new Differ(base, edited).run();
}

class Differ {
  private readonly ops: Op[] = [];
  private readonly diagnostics: Diagnostic[] = [];
  private readonly baseByPath: Map<string, Section>;
  /** base path → edited section shown for it */
  private readonly shown = new Map<string, Section>();
  private readonly editedSections: EdRef["section"][] = [];
  private readonly basePathOf = new Map<Section, string | null>();
  /** Final path of each base path (after file renames). */
  private readonly finalPath = new Map<string, string>();
  private readonly claimOf = new Map<BaseRef, EdRef>();
  private readonly matchOf = new Map<EdRef, BaseRef>();
  private readonly matchByItem = new Map<Item, BaseRef>();
  private readonly baseByName = new Map<string, BaseRef[]>();
  private readonly edRefs: EdRef[] = [];
  private readonly baseRefOf = new Map<Item, BaseRef>();
  private readonly base: readonly Section[];
  private readonly edited: readonly Section[];
  private global: RenameMap = new Map();

  constructor(base: readonly Section[], edited: readonly Section[]) {
    this.base = base;
    this.edited = edited;
    this.baseByPath = new Map(base.map((s) => [s.path, s]));
  }

  private error(code: string, message: string, loc: Loc | undefined, fix?: string): void {
    this.diagnostics.push({ severity: "error", code, message, ...where(loc), ...(fix ? { fix } : {}) });
  }

  run(): Plan {
    this.matchSections();
    this.indexBase();
    this.matchItems();
    const renames = this.globalRenames();
    this.global = renames;
    this.comparePairs(renames);
    this.checkPinned(renames);
    this.arrangement();
    return { ops: sortOps(this.ops), diagnostics: this.diagnostics };
  }

  // ── sections ────────────────────────────────────────────────────────────────

  private matchSections(): void {
    const byFinal = new Map<string, Section>();
    for (const s of this.edited) {
      const dup = byFinal.get(s.path);
      if (dup) {
        this.error("duplicate-section", `more than one outline section for ${s.path}`, s.loc, `merge them into one \`// @file ${s.path}\` section`);
        continue;
      }
      byFinal.set(s.path, s);

      if (s.hash === null) {
        if (s.wasPath) {
          this.error("bad-section-header", `renamed section ${s.path} has no hash`, s.loc, `keep the original \`#hash\` when adding \`[was ${s.wasPath}]\``);
          continue;
        }
        if (this.baseByPath.has(s.path)) {
          this.error("new-file-exists", `${s.path} already exists, but its section has no hash`, s.loc, `restore the section header from \`husk outline\` (with its #hash), or choose a new path`);
          continue;
        }
        this.basePathOf.set(s, null);
        this.editedSections.push(s);
        continue;
      }

      const old = s.wasPath ?? s.path;
      const b = this.baseByPath.get(old);
      // A section that is out of date but holds no edits is just not refreshed yet: leave it out.
      if (s.untouched && !s.wasPath && (!b || b.hash !== s.hash)) continue;
      if (!b) {
        this.error("unknown-file", `${old} is not a source file (anymore)`, s.loc, "run `husk outline`. If it reports section-conflict, note the edits, delete the section, run `husk outline` again and redo them");
        continue;
      }
      if (b.hash !== s.hash) {
        this.error(
          "stale-section",
          `${old} changed since it was outlined; edits in this section cannot be applied safely`,
          s.loc,
          "run `husk outline`: it refreshes the section if it has no edits. If it reports section-conflict instead, note the edits, delete the section, run `husk outline` again and redo them",
        );
        continue;
      }
      if (b.problem !== undefined || s.problem !== undefined) {
        // Nothing to compare against (06 §4): the section must stay exactly as husk wrote it.
        if (s.items.length > 0 || s.wasPath !== undefined || s.problem !== b.problem) {
          this.error(
            "unreadable-file",
            `husk can't outline ${old} (${b.problem ?? s.problem}), so its section can't be edited`,
            s.loc,
            "restore the section as `husk outline` wrote it, and make the change in the code",
          );
        }
        continue;
      }
      if (this.shown.has(old)) {
        this.error("duplicate-section", `two sections stand for ${old}`, s.loc, `keep a single section for ${old}`);
        continue;
      }
      if (s.wasPath && this.baseByPath.has(s.path)) {
        this.error("file-rename-conflict", `cannot rename ${old} to ${s.path}: that file already exists`, s.loc, "choose a path that does not exist yet");
        continue;
      }
      if (b.reexports.join("; ") !== s.reexports.join("; ")) {
        this.error("reexports-edited", `the @reexports line of ${old} was edited`, s.loc, "restore the `// @reexports` line; re-exports are managed by husk");
      }
      this.shown.set(old, s);
      this.basePathOf.set(s, old);
      this.editedSections.push(s);
      if (s.wasPath) {
        this.ops.push({ op: "renameFile", from: old, to: s.path });
        this.finalPath.set(old, s.path);
      }
    }
  }

  // ── items ───────────────────────────────────────────────────────────────────

  private indexBase(): void {
    for (const s of this.base) {
      for (const item of s.items) {
        if (isPinned(item)) continue;
        const ref: BaseRef = { path: s.path, item };
        this.baseRefOf.set(item, ref);
        const list = this.baseByName.get(item.names[0]!) ?? [];
        list.push(ref);
        this.baseByName.set(item.names[0]!, list);
      }
    }
    for (const section of this.editedSections) {
      const basePath = this.basePathOf.get(section) ?? null;
      for (const item of section.items) if (!isPinned(item)) this.edRefs.push({ section, basePath, item });
    }
  }

  /** The base declarations of a name in one file, in source order: what `~2` counts. */
  private namesakes(path: string, name: string): BaseRef[] {
    return (this.baseByName.get(name) ?? []).filter((r) => r.path === path);
  }

  /** `path:name~n`, the qualifier that says which of several declarations of a name is meant. */
  private qualified(r: BaseRef): string {
    const all = this.namesakes(r.path, r.item.names[0]!);
    return all.length > 1 ? `${r.path}:${r.item.names[0]}~${all.indexOf(r) + 1}` : `${r.path}:${r.item.names[0]}`;
  }

  private claim(b: BaseRef, e: EdRef): boolean {
    const prev = this.claimOf.get(b);
    if (prev) {
      this.error(
        "duplicate-claim",
        `${b.path}:${b.item.names[0]} is claimed twice (by ${prev.item.names[0]} and ${e.item.names[0]})`,
        e.item.loc,
        "a symbol can only end up in one place: remove one of the two declarations or its [was] marker",
      );
      return false;
    }
    this.claimOf.set(b, e);
    this.matchOf.set(e, b);
    this.matchByItem.set(e.item, b);
    return true;
  }

  private unclaimed(refs: readonly BaseRef[]): BaseRef[] {
    return refs.filter((r) => !this.claimOf.has(r));
  }

  private matchItems(): void {
    const hasWas = (e: EdRef) => e.item.was?.[e.item.names[0]!] !== undefined;

    // Pass 1: [was] claims.
    for (const e of this.edRefs) {
      const first = e.item.names[0]!;
      const ref = e.item.was?.[first];
      if (ref === undefined) continue;
      const { path: qPath, name, nth } = splitRef(ref);
      const all = this.baseByName.get(name) ?? [];
      let target: BaseRef | undefined;
      if (nth !== undefined) {
        const path = qPath ?? e.basePath;
        target = path === null ? undefined : this.namesakes(path, name)[nth - 1];
        if (!target) {
          const count = path === null ? 0 : this.namesakes(path, name).length;
          this.error("unknown-was", `[was ${ref}]: ${path ?? "a new file"} declares ${name} ${count === 1 ? "once" : `${count} times`}`, e.item.loc, `check the path, name and count; candidates: ${all.map((r) => this.qualified(r)).join(", ") || "none"}`);
          continue;
        }
      } else {
        const inFile = qPath ?? (all.some((r) => r.path === e.basePath) ? e.basePath : all.length > 0 && all.every((r) => r.path === all[0]!.path) ? all[0]!.path : undefined);
        if (qPath !== undefined && !all.some((r) => r.path === qPath)) {
          this.error("unknown-was", `[was ${ref}]: there is no ${name} in ${qPath}`, e.item.loc, `check the path and name; candidates: ${all.map((r) => `${r.path}:${name}`).join(", ") || "none"}`);
          continue;
        }
        if (all.length === 0) {
          this.error("unknown-was", `[was ${name}]: no top-level declaration named ${name} exists`, e.item.loc, "use the symbol's name as it is in the source");
          continue;
        }
        if (inFile === undefined || inFile === null) {
          this.error(
            "ambiguous-was",
            `[was ${name}]: ${name} exists in ${[...new Set(all.map((r) => r.path))].join(", ")}`,
            e.item.loc,
            `write \`${first}[was <path>:${name}]\`, e.g. \`${first}[was ${all[0]!.path}:${name}]\``,
          );
          continue;
        }
        const named = this.namesakes(inFile, name);
        target = unmistakable(this.unclaimed(named), (r) => r.item, e.item, inFile) ?? (named.length === 1 ? named[0] : undefined);
        if (!target) {
          this.error(
            "ambiguous-was",
            `[was ${ref}]: ${inFile} declares ${name} ${named.length} times, and nothing tells which one this is`,
            e.item.loc,
            `count them in the source: write \`${first}[was ${inFile}:${name}~1]\` for the first, \`~2\` for the second, and so on`,
          );
          continue;
        }
      }
      this.claim(target, e);
    }

    // Pass 2: claims in the same file (06 §5.3).
    const groups = new Map<string, EdRef[]>();
    for (const e of this.edRefs) {
      if (hasWas(e) || e.basePath === null) continue;
      const k = `${e.basePath}\0${e.item.names[0]}`;
      groups.set(k, [...(groups.get(k) ?? []), e]);
    }
    for (const eds of groups.values()) {
      const path = eds[0]!.basePath!;
      const name = eds[0]!.item.names[0]!;
      const cands = () => this.unclaimed(this.namesakes(path, name));
      // Rules 1 and 2: the ones that are unmistakable.
      for (const [e, b] of mutualPairs(eds, cands(), (x) => x.item, (r) => r.item, path)) this.claim(b, e);
      // Rule 3: their relative order, only if none of them left the file and their number is unchanged.
      const rest = eds.filter((e) => !this.matchOf.has(e));
      const left = this.edRefs.some((e) => !this.matchOf.has(e) && !hasWas(e) && e.item.names[0] === name && !eds.includes(e));
      if (rest.length > 0 && rest.length === cands().length && !left) {
        const bs = cands();
        rest.forEach((e, i) => this.claim(bs[i]!, e));
      }
    }

    // Pass 3: move claims (same name, unmistakable among unclaimed declarations).
    for (const e of this.edRefs) {
      if (this.matchOf.has(e) || hasWas(e)) continue;
      const name = e.item.names[0]!;
      const cands = this.unclaimed(this.baseByName.get(name) ?? []);
      const files = [...new Set(cands.map((r) => r.path))];
      const b = files.length === 1 ? unmistakable(cands, (r) => r.item, e.item, files[0]!) : cands.length === 1 ? cands[0] : undefined;
      if (b) this.claim(b, e);
      else if (files.length > 1) {
        this.error(
          "ambiguous-move",
          `${name} exists in ${files.join(" and ")}; which one moves here is ambiguous`,
          e.item.loc,
          `write \`${name}[was <path>:${name}]\` to say which one moves here, e.g. \`${name}[was ${cands[0]!.path}:${name}]\``,
        );
      } else if (cands.length > 1) {
        this.error(
          "ambiguous-move",
          `${files[0]} declares ${name} ${cands.length} times; which one moves here is ambiguous`,
          e.item.loc,
          `write \`${name}[was ${this.qualified(cands[0]!)}]\` for the first of them, \`~2\` for the second, and so on`,
        );
      } else {
        this.error(
          "create-unsupported",
          `${name} does not exist in the source; creating declarations is not supported`,
          e.item.loc,
          `if this is a rename, write \`${name}[was oldName]\`; otherwise remove it from the outline`,
        );
      }
    }

    // Pass 4: base declarations in shown sections that nothing claims have vanished.
    for (const [path, section] of this.shown) {
      const b = this.baseByPath.get(path)!;
      for (const item of b.items) {
        if (isPinned(item)) continue;
        const ref = this.baseRefOf.get(item)!;
        if (!this.claimOf.has(ref)) {
          this.error(
            "delete-unsupported",
            `${item.names[0]} (${path}) is missing from the outline; deleting declarations is not supported`,
            section.loc,
            "restore it; if the outline was truncated, run `husk reset` and redo the edits",
          );
        }
      }
    }
  }

  // ── comparisons ─────────────────────────────────────────────────────────────

  /**
   * Renames of top-level names and members, used to compare texts that mention renamed symbols
   * (e.g. `Color.Red` updated to `Color.Crimson` elsewhere in the outline).
   */
  private globalRenames(): RenameMap {
    const map: RenameMap = new Map();
    for (const [e, b] of this.matchOf) {
      e.item.names.forEach((n, i) => {
        const old = b.item.names[i];
        if (old !== undefined && old !== n) addRename(map, n, old);
      });
      for (const m of e.item.members) if (m.was !== undefined && m.was !== m.name) addRename(map, m.name, m.was);
    }
    return map;
  }

  private comparePairs(global: RenameMap): void {
    // Outline order, so ops within a phase read top to bottom like the outline.
    for (const e of this.edRefs) {
      const b = this.matchOf.get(e);
      if (b) this.comparePair(e, b, global);
    }
  }

  private comparePair(e: EdRef, b: BaseRef, global: RenameMap): void {
    const bi = b.item;
    const ei = e.item;
    const path = b.path;
    const display = bi.names[0]!;

    if (bi.kind !== ei.kind) {
      this.error("unsupported-edit", `${display} changed from a ${bi.kind} to a ${ei.kind}`, ei.loc, `restore the ${bi.kind} declaration`);
      return;
    }

    // Names (positional).
    if (bi.names.length !== ei.names.length) {
      this.error("unsupported-edit", `the names declared by ${display} changed (${bi.names.join(", ")} → ${ei.names.join(", ")})`, ei.loc, "declarations cannot be split or merged; restore the original names");
      return;
    }
    let ok = true;
    bi.names.forEach((old, i) => {
      const now = ei.names[i]!;
      const was = ei.was?.[now];
      const wasName = was === undefined ? undefined : splitRef(was).name;
      if (old === now) {
        if (wasName !== undefined && wasName !== old && i > 0) {
          this.error("was-mismatch", `${now}[was ${was}] but ${now} was already called ${old}`, ei.loc, `remove the marker or write \`${now}[was ${old}]\``);
          ok = false;
        }
        return;
      }
      if (wasName === undefined) {
        this.error("rename-needs-was", `${old} was renamed to ${now} without a [was] marker`, ei.loc, `write \`${now}[was ${old}]\``);
        ok = false;
        return;
      }
      if (wasName !== old) {
        this.error("was-mismatch", `${now}[was ${was}] but the declaration here was called ${old}`, ei.loc, `write \`${now}[was ${old}]\``);
        ok = false;
        return;
      }
      this.ops.push({ op: "rename", node: bi.id!, binding: i, file: path, name: old, to: now });
    });
    if (!ok) return;

    // Move.
    if (e.basePath !== path) this.ops.push({ op: "move", node: bi.id!, file: path, name: display, to: e.section.path });

    // Export.
    if (bi.exported !== ei.exported) this.ops.push({ op: "setExport", node: bi.id!, file: path, name: display, from: bi.exported, to: ei.exported });

    // Parameters (top-level function-likes), reconciled with `@param` tags (consistency service).
    const local: RenameMap = new Map();
    const edParams = this.reconcileParamDocs(bi.doc, ei.doc, bi.params, ei.params, ei.loc, display);
    if (!edParams) return;
    if (!this.compareParams(bi.params, edParams, { node: bi.id!, file: path, owner: display }, local, ei.loc, display)) return;

    // Doc, modulo renames (a `@param` tag that follows a parameter rename is not a doc edit).
    if (normDoc(bi.doc) !== normDoc(ei.doc, mergeRenames(global, local))) this.ops.push({ op: "doc", node: bi.id!, file: path, name: display, doc: ei.doc });

    // Members.
    if (bi.members.length > 0 || ei.members.length > 0 || bi.shell !== undefined) {
      if (!this.compareMembers(b, e, local)) return;
    }

    // Everything else must be unchanged, modulo renames.
    const renames = mergeRenames(global, local);
    const baseText = bi.shell ?? bi.text;
    const edText = ei.shell ?? ei.text;
    const d = firstDifference(baseText, edText, path, renames, { ignoreExport: true });
    if (d) {
      this.error(
        "unsupported-edit",
        `${display} was changed in a way husk cannot apply (\`${d.base}\` became \`${d.edited}\`); only names, docs, export, position and file can change`,
        ei.loc,
        `restore the original text: ${excerpt(baseText)}`,
      );
    }
  }

  private compareParams(
    base: Param[][],
    edited: Param[][],
    ctx: { node: NodeId; file: string; owner: string; member?: string; static?: boolean },
    local: RenameMap,
    loc: Loc | undefined,
    display: string,
  ): boolean {
    if (base.length !== edited.length || base.some((sig, i) => sig.length !== edited[i]!.length)) {
      this.error(
        "signature-change-unsupported",
        `the parameters of ${display} changed in number`,
        loc,
        "adding, removing or reordering parameters is not supported; only rename them (in place)",
      );
      return false;
    }
    let ok = true;
    base.forEach((sig, s) =>
      sig.forEach((bp, i) => {
        const ep = edited[s]![i]!;
        if (ep.was !== undefined && ep.was !== bp.name) {
          this.error("was-mismatch", `parameter ${ep.name}[was ${ep.was}] of ${display}, but that parameter was called ${bp.name}`, loc, `write \`${ep.name}[was ${bp.name}]\` or drop the marker (parameters are matched by position)`);
          ok = false;
          return;
        }
        if (bp.name === ep.name) return;
        if (!isIdentifier(bp.name) || !isIdentifier(ep.name)) {
          this.error("unsupported-edit", `destructured parameter ${bp.name} of ${display} changed`, loc, "renaming inside destructured parameters is not supported yet; restore it");
          ok = false;
          return;
        }
        addRename(local, ep.name, bp.name);
        this.ops.push({ op: "renameParam", ...ctx, signature: s, index: i, name: bp.name, to: ep.name });
      }),
    );
    return ok;
  }

  /**
   * Consistency service (design §5.6): a parameter named both in the signature and in a `@param`
   * tag. One side renamed → the other follows (a tag-only rename becomes a parameter rename);
   * both renamed differently → the intent is unclear, error. Returns the edited parameter lists
   * to use, or undefined after reporting an error. Only single-signature items are reconciled.
   */
  private reconcileParamDocs(baseDoc: string | null, edDoc: string | null, base: Param[][], edited: Param[][], loc: Loc | undefined, display: string): Param[][] | undefined {
    if (base.length !== 1 || edited.length !== 1 || base[0]!.length !== edited[0]!.length) return edited;
    const bt = paramTags(baseDoc);
    const et = paramTags(edDoc);
    if (bt.length !== et.length) return edited;
    const out = edited[0]!.map((p) => ({ ...p }));
    for (let k = 0; k < bt.length; k++) {
      if (bt[k] === et[k]) continue;
      const i = base[0]!.findIndex((p) => p.name === bt[k]);
      if (i < 0) continue; // the tag did not name a parameter
      const was = base[0]![i]!.name;
      const now = out[i]!.name;
      if (now === was) {
        out[i]!.name = et[k]!;
        this.diagnostics.push({ severity: "info", code: "param-renamed-from-doc", message: `${display}: @param ${was} was renamed to ${et[k]}, so the parameter is renamed too`, ...where(loc) });
      } else if (now !== et[k]) {
        this.error(
          "inconsistent-intent",
          `${display}: parameter ${was} was renamed to ${now} in the signature but to ${et[k]} in its @param tag`,
          loc,
          `use the same name in both places (or change only one of them; husk updates the other)`,
        );
        return undefined;
      }
    }
    return [out];
  }

  /** Match members of a container (design §5.3, 06 §5.3). Returns false on errors. */
  private compareMembers(b: BaseRef, e: EdRef, local: RenameMap): boolean {
    const bi = b.item;
    const ei = e.item;
    const owner = bi.names[0]!;
    const path = b.path;
    const errorCount = () => this.diagnostics.filter((d) => d.severity === "error").length; // notes don't end the comparison
    const errorsBefore = errorCount();
    const key = (m: Member) => `${m.static ? "static " : ""}${m.kind} ${m.name}`;
    const comparable = (m: Member) => ({ kind: m.kind, text: m.text, names: [m.name] });

    const claimed = new Map<Member, Member>(); // base → edited
    const matched = new Map<Member, Member>(); // edited → base
    const take = (bm: Member, em: Member) => {
      if (claimed.has(bm)) {
        this.error("duplicate-claim", `member ${owner}.${bm.name} is claimed twice`, em.loc, "remove one of the two members or its [was] marker");
        return;
      }
      claimed.set(bm, em);
      matched.set(em, bm);
    };
    const unclaimed = (ms: Member[]) => ms.filter((m) => !claimed.has(m));

    // Nameless members (call/index signatures, static blocks): positional per kind.
    const nameless = (ms: Member[], k: Member["kind"]) => ms.filter((m) => m.name === "" && m.kind === k);
    for (const k of new Set([...bi.members, ...ei.members].filter((m) => m.name === "").map((m) => m.kind))) {
      const bs = nameless(bi.members, k);
      const es = nameless(ei.members, k);
      bs.forEach((bm, i) => {
        if (es[i]) take(bm, es[i]!);
      });
    }
    // [was] claims.
    for (const em of ei.members) {
      if (em.was === undefined || em.name === "") continue;
      const { name, nth } = splitRef(em.was);
      const named = bi.members.filter((m) => m.name === name && m.static === em.static && m.kind === em.kind);
      if (named.length === 0) {
        this.error("unknown-was", `${owner} has no ${em.kind} named ${name}`, em.loc, "use the member's name as it is in the source");
        continue;
      }
      const bm = nth !== undefined ? named[nth - 1] : (unmistakable(unclaimed(named), comparable, comparable(em), path) ?? (named.length === 1 ? named[0] : undefined));
      if (!bm) {
        this.error(
          "ambiguous-was",
          nth !== undefined ? `${owner} has only ${named.length} ${em.kind}s named ${name}` : `${owner} has ${named.length} ${em.kind}s named ${name}, and nothing tells which one this is`,
          em.loc,
          `count them in the source: write \`${em.name}[was ${name}~1]\` for the first, \`~2\` for the second, and so on`,
        );
        continue;
      }
      take(bm, em);
    }
    // Same name: the unmistakable ones, then by relative order when their number is unchanged.
    const groups = new Map<string, Member[]>();
    for (const em of ei.members) if (em.was === undefined && em.name !== "") groups.set(key(em), [...(groups.get(key(em)) ?? []), em]);
    for (const [k, ems] of groups) {
      const cands = () => unclaimed(bi.members.filter((m) => key(m) === k));
      for (const [em, bm] of mutualPairs(ems, cands(), comparable, comparable, path)) take(bm, em);
      const rest = ems.filter((em) => !matched.has(em));
      if (rest.length > 0 && rest.length === cands().length) {
        const bs = cands();
        rest.forEach((em, i) => take(bs[i]!, em));
      }
    }
    for (const em of ei.members) {
      if (matched.has(em)) continue;
      const elsewhere = em.name !== "" && bi.members.some((m) => m.name === em.name);
      this.error(
        "create-unsupported",
        `${owner} has no member ${em.name || em.kind} in the source; adding members is not supported`,
        em.loc,
        elsewhere ? "a member cannot change between static/instance or between kinds" : `if this is a rename, write \`${em.name}[was oldName]\`; otherwise remove it`,
      );
    }
    for (const bm of bi.members) {
      if (!claimed.has(bm)) {
        this.error(
          "delete-unsupported",
          `member ${owner}.${bm.name || bm.kind} is missing from the outline; deleting members is not supported`,
          ei.loc,
          "restore it; if the outline was truncated, run `husk reset` and redo the edits",
        );
      }
    }
    if (errorCount() > errorsBefore) return false;

    // Renames. Members of one name are one symbol (accessor pairs, overloads, merged declarations):
    // renaming one renames all, so they must all get the same new name. One op covers them.
    const renamed = new Map<string, string>(); // "static name" → new name
    const nameKey = (m: Member) => `${m.static ? "static " : ""}${m.name}`;
    for (const [bm, em] of claimed) {
      if (bm.name === em.name) continue;
      const k = nameKey(bm);
      const prev = renamed.get(k);
      if (prev !== undefined && prev !== em.name) {
        this.error("inconsistent-intent", `members ${owner}.${bm.name} were renamed differently (${prev}, ${em.name})`, em.loc, `give every ${bm.name} the same new name; they are one symbol`);
        continue;
      }
      if (prev === undefined) {
        renamed.set(k, em.name);
        addRename(local, em.name, bm.name);
        this.ops.push({ op: "renameMember", node: bm.id!, file: path, owner, member: bm.name, static: bm.static, to: em.name });
      }
    }
    for (const [bm, em] of claimed) {
      const to = renamed.get(nameKey(bm));
      if (to !== undefined && em.name === bm.name) {
        const what = bm.kind === "getter" || bm.kind === "setter" ? `only one accessor of ${owner}.${bm.name}` : `only one ${bm.kind} ${owner}.${bm.name}`;
        this.error("inconsistent-intent", `${what} was renamed to ${to}`, em.loc, `rename this ${bm.kind} as well, since they are one symbol: \`${to}[was ${bm.name}]\``);
      }
    }
    if (errorCount() > errorsBefore) return false;

    for (const [bm, em] of claimed) {
      const display = `${owner}.${bm.name || bm.kind}`;
      const ctx = { node: bm.id!, file: path, owner, member: bm.name, static: bm.static };
      const edParams = this.reconcileParamDocs(bm.doc, em.doc, bm.params, em.params, em.loc, display);
      if (!edParams) continue;
      this.compareParams(bm.params, edParams, ctx, local, em.loc, display);
    }
    if (errorCount() > errorsBefore) return false;
    for (const [bm, em] of claimed) {
      if (normDoc(bm.doc) !== normDoc(em.doc, mergeRenames(this.global, local))) {
        this.ops.push({ op: "doc", node: bm.id!, file: path, name: owner, member: bm.name || bm.kind, static: bm.static, doc: em.doc });
      }
    }
    for (const [bm, em] of claimed) {
      if ((bm.comments ?? "") !== (em.comments ?? "")) {
        this.error(
          "unsupported-edit",
          `the comments of member ${owner}.${bm.name || bm.kind} changed; comments directly above a member or after it on its line move with it, but husk can't edit them`,
          em.loc,
          "restore the comments as they were, next to their member, and change them in the code",
        );
        continue;
      }
      if (firstDifference(bm.text, em.text, path, local)) {
        this.error(
          "unsupported-edit",
          `member ${owner}.${bm.name || bm.kind} was changed in a way husk cannot apply; only names, docs and order can change`,
          em.loc,
          `restore the original text: ${excerpt(bm.text)}`,
        );
      }
    }
    if (errorCount() > errorsBefore) return false;

    // Order, by identity; shown with final names.
    const nodes = ei.members.map((em) => matched.get(em)!.id!);
    if (nodes.some((id, i) => id !== bi.members[i]!.id)) {
      this.ops.push({ op: "reorderMembers", node: bi.id!, file: e.section.path, owner: ei.names[0]!, order: occurrenceKeys(ei.members.map(memberKey)), nodes });
    }
    return true;
  }

  /** Pinned items (statements, export lists, `export default x`) must stay as they are. */
  private checkPinned(renames: RenameMap): void {
    for (const section of this.editedSections) {
      const basePath = this.basePathOf.get(section) ?? null;
      const edPinned = section.items.filter(isPinned);
      if (basePath === null) {
        for (const p of edPinned) {
          this.error("stmt-edited", "statements cannot be added or moved (they are pinned in v1)", p.loc, "remove this statement from the new file's section");
        }
        continue;
      }
      const basePinned = this.baseByPath.get(basePath)!.items.filter(isPinned);
      const n = Math.max(basePinned.length, edPinned.length);
      for (let i = 0; i < n; i++) {
        const bp = basePinned[i];
        const ep = edPinned[i];
        if (!bp || !ep) {
          this.error(
            "stmt-edited",
            bp ? `the statement \`${excerpt(bp.text)}\` is missing` : "statements cannot be added (they are pinned in v1)",
            ep?.loc ?? section.loc,
            bp ? "restore it; statements stay in their file" : "remove it",
          );
          continue;
        }
        if (firstDifference(bp.text, ep.text, section.path, renames)) {
          this.error("stmt-edited", `the statement \`${excerpt(bp.text)}\` was changed; statements are pinned in v1`, ep.loc, `restore it exactly: ${excerpt(bp.text)}`);
        }
      }
    }
  }

  // ── arrangement ─────────────────────────────────────────────────────────────

  private itemKey(i: Item, pinnedIndex: number): string {
    return isPinned(i) ? stmtKey(pinnedIndex) : i.names[0]!;
  }

  /** Emit `reorder` where the final order differs from what moves alone would produce. */
  private arrangement(): void {
    for (const section of this.editedSections) {
      const basePath = this.basePathOf.get(section) ?? null;
      const basePinned = basePath === null ? [] : this.baseByPath.get(basePath)!.items.filter(isPinned);
      if (section.items.filter(isPinned).length !== basePinned.length) continue; // reported by checkPinned
      let p = 0;
      const order = occurrenceKeys(section.items.map((i) => this.itemKey(i, isPinned(i) ? p++ : -1)));
      let q = 0;
      const final = section.items.map((i) => (isPinned(i) ? basePinned[q++]!.id! : this.matchByItem.get(i)?.item.id));
      if (final.some((id) => id === undefined)) continue; // unmatched items are errors already
      // Implied order: the base items that stay, in base order, then moved-in items in outline order.
      const implied: Array<string | undefined> = [];
      if (basePath !== null) {
        for (const item of this.baseByPath.get(basePath)!.items) {
          if (isPinned(item)) implied.push(item.id);
          else if (this.claimOf.get(this.baseRefOf.get(item)!)?.section === section) implied.push(item.id);
        }
      }
      for (const item of section.items) {
        const ref = isPinned(item) ? undefined : this.matchByItem.get(item);
        if (ref && ref.path !== basePath) implied.push(ref.item.id);
      }
      if (final.some((id, i) => id !== implied[i])) this.ops.push({ op: "reorder", file: section.path, order, nodes: final as string[] });
    }
  }
}

/** Key of a member in `reorderMembers` orders. */
export function memberKey(m: { name: string; kind: Member["kind"]; static: boolean }): string {
  const name = m.name || m.kind;
  const prefix = m.static ? "static " : "";
  if (m.kind === "getter") return `${prefix}get ${name}`;
  if (m.kind === "setter") return `${prefix}set ${name}`;
  return `${prefix}${name}`;
}

/**
 * Doc text as compared (06 §6.1): exactly, apart from uniform indentation and trailing whitespace. With `renames`, names in REFERENCE positions of an edited doc
 * (`{@link x}`, `{@linkcode x}`, `@param x`, `@see x`) map back to the old names: updating them
 * alongside a rename is not a doc edit, because the rename itself updates them. Prose is never
 * mapped, so a prose edit that happens to use a new name is still seen as a doc edit.
 */
function normDoc(d: string | null, renames?: RenameMap): string | null {
  if (d === null) return null;
  const n = normalizeComment(d);
  if (!renames || renames.size === 0) return n;
  const back = (w: string) => {
    const olds = renames.get(w);
    return olds && olds.size === 1 ? [...olds][0]! : w;
  };
  return n
    .replace(/(\{@link(?:code|plain)?\s+)([\p{L}$_#][\p{L}\p{N}$_]*)/gu, (_m, pre: string, w: string) => pre + back(w))
    .replace(/(@(?:param|see)\s+(?:\{[^}]*\}\s*)?\[?)([\p{L}$_#][\p{L}\p{N}$_]*)/gu, (_m, pre: string, w: string) => pre + back(w));
}

/** Parameter names of the `@param` tags in a doc comment, in order. */
function paramTags(doc: string | null): string[] {
  if (doc === null) return [];
  return [...doc.matchAll(/@param\s+(?:\{[^}]*\}\s*)?\[?([\p{L}$_][\p{L}\p{N}$_]*)/gu)].map((m) => m[1]!);
}

function isIdentifier(s: string): boolean {
  return /^[\p{L}\p{Nl}$_][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$‌‍]*$/u.test(s);
}
