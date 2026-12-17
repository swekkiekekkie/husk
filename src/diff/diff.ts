/**
 * Diff: (base model, edited outline model) → plan (design §5).
 *
 * Pure: no TS program, no file system. Every refusal is a diagnostic with a location in the
 * outline and a concrete fix, because the main reader of these messages is an LLM.
 */
import type { Diagnostic, Item, Loc, Member, Param, Section } from "../model.ts";
import { sortOps, stmtKey, type Op, type Plan } from "../plan/plan.ts";
import { normalizeWs } from "../util/text.ts";
import { addRename, firstDifference, mergeRenames, type RenameMap } from "./tokens.ts";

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

/** `path:name` → [path, name]; bare names → [undefined, name]. */
function splitRef(ref: string): [string | undefined, string] {
  const i = ref.lastIndexOf(":");
  return i > 0 ? [ref.slice(0, i), ref.slice(i + 1)] : [undefined, ref];
}

function where(loc: Loc | undefined): Partial<Diagnostic> {
  return loc ? { file: loc.file, line: loc.line, col: loc.col } : {};
}

/**
 * How much an edited declaration looks like a base one of the same name, best first. It only
 * matters where a name repeats; picking just by position paired a moved or swapped declaration
 * with its namesake (F2).
 */
const LIKENESS: Array<(b: { kind: string; text: string; doc: string | null }, e: { kind: string; text: string; doc: string | null }) => boolean> = [
  (b, e) => b.kind === e.kind && b.text === e.text && b.doc === e.doc,
  (b, e) => b.kind === e.kind && b.text === e.text,
  (b, e) => b.kind === e.kind,
  () => true,
];

const ordinalsOf = new WeakMap<object, Map<unknown, number>>();

/** The position of `x` among the entries of its name: how lookalikes are told apart. */
function ordinal<T>(list: readonly T[], x: T, name: (t: T) => string | undefined): number {
  let ordinals = ordinalsOf.get(list);
  if (!ordinals) {
    ordinals = new Map();
    const seen = new Map<string | undefined, number>();
    for (const t of list) {
      const n = name(t);
      ordinals.set(t, seen.get(n) ?? 0);
      seen.set(n, (seen.get(n) ?? 0) + 1);
    }
    ordinalsOf.set(list, ordinals);
  }
  return ordinals.get(x) ?? -1;
}

/** The candidate that looks most like `e`. */
function mostAlike<T>(cands: T[], of: (t: T) => Parameters<(typeof LIKENESS)[number]>[0], e: Parameters<(typeof LIKENESS)[number]>[1]): T | undefined {
  if (cands.length < 2) return cands[0];
  for (const alike of LIKENESS) {
    const found = cands.find((c) => alike(of(c), e));
    if (found) return found;
  }
  return undefined;
}

/**
 * `key`, or `key#2`, `key#3`, … for the later ones of a repeated key. Reorders use these, and only
 * work because a reorder never changes the relative order of one key's occurrences.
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

  private duplicateName(subject: string, why: string, loc: Loc | undefined): void {
    this.error(
      "duplicate-name",
      `${subject} shares its name with another declaration, ${why}`,
      loc,
      "restore this part of the outline and make the change in the code, or give the declarations different names in the code first",
    );
  }

  /** Whether another declaration of the file has this name too. */
  private nameRepeats(b: BaseRef, name: string): boolean {
    return this.baseByPath.get(b.path)!.items.some((i) => i !== b.item && !isPinned(i) && i.names.includes(name));
  }

  /**
   * Ops name their subject and apply finds it by that name, which reaches the first declaration of
   * the name. (`declare module "x"` isn't found by name at all.) A declaration whose name repeats
   * never moves, is never renamed and keeps its place among its namesakes, so "first" holds in
   * every phase.
   */
  private canTarget(b: BaseRef, loc: Loc | undefined): boolean {
    const name = b.item.names[0]!;
    if (!this.nameRepeats(b, name)) return true;
    const first = this.baseByPath.get(b.path)!.items.find((i) => !isPinned(i) && i.names.includes(name));
    const quotedModule = b.item.kind === "namespace" && /\bmodule\s+["']/.test(b.item.shell ?? b.item.text);
    if (first === b.item && !quotedModule) return true;
    this.duplicateName(`this ${b.item.kind} ${name} in ${b.path}`, "so husk cannot target it: an edit would land on the other one", loc);
    return false;
  }

  /** Whether both are the n-th declaration of their name in their section. */
  private samePlace(b: BaseRef, e: EdRef): boolean {
    const name = (i: Item) => (isPinned(i) ? undefined : i.names[0]);
    return ordinal(this.baseByPath.get(b.path)!.items, b.item, name) === ordinal(e.section.items, e.item, name);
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

  private matchItems(): void {
    // Pass 1: [was] claims.
    for (const e of this.edRefs) {
      const first = e.item.names[0]!;
      const ref = e.item.was?.[first];
      if (ref === undefined) continue;
      const [qPath, name] = splitRef(ref);
      const all = this.baseByName.get(name) ?? [];
      let target: BaseRef | undefined;
      if (qPath !== undefined) {
        const named = all.filter((r) => r.path === qPath);
        target = mostAlike(named.filter((r) => !this.claimOf.has(r)), (r) => r.item, e.item) ?? named[0];
        if (!target) {
          this.error("unknown-was", `[was ${ref}]: there is no ${name} in ${qPath}`, e.item.loc, `check the path and name; candidates: ${all.map((r) => `${r.path}:${name}`).join(", ") || "none"}`);
          continue;
        }
      } else {
        const same = all.filter((r) => r.path === e.basePath);
        if (same.length === 1) target = same[0];
        else if (all.length === 1) target = all[0];
        // Several in one file: qualifying can't tell them apart, so the op is refused as duplicate-name.
        else if (same.length > 1 || (all.length > 1 && all.every((r) => r.path === all[0]!.path))) {
          const cands = same.length > 1 ? same : all;
          target = mostAlike(cands.filter((r) => !this.claimOf.has(r)), (r) => r.item, e.item) ?? cands[0];
        }
        else if (all.length === 0) {
          this.error("unknown-was", `[was ${name}]: no top-level declaration named ${name} exists`, e.item.loc, "use the symbol's name as it is in the source");
          continue;
        } else {
          this.error(
            "ambiguous-was",
            `[was ${name}]: ${name} exists in ${all.map((r) => r.path).join(", ")}`,
            e.item.loc,
            `write \`${first}[was <path>:${name}]\`, e.g. \`${first}[was ${all[0]!.path}:${name}]\``,
          );
          continue;
        }
      }
      if (target) this.claim(target, e);
    }

    // Pass 2: exact claims (same name, same file).
    for (const [rank, alike] of [LIKENESS[0]!, ...LIKENESS].entries()) {
      for (const e of this.edRefs) {
        if (this.matchOf.has(e) || e.item.was?.[e.item.names[0]!] !== undefined || e.basePath === null) continue;
        const b = (this.baseByName.get(e.item.names[0]!) ?? []).find((r) => r.path === e.basePath && !this.claimOf.has(r) && alike(r.item, e.item) && (rank > 0 || this.samePlace(r, e)));
        if (b) this.claim(b, e);
      }
    }

    // Pass 3: move claims (same name, unique among unclaimed declarations).
    for (const e of this.edRefs) {
      if (this.matchOf.has(e) || e.item.was?.[e.item.names[0]!] !== undefined) continue;
      const name = e.item.names[0]!;
      const cands = (this.baseByName.get(name) ?? []).filter((r) => !this.claimOf.has(r));
      if (cands.length === 1) this.claim(cands[0]!, e);
      else if (cands.length > 1 && cands.every((r) => r.path === cands[0]!.path)) this.claim(mostAlike(cands, (r) => r.item, e.item)!, e);
      else if (cands.length > 1) {
        this.error(
          "ambiguous-move",
          `${name} exists in ${cands.map((r) => r.path).join(" and ")}; which one moves here is ambiguous`,
          e.item.loc,
          `write \`${name}[was <path>:${name}]\` to say which one moves here, e.g. \`${name}[was ${cands[0]!.path}:${name}]\``,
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
      const wasName = was === undefined ? undefined : splitRef(was)[1];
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
      if (this.nameRepeats(b, old)) {
        this.duplicateName(`${old} in ${path}`, "so husk cannot rename just one of them", ei.loc);
        ok = false;
        return;
      }
      this.ops.push({ op: "rename", file: path, name: old, to: now });
    });
    if (!ok) return;

    // Move.
    if (e.basePath !== path) {
      const repeated = bi.names.find((n) => this.nameRepeats(b, n));
      if (repeated !== undefined) {
        this.duplicateName(`${repeated} in ${path}`, "so husk cannot move just one of them and rewire its importers", ei.loc);
        return;
      }
      this.ops.push({ op: "move", file: path, name: display, to: e.section.path });
    }

    // Export.
    const opsBefore = this.ops.length;
    if (bi.exported !== ei.exported) this.ops.push({ op: "setExport", file: path, name: display, from: bi.exported, to: ei.exported });

    // Parameters (top-level function-likes), reconciled with `@param` tags (consistency service).
    const local: RenameMap = new Map();
    const edParams = this.reconcileParamDocs(bi.doc, ei.doc, bi.params, ei.params, ei.loc, display);
    if (!edParams) return;
    if (!this.compareParams(bi.params, edParams, { file: path, owner: display }, local, ei.loc, display)) return;

    // Doc, modulo renames (a `@param` tag that follows a parameter rename is not a doc edit).
    if (normDoc(bi.doc) !== normDoc(ei.doc, mergeRenames(global, local))) this.ops.push({ op: "doc", file: path, name: display, doc: ei.doc });

    // Members.
    if (bi.members.length > 0 || ei.members.length > 0 || bi.shell !== undefined) {
      if (!this.compareMembers(b, e, local)) return;
    }

    // Everything else must be unchanged, modulo renames.
    const renames = mergeRenames(global, local);
    const baseText = bi.shell ?? bi.text;
    const edText = ei.shell ?? ei.text;
    const d = firstDifference(baseText, edText, path, renames, { ignoreExport: true });
    // Everything pushed since `opsBefore` finds this declaration by name.
    if (!d && this.ops.length > opsBefore && !this.canTarget(b, ei.loc)) return;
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
    ctx: { file: string; owner: string; member?: string; static?: boolean },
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

  /** Match members of a container (design §5.3). Returns false on errors. */
  private compareMembers(b: BaseRef, e: EdRef, local: RenameMap): boolean {
    const bi = b.item;
    const ei = e.item;
    const owner = bi.names[0]!;
    const path = b.path;
    const errorCount = () => this.diagnostics.filter((d) => d.severity === "error").length; // notes don't end the comparison
    const errorsBefore = errorCount();
    const kindGroup = (k: Member["kind"]) => (k === "getter" || k === "setter" ? k : k);
    const key = (m: Member) => `${m.static ? "static " : ""}${kindGroup(m.kind)} ${m.name}`;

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

    // Nameless members (call/index signatures, static blocks): positional per kind.
    const nameless = (ms: Member[], k: Member["kind"]) => ms.filter((m) => m.name === "" && m.kind === k);
    for (const k of new Set([...bi.members, ...ei.members].filter((m) => m.name === "").map((m) => m.kind))) {
      const bs = nameless(bi.members, k);
      const es = nameless(ei.members, k);
      bs.forEach((bm, i) => {
        if (es[i]) take(bm, es[i]!);
      });
    }
    // [was] claims, then exact claims.
    for (const em of ei.members) {
      if (em.was === undefined || em.name === "") continue;
      const bm = bi.members.find((m) => m.name === em.was && m.static === em.static && kindGroup(m.kind) === kindGroup(em.kind));
      if (!bm) {
        this.error("unknown-was", `${owner} has no ${em.kind} named ${em.was}`, em.loc, "use the member's name as it is in the source");
        continue;
      }
      take(bm, em);
    }
    for (const [rank, alike] of [LIKENESS[0]!, ...LIKENESS].entries()) {
      for (const em of ei.members) {
        if (matched.has(em) || em.was !== undefined || em.name === "") continue;
        const bm = bi.members.find((m) => !claimed.has(m) && key(m) === key(em) && alike(m, em) && (rank > 0 || ordinal(bi.members, m, key) === ordinal(ei.members, em, key)));
        if (bm) take(bm, em);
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

    // Pairs: renames (deduplicated for getter/setter pairs), docs, params, text.
    const renamed = new Map<string, string>(); // "static name" → new name
    for (const [bm, em] of claimed) {
      if (bm.name !== em.name) {
        const k = `${bm.static ? "static " : ""}${bm.name}`;
        const prev = renamed.get(k);
        if (prev !== undefined && prev !== em.name) {
          this.error("inconsistent-intent", `accessors of ${owner}.${bm.name} were renamed differently (${prev}, ${em.name})`, em.loc, "give the getter and setter the same new name");
          continue;
        }
        if (prev === undefined) {
          renamed.set(k, em.name);
          addRename(local, em.name, bm.name);
          this.ops.push({ op: "renameMember", file: path, owner, member: bm.name, static: bm.static, to: em.name });
        }
      }
    }
    // A getter renamed while its setter kept the old name (or vice versa).
    for (const [bm, em] of claimed) {
      const k = `${bm.static ? "static " : ""}${bm.name}`;
      const to = renamed.get(k);
      if (to !== undefined && em.name === bm.name && (bm.kind === "getter" || bm.kind === "setter")) {
        this.error("inconsistent-intent", `only one accessor of ${owner}.${bm.name} was renamed to ${to}`, em.loc, `rename the ${bm.kind} as well: \`${to}[was ${bm.name}]\``);
      }
    }
    if (errorCount() > errorsBefore) return false;

    for (const [bm, em] of claimed) {
      const display = `${owner}.${bm.name || bm.kind}`;
      const ctx = { file: path, owner, member: bm.name, static: bm.static };
      const edParams = this.reconcileParamDocs(bm.doc, em.doc, bm.params, em.params, em.loc, display);
      if (!edParams) continue;
      const opsBefore = this.ops.length;
      if (!this.compareParams(bm.params, edParams, ctx, local, em.loc, display) || this.ops.length === opsBefore) continue;
      // Apply numbers signatures over every function-like member of the name: only the first can be reached.
      const first = bi.members.find((m) => m.name === bm.name && m.static === bm.static && m.kind !== "property");
      if (first !== bm) this.duplicateName(`this ${bm.kind} ${display}`, "so husk cannot rename its parameters: the edit would land on the other one", em.loc);
    }
    if (errorCount() > errorsBefore) return false;
    for (const [bm, em] of claimed) {
      if (normDoc(bm.doc) !== normDoc(em.doc, mergeRenames(this.global, local))) {
        // Docs are written after members are reordered: the first of the name in the final order is the one reached.
        const first = ei.members.map((m) => matched.get(m)!).find((m) => m.name === bm.name && m.static === bm.static);
        if (first !== bm) {
          this.duplicateName(`this ${bm.kind} ${owner}.${bm.name || bm.kind}`, "so husk cannot write its doc: it would land on the other one (a getter and setter share one doc, on whichever comes first)", em.loc);
          continue;
        }
        this.ops.push({ op: "doc", file: path, name: owner, member: bm.name || bm.kind, static: bm.static, doc: em.doc });
      }
    }
    for (const [bm, em] of claimed) {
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

    // Order (final names).
    const finalName = (bm: Member) => {
      const em = claimed.get(bm)!;
      return memberKey(em);
    };
    const baseOrder = occurrenceKeys(bi.members.map(finalName));
    const lastAt = new Map<string, number>();
    for (const em of ei.members) {
      const k = memberKey(em);
      const at = bi.members.indexOf(matched.get(em)!);
      if (at < (lastAt.get(k) ?? -1)) {
        this.duplicateName(`${owner}.${em.name || em.kind}`, "so husk cannot change their relative order", em.loc);
        return false;
      }
      lastAt.set(k, at);
    }
    const editedOrder = occurrenceKeys(ei.members.map(memberKey));
    if (baseOrder.join("\n") !== editedOrder.join("\n")) {
      this.ops.push({ op: "reorderMembers", file: e.section.path, owner: ei.names[0]!, order: editedOrder });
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

  private keepsOrderOfNamesakes(section: Section, basePath: string): boolean {
    const baseItems = this.baseByPath.get(basePath)!.items;
    const lastAt = new Map<string, number>();
    for (const item of section.items) {
      const ref = this.matchByItem.get(item);
      if (!ref || ref.path !== basePath) continue;
      const at = baseItems.indexOf(ref.item);
      for (const name of ref.item.names) {
        if (at < (lastAt.get(name) ?? -1)) {
          this.duplicateName(`${name} in ${basePath}`, "so husk cannot change their relative order", item.loc);
          return false;
        }
        lastAt.set(name, at);
      }
    }
    return true;
  }

  /** Emit `reorder` where the final order differs from what moves alone would produce. */
  private arrangement(): void {
    for (const section of this.editedSections) {
      const basePath = this.basePathOf.get(section) ?? null;
      if (basePath !== null && !this.keepsOrderOfNamesakes(section, basePath)) continue;
      let p = 0;
      const final = occurrenceKeys(section.items.map((i) => this.itemKey(i, isPinned(i) ? p++ : -1)));
      // Implied order: the base items that stay (in base order, final names), then moved-in items in outline order.
      const implied: string[] = [];
      // The same two lists by identity: namesakes that trade places have equal names.
      const impliedItems: Array<Item | string> = [];
      let r = 0;
      const finalItems = section.items.map((i) => (isPinned(i) ? stmtKey(r++) : i));
      if (basePath !== null) {
        let q = 0;
        for (const item of this.baseByPath.get(basePath)!.items) {
          if (isPinned(item)) {
            impliedItems.push(stmtKey(q));
            implied.push(stmtKey(q++));
            continue;
          }
          const e = this.claimOf.get(this.baseRefOf.get(item)!);
          if (e && e.section === section) {
            implied.push(e.item.names[0]!);
            impliedItems.push(e.item);
          }
        }
      }
      for (const item of section.items) {
        if (isPinned(item)) continue;
        const ref = this.matchByItem.get(item);
        if (ref && ref.path !== basePath) {
          implied.push(item.names[0]!);
          impliedItems.push(item);
        }
      }
      if (final.join("\n") !== occurrenceKeys(implied).join("\n") || finalItems.some((x, i) => x !== impliedItems[i])) this.ops.push({ op: "reorder", file: section.path, order: final });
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
 * Whitespace-normalized doc text. With `renames`, names in REFERENCE positions of an edited doc
 * (`{@link x}`, `{@linkcode x}`, `@param x`, `@see x`) map back to the old names: updating them
 * alongside a rename is not a doc edit, because the rename itself updates them. Prose is never
 * mapped, so a prose edit that happens to use a new name is still seen as a doc edit.
 */
function normDoc(d: string | null, renames?: RenameMap): string | null {
  if (d === null) return null;
  const n = normalizeWs(d);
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
