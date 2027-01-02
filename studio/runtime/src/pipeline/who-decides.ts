// ---------------------------------------------------------------------------
// Who may change who decides (ADR-0136)
// ---------------------------------------------------------------------------
// How much of a film, or of a series' episode, a person decides is the pipeline each unit runs:
// what its `pipeline.yaml`, or one above it, declares, and what the manifests in
// the `pipelines/` folders it reads say of that pipeline. A person changes any
// of it at any time. The agent changes it where nothing is under way, or where
// the unit is asked of as much as before (asks.ts). So it is of whose reading of an
// episode's layout sheet counts, which its series' settings.yaml says, or its
// channel's (`sheet.approval`, ADR-0140).
//
// One judge, `whoIsAskedLess`: the library is read as it is and as it would be,
// and each unit that is under way is compared with itself. Whatever
// writes for the agent asks it, through contracts who-decides.mjs: a route of
// the gateway, a tool. What the control's route answers is read here too, by
// the same reading.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import * as path from "node:path";
import { load as loadYaml } from "js-yaml";
import { guardedName } from "@studio/contracts/src/engine-records.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { CONTAINERS, FILM_MANIFEST, SELF, unitLevel } from "@studio/contracts/src/layout.mjs";
import { nameable } from "@studio/contracts/src/nameable.mjs";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import { JOURNAL_LONGEST } from "@studio/contracts/src/held-files.mjs";
import { someLineSync } from "@studio/contracts/src/regular-file.mjs";
import { sheetApprovalOfFiles } from "@studio/contracts/src/sheet-reviews.mjs";
import { decidesBy, isUnitRecord } from "@studio/contracts/src/who-decides.mjs";
import { asksLess, asksPerson } from "./asks.js";
import { enginesPipelines } from "./builtin.js";
import { DEFAULT_EPISODE_PIPELINE, DEFAULT_FILM_PIPELINES, isPipelineId, pipelineSurelyOf } from "./declared.js";
import { LIBRARY_PIPELINES_FOLDER, manifestIn } from "./fs-loader.js";
import { LibraryView, type LibraryChange } from "./library-view.js";
import { resolveFrom, PipelineResolutionError } from "./resolver.js";
import type { PipelineDefinition, StageDefinition } from "./types.js";

const DECLARES = "pipeline.yaml";
const SETTINGS = "settings.yaml";
const [SCENES, SHOTS] = CONTAINERS.film as [string, string];
const [SERIES, EPISODES] = CONTAINERS.channel as [string, string];

export type FilmLevel = "film" | "scene" | "shot";
export type ControlKey = "pipeline" | "scenes" | "shots";
/** The keys of a level's pipeline.yaml that say how much a person is asked, of itself and of the levels under it. */
export const CONTROL_KEYS: Readonly<Record<FilmLevel, readonly ControlKey[]>> = Object.freeze({
  film: ["pipeline", "scenes", "shots"], scene: ["pipeline", "shots"], shot: ["pipeline"],
});
/** Which level each key of a pipeline.yaml is of, where a level declares it. */
const governs = (level: FilmLevel, key: ControlKey): FilmLevel => (key === "pipeline" ? level : key === "scenes" ? "scene" : "shot");

/** A unit's level: each has a journal, and runs a pipeline. */
type Level = FilmLevel | "episode";
/** A level whose pipeline.yaml says something of a unit. */
type Declares = Level | "series" | "channel";

interface Unit { level: Level; /** Its folder, and those of the levels it is in, nearest first. */ chain: string[]; name: string }

/** What a level's file says under a key. */
type Said =
  | { is: "nothing" }
  | { is: "named"; name: string }
  | { is: "inline"; id: string | null; value: unknown }
  | { is: "unread"; why: string; text?: string; /** The file is read, and the value is no pipeline's id: another in its place, or none, mends it. */ mends?: true };

/** What a unit's pipeline is, wherever it is declared. */
export type Declared = Exclude<Said, { is: "nothing" }> & { /** The level whose file says it; null, the default. */ from: Declares | null; file: string | null };

interface Folder { manifests: Map<string, PipelineDefinition | null>; unread: string[]; texts: [string, string][] }

/** One reading of the library: as it is, or as it would be. */
class Reading {
  private readonly texts = new Map<string, ReturnType<LibraryView["read"]>>();
  private readonly settings = new Map<string, ReturnType<LibraryView["settings"]>>();
  private readonly folders = new Map<string, Folder>();
  private readonly told = new Map<string, string | null>();

  constructor(private readonly root: string, private readonly view: LibraryView) {}

  /** Every unit of the library, those set aside with them (a name that begins with `_` or a dot): one is a unit again once its folder has its name back. */
  units(): Map<string, Unit[]> {
    const found = new Map<string, Unit[]>();
    const add = (level: Level, chain: string[]): void => {
      const at = this.view.folder(chain[0]!);
      if (at !== null) found.set(at, [...(found.get(at) ?? []), { level, chain, name: this.nameOf(chain[0]!) }]);
    };
    for (const film of this.within(this.root)) {
      if (this.view.read(path.join(film, FILM_MANIFEST)) === "absent") {
        for (const series of this.within(path.join(film, SERIES))) {
          for (const episode of this.within(path.join(series, EPISODES))) add("episode", [episode, series, film]);
        }
        continue;
      }
      add("film", [film]);
      for (const scene of this.within(path.join(film, SCENES))) {
        add("scene", [scene, film]);
        for (const shot of this.within(path.join(scene, SHOTS))) add("shot", [shot, scene, film]);
      }
    }
    return found;
  }

  /** Where a level's folder really is, links followed; null where none is. */
  isAt(folder: string): string | null {
    return this.view.folder(folder);
  }

  /** The folders in one, links to a folder with them. */
  private within(folder: string): string[] {
    const listed = this.view.list(folder);
    if (typeof listed === "string") return [];
    return [...listed].filter(([, kind]) => kind === "folder" || kind === "link").map(([name]) => path.join(folder, name));
  }

  /** A unit as a person names it: by its folders in the library, without the containers. */
  private nameOf(place: string): string {
    return path.relative(this.root, place).split(path.sep).filter((_, i) => i % 2 === 0 || i === 0).join("/");
  }

  isUnitAway(at: string): boolean {
    return isUnitAway(this.root, at);
  }

  inLibrary(file: string): string {
    return path.relative(this.root, file).split(path.sep).join("/");
  }

  said(folder: string, key: ControlKey): Said {
    const file = path.join(folder, DECLARES);
    if (!this.texts.has(file)) this.texts.set(file, this.view.read(file));
    const read = this.texts.get(file)!;
    if (read === "absent") return { is: "nothing" };
    if (read === "unread") return { is: "unread", why: "is there and cannot be read" };
    return saidUnder(read.text, key);
  }

  /** What declares a unit's pipeline: its own file, else the nearest above it. */
  declared(level: Level, chain: readonly string[]): Declared {
    const keys: [ControlKey, Declares][] = level === "episode" ? [["pipeline", "episode"], ["pipeline", "series"], ["pipeline", "channel"]] : level === "film" ? [["pipeline", "film"]] : level === "scene" ? [["pipeline", "scene"], ["scenes", "film"]] : [["pipeline", "shot"], ["shots", "scene"], ["shots", "film"]];
    for (const [i, [key, from]] of keys.entries()) {
      const said = this.said(chain[i]!, key);
      if (said.is !== "nothing") return { ...said, from, file: this.inLibrary(path.join(chain[i]!, DECLARES)) };
    }
    return { is: "named", name: level === "episode" ? DEFAULT_EPISODE_PIPELINE : DEFAULT_FILM_PIPELINES[level], from: null, file: null };
  }

  /** Whose reading of an episode's layout sheet counts, by the settings of these levels, nearest first, and the one that says it; null where none does. */
  sheetBy(levels: readonly string[]): { approval: "review" | "auto"; from: string | null; why: string | null } {
    return sheetApprovalOfFiles(levels.map((at) => path.join(at, SETTINGS)), loadYaml, (file) => {
      if (!this.settings.has(file)) this.settings.set(file, this.view.settings(file));
      const read = this.settings.get(file)!;
      if (typeof read !== "string") return read.text;
      // What is not known is taken as the least that a person is asked.
      if (read === "unknown") return "sheet: { approval: auto }";
      throw Object.assign(new Error(read), { code: read === "absent" ? "ENOENT" : "EIO" });
    });
  }

  /** The same of a unit: an episode's series and channel say it, and no film has a layout sheet. */
  sheetOf({ level, chain }: Pick<Unit, "level" | "chain">): "review" | "auto" | null {
    return level === "episode" ? this.sheetBy(chain.slice(1)).approval : null;
  }

  /** The manifests of a `pipelines/` folder, as the loader reads them (fs-loader.ts). */
  private manifestsIn(folder: string): Folder {
    const known = this.folders.get(folder);
    if (known) return known;
    const found: Folder = { manifests: new Map(), unread: [], texts: [] };
    const walk = (at: string): void => {
      const listed = this.view.list(at);
      if (listed === "absent") return;
      if (listed === "unread") return void found.unread.push(at);
      for (const [name, kind] of listed) {
        if (name.startsWith(".")) continue;
        const file = path.join(at, name);
        const named = name.endsWith(".yaml") || name.endsWith(".yml");
        if (named && kind !== "file") found.unread.push(file);
        if (named && kind === "file") {
          const read = this.view.read(file);
          const manifest = typeof read === "string" ? { unread: [] } : manifestIn(read.text);
          if (manifest === null) continue;
          found.texts.push([this.inLibrary(file), typeof read === "string" ? read : read.text]);
          if ("unread" in manifest) found.unread.push(file);
          // Two of one id in a folder: which is read turns on the order the disk lists them in.
          else found.manifests.set(manifest.definition.name, found.manifests.has(manifest.definition.name) ? null : manifest.definition);
        } else if (kind === "folder" && name !== "node_modules") walk(file);
      }
    };
    walk(folder);
    this.folders.set(folder, found);
    return found;
  }

  /** The `pipelines/` folders a unit reads, from the library's to its scene's, or its series'. */
  private foldersOf({ level, chain }: Pick<Unit, "level" | "chain">): Folder[] {
    const above = level === "shot" || level === "episode" ? [chain[2]!, chain[1]!] : level === "scene" ? [chain[1]!, chain[0]!] : [chain[0]!];
    return [this.root, ...above].map((at) => this.manifestsIn(path.join(at, LIBRARY_PIPELINES_FOLDER)));
  }

  /** The manifests a unit would read, and that cannot be read. */
  unreadOf(unit: Pick<Unit, "level" | "chain">): string[] {
    return this.foldersOf(unit).flatMap((folder) => folder.unread).map((file) => `"${this.inLibrary(file)}" is there and cannot be read as a pipeline`);
  }

  /** The stages of a pipeline as a unit reads it, or why they are not known. `past`: by the manifests that can be read, as a run goes past the rest. `own`: the first it extends is the library's. */
  stagesOf(unit: Pick<Unit, "level" | "chain">, name: string, { past = false } = {}): { stages: StageDefinition[]; chain: string[]; own: boolean } | { why: string; twice?: true } {
    const folders = this.foldersOf(unit);
    const [unread] = past ? [] : this.unreadOf(unit);
    if (unread !== undefined) return { why: unread };
    const engine = enginesManifests();
    let twice: string | undefined;
    try {
      const { stages, inheritanceChain } = resolveFrom((id) => {
        for (const { manifests } of [...folders].reverse()) {
          const found = manifests.get(id);
          if (found === null) twice = id;
          if (found !== undefined) return found;
        }
        return engine.get(id) ?? null;
      }, name);
      return { stages: stages.map(({ definition }) => definition), chain: inheritanceChain, own: folders.some(({ manifests }) => manifests.has(inheritanceChain[0]!)) };
    } catch (error) {
      if (!(error instanceof PipelineResolutionError)) throw error;
      return twice !== undefined ? { why: `two manifests of one folder say "${twice}"`, twice: true } : { why: `there is no pipeline ${called(name)} that this unit can run` };
    }
  }

  /** What is said in a folder that is no level's, for a unit kept in it: its declaration and its manifests, as one text. */
  signAt(folder: string): string {
    const { texts, unread } = this.manifestsIn(path.join(folder, LIBRARY_PIPELINES_FOLDER));
    return canonicalJson({ says: CONTROL_KEYS.film.map((key) => this.said(folder, key)), texts, unread });
  }

  /**
   * Why what a unit is asked cannot be told, or null when it can. Told once of
   * the units that run one pipeline out of the same folders, as a scene's shots do.
   */
  untold(unit: Pick<Unit, "level" | "chain">): string | null {
    const declared = this.declared(unit.level, unit.chain);
    if (declared.is !== "named") return unknownIn(declared);
    const key = canonicalJson([declared.name, unit.chain[unit.level === "shot" ? 1 : 0]!]);
    if (!this.told.has(key)) {
      const found = this.stagesOf(unit, declared.name);
      this.told.set(key, "why" in found ? found.why : null);
    }
    return this.told.get(key)!;
  }

  /** Whether a person is asked at some stage of a unit, or for its layout sheet; also where it cannot be told. */
  asks(unit: Pick<Unit, "level" | "chain">): boolean {
    if (this.untold(unit) !== null || this.sheetOf(unit) === "review") return true;
    const found = this.stagesOf(unit, (this.declared(unit.level, unit.chain) as { name: string }).name);
    return "why" in found || asksPerson(found.stages);
  }

  /** All that says what a unit is asked, as one text: the same twice, it is asked the same. */
  signOf(unit: Unit): string {
    return canonicalJson({ declared: this.declared(unit.level, unit.chain), folders: this.foldersOf(unit).map(({ texts, unread }) => ({ texts, unread: unread.map((file) => this.inLibrary(file)) })) });
  }
}

const called = (name: string): string => (nameable(name) ? `"${name}"` : "of the name given");

/** What the text of a pipeline.yaml says under a key, as the runtime reads it (declared.ts), with what is no name kept as it is. */
function saidUnder(text: string, key: ControlKey): Said {
  if (text.split("\n").every((line) => line.trim() === "" || line.trim().startsWith("#"))) return { is: "nothing" };
  let doc: unknown;
  try {
    doc = loadYaml(text);
  } catch {
    return { is: "unread", why: "does not parse", text };
  }
  if (doc === null || doc === undefined) return { is: "nothing" };
  if (typeof doc !== "object" || Array.isArray(doc)) return { is: "unread", why: "is not a mapping", text };
  const value = (doc as Record<string, unknown>)[key];
  if (value === undefined || value === null) return { is: "nothing" };
  if (typeof value === "object" && !Array.isArray(value)) {
    const { id } = value as { id?: unknown };
    return { is: "inline", id: typeof id === "string" && isPipelineId(id) ? id : null, value };
  }
  return typeof value === "string" && isPipelineId(value) ? { is: "named", name: value } : { is: "unread", why: `declares under "${key}" what is not a pipeline's id`, text: canonicalJson(value), mends: true };
}

const engines = new Map<string, Map<string, PipelineDefinition>>();
/** The engine's own manifests: they do not change while it runs. */
function enginesManifests(): Map<string, PipelineDefinition> {
  const folder = enginesPipelines();
  if (folder === undefined) return new Map();
  const known = engines.get(folder);
  if (known) return known;
  const view = new LibraryView((file) => file);
  const found = new Map<string, PipelineDefinition>();
  const listed = view.list(folder);
  for (const [name, kind] of typeof listed === "string" ? [] : listed) {
    if (kind !== "file" || !/\.ya?ml$/.test(name)) continue;
    const read = view.read(path.join(folder, name));
    const manifest = typeof read === "string" ? null : manifestIn(read.text);
    if (manifest && "definition" in manifest) found.set(manifest.definition.name, manifest.definition);
  }
  engines.set(folder, found);
  return found;
}

/**
 * Whether anything of a unit was claimed, done, asked a review of or decided on,
 * as its journal says it, whatever came of it. One that cannot be read, or says
 * nothing of it as far as it is read, may say so; one that took the place of
 * another, set aside, was (ADR-0142). `unitDir`: where the unit is
 * on the disk now.
 */
export const isUnderWay = (unitDir: string): boolean => begunIn(unitDir) !== false;

/** The same, with `unread` where its journal cannot be read. */
function begunIn(unitDir: string): boolean | "unread" {
  return readIn(unitDir, (line) => {
    try {
      const type = (JSON.parse(line) as { type?: unknown } | null)?.type;
      return typeof type !== "string" || /^(stage-|approval-|attempt-recorded$|take-selected$|journal-set-aside$)/.test(type);
    } catch {
      return true;
    }
  });
}

/** Whether a line of a unit's journal answers `says`, the first that does ending the reading; true where the journal cannot be read, or goes on past what is read of one. */
const saysIn = (unitDir: string, says: (line: string) => boolean): boolean => readIn(unitDir, says) !== false;
function readIn(unitDir: string, says: (line: string) => boolean): boolean | "unread" {
  try {
    return someLineSync(path.join(unitDir, JOURNAL_RELATIVE_PATH), (line) => line.trim() !== "" && says(line), { maxBytes: JOURNAL_LONGEST });
  } catch (error) {
    // A link to one that is away is no absence: what it says is not known.
    const isAway = [path.dirname(JOURNAL_RELATIVE_PATH), JOURNAL_RELATIVE_PATH].some((at) => isLink(path.join(unitDir, at)));
    return (error as NodeJS.ErrnoException).code !== "ENOENT" || isAway ? "unread" : false;
  }
}

const isLink = (at: string): boolean => lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
/** Whether a link stands where a unit would, or what holds units, by its place in its project, and leads to nothing that can be looked at: which that is cannot be told. */
function isUnitAway(root: string, at: string): boolean {
  const [, outer, , inner, ...rest] = path.relative(root, at).split(path.sep).map(guardedName);
  const holds = Object.values(CONTAINERS).some((of) => of[0] === outer && (inner === undefined || of[1] === inner));
  // `<project>/<outer>`, `<outer>/<name>`, `<name>/<inner>`, `<inner>/<name>`.
  if (!holds || rest.length > 1 || !isLink(at)) return false;
  try {
    return statSync(at, { throwIfNoEntry: false }) === undefined;
  } catch {
    return true;
  }
}

/** How many folders are looked in for work under way, where a folder is no level's. */
const MOST_LOOKED = 5_000;
/** Whether anything is under way in a folder, or in one under it; more than are looked in may be. */
function holdsUnderWay(dir: string): boolean {
  const left = [dir];
  for (let looked = 0; left.length > 0; looked += 1) {
    if (looked >= MOST_LOOKED) return true;
    const at = left.pop()!;
    if (isUnderWay(at)) return true;
    try {
      for (const entry of readdirSync(at, { withFileTypes: true })) if (entry.isDirectory()) left.push(path.join(at, entry.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

/** Whether the journal of the unit set aside at `dir` says it was the one now at `place`, or may: one that cannot be read may say any. */
function wasAt(root: string, dir: string, place: string): boolean {
  const [channel, , series = SELF, , episode = SELF] = path.relative(root, place).split(path.sep);
  return saysIn(dir, (line) => {
    try {
      const of = (JSON.parse(line) as { episodeRef?: Partial<Ref> } | null)?.episodeRef;
      return of?.channel === channel && of?.series === series && of?.episode === episode;
    } catch {
      return false;
    }
  });
}

/** Why what a unit runs, or would run, is not known; null when it is a pipeline's name. */
const unknownIn = (declared: Declared): string | null =>
  (declared.is === "named" ? null : declared.is === "inline" ? `${declared.file} defines a pipeline in its own text` : `${declared.file} ${declared.why}`);

const cannotTell = (why: string): string => `what it asks a person cannot be told, since ${why}`;

/** Why it cannot be shown that a unit is asked as much, or that it is asked less; null when it is asked as much. */
function lessOf(now: { reading: Reading; unit: Unit }, then: { reading: Reading; unit: Unit }): string | null {
  // What it is asked now first: `GET control` says the same of it, before any change (`unjudged`).
  const why = now.reading.untold(now.unit) ?? then.reading.untold(then.unit);
  if (why !== null) return cannotTell(why);
  const [isNamed, wouldNamed] = [now.reading.declared(now.unit.level, now.unit.chain), then.reading.declared(then.unit.level, then.unit.chain)] as { name: string }[] as [{ name: string }, { name: string }];
  const [before, after] = [now.reading.stagesOf(now.unit, isNamed.name), then.reading.stagesOf(then.unit, wouldNamed.name)];
  const less = asksLess((before as { stages: StageDefinition[] }).stages, (after as { stages: StageDefinition[] }).stages);
  if (less === null) return null;
  return isNamed.name === wouldNamed.name ? `the pipeline it runs, "${wouldNamed.name}", then ${less}` : `it runs "${isNamed.name}", and "${wouldNamed.name}" ${less}`;
}

/** Why an episode's layout sheet would have a person asked less: the agent's own reading would count where a person's does. */
const sheetLess = (was: "review" | "auto" | null, would: "review" | "auto" | null): string | null =>
  (was === "review" && would === "auto" ? "a person reviews its layout sheet, and the agent's own reading would then count (sheet.approval: auto)" : null);

/** What the two readings make of a unit: null where it is asked as much. */
function lessAsked(now: { reading: Reading; unit: Unit }, then: { reading: Reading; unit: Unit }): string | null {
  const same = now.reading.signOf(now.unit) === then.reading.signOf(then.unit);
  return (same ? null : lessOf(now, then)) ?? sheetLess(now.reading.sheetOf(now.unit), then.reading.sheetOf(then.unit));
}

/** The folder that a file which says who decides is of: a level's, or any other a unit may be kept in; null for a file that says nothing of it. */
function saidFor(file: string): string | null {
  if ([DECLARES, SETTINGS].includes(guardedName(path.basename(file)))) return path.dirname(file);
  const names = file.split(path.sep);
  const at = names.lastIndexOf(LIBRARY_PIPELINES_FOLDER);
  return at < 0 ? null : names.slice(0, at).join(path.sep);
}

/** A unit that a change has a person asked less of, and why. `held`: it is moved or taken away itself, or what makes it one is (`record`). `aside`: where it is one set aside that is under way, and had its name, or may have had it: `unread`, its journal cannot be read. */
export interface AskedLess { unit: string; why: string; aside?: { unit: string; unread: boolean }; held?: { record: boolean; unread: boolean } }

/**
 * The first unit under way that `op` takes away, or moves, and that asks a
 * person at some stage (ADR-0141): in the folder that goes, the folder itself,
 * of whose record alone it is, or read through a link that goes. One that is
 * kept where no level is asks, as what it asks there cannot be told.
 */
function heldBy({ taken }: { taken: string }, key: (file: string) => string, now: Reading, then: Reading, before: Map<string, Unit[]>, begun: (folder: string) => boolean | "unread"): AskedLess | null {
  const places = new Map([...before].map(([folder, units]) => [key(folder), units]));
  const record = isUnitRecord(taken);
  const held = (folder: string, units: Unit[] | undefined): AskedLess | null => {
    const asking = units === undefined ? { name: now.inLibrary(folder) } : units.find((unit) => now.asks(unit));
    const is = asking !== undefined && begun(folder);
    return is === false ? null : { unit: asking!.name, why: "a person is asked", held: { record, unread: is === "unread" } };
  };
  const unknown = (at: string): AskedLess => ({ unit: now.inLibrary(at), why: "it cannot be looked at", held: { record: false, unread: true } });
  if (record) return held(path.dirname(taken), places.get(key(path.dirname(taken))));
  if (now.isUnitAway(taken)) return unknown(taken);
  // What a link leads to stays, and is asked of below.
  const left = lstatSync(taken, { throwIfNoEntry: false })?.isDirectory() ? [taken] : [];
  while (left.length > 0) {
    const at = left.pop()!;
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return unknown(at);
    }
    const found = entries.some(({ name }) => guardedName(name) === path.dirname(JOURNAL_RELATIVE_PATH)) ? held(at, places.get(key(at))) : null;
    if (found !== null) return found;
    for (const entry of entries) {
      if (entry.isDirectory()) left.push(path.join(at, entry.name));
      else if (entry.isSymbolicLink() && now.isUnitAway(path.join(at, entry.name))) return unknown(path.join(at, entry.name));
    }
  }
  // Read by a name that a link gives it: that name goes, or leads elsewhere.
  for (const [folder, units] of before) {
    const gone = units.filter(({ chain }) => key(chain[0]!) !== key(folder) && then.isAt(chain[0]!) !== folder);
    const found = gone.length > 0 ? held(folder, gone) : null;
    if (found !== null) return found;
  }
  return null;
}

/**
 * The first unit that is under way and that `change` would have a
 * person asked less of, or not be shown to have asked as much of, with why; null
 * when there is none. `root`, the library where it really is; `key`, a path as
 * its disk compares it.
 */
export function whoIsAskedLess(root: string, key: (file: string) => string, change: LibraryChange): AskedLess | null {
  const now = new Reading(root, new LibraryView(key));
  const then = new Reading(root, new LibraryView(key, change));
  const [before, after] = [now.units(), then.units()];
  // A journal is read once for a change, whoever asks of it.
  const told = new Map<string, boolean | "unread">();
  const begun = (folder: string): boolean | "unread" => {
    if (!told.has(folder)) told.set(folder, begunIn(folder));
    return told.get(folder)!;
  };
  const underWay = (folder: string): boolean => begun(folder) !== false;
  const aside = [...before].flatMap(([folder, places]) => places.filter(({ chain }) => /^[._]/.test(path.basename(chain[0]!))).map((unit) => ({ folder, unit })));
  // Those set aside, under way, whose name the unit in `itself` has now, or may have: that one is held to what each was asked.
  const setAside = function* (itself: string, { chain }: Unit): Generator<{ one: Unit; folder: string }> {
    for (const { folder, unit } of aside) {
      const at = unit.chain[0]!;
      if (folder !== itself && path.dirname(at) === path.dirname(chain[0]!) && at !== chain[0] && underWay(folder) && wasAt(root, folder, chain[0]!)) yield { one: unit, folder };
    }
  };
  const beside = (unit: Unit, why: string, { one, folder }: { one: Unit; folder: string }): AskedLess => ({ unit: unit.name, why, aside: { unit: one.name, unread: saysIn(folder, () => false) } });
  for (const [folder, places] of after) {
    const were = before.get(folder);
    for (const unit of places) {
      // It comes from where no unit is: what it was asked there is not known.
      if (!were && underWay(folder)) return { unit: unit.name, why: "it is under way, and what it was asked is not known where it comes from" };
      const kept = were?.find(({ chain }) => chain[0] === unit.chain[0]);
      if (!kept) {
        // New under this name, whatever it was under another.
        for (const held of setAside(folder, unit)) {
          const less = lessAsked({ reading: now, unit: held.one }, { reading: then, unit });
          if (less !== null) return beside(unit, less, held);
        }
        if (!were) continue;
      }
      // Where it has more names than one, by the one it keeps.
      const was = kept ?? were![0]!;
      const why = was.level !== unit.level ? `it was a ${was.level}, and would be a ${unit.level}` : lessAsked({ reading: now, unit: was }, { reading: then, unit });
      if (why === null) continue;
      if (underWay(folder)) return { unit: unit.name, why };
      for (const held of setAside(folder, unit)) return beside(unit, why, held);
    }
  }
  // What is said in a folder that is no level's, where a unit under way is kept: it would say it when it is brought back.
  const chains = new Set([...after.values()].flatMap((places) => places.flatMap(({ chain }) => chain)));
  const levels = new Set([...chains].flatMap((at) => [at, then.isAt(at)].flatMap((one) => (one === null ? [] : key(one)))));
  const places = [...(change.writes ?? []).map(({ real }) => real), ...(change.op ? [change.op.taken, change.op.put] : [])];
  for (const folder of new Set(places.flatMap((place) => (place === null ? [] : saidFor(place) ?? [])))) {
    if (path.relative(root, folder).split(path.sep).length < 2 || levels.has(key(folder))) continue;
    const sheet = (reading: Reading): string | null => (({ approval, from }) => (from === null ? null : approval))(reading.sheetBy([folder]));
    // It may be a series: what has a person review the sheet stays, and nothing new says that none does.
    const sheetAsMuch = sheet(now) === sheet(then) || sheet(then) === "review";
    if (now.signAt(folder) === then.signAt(folder) && sheetAsMuch) continue;
    if (holdsUnderWay(folder)) return { unit: now.inLibrary(folder), why: "it is kept there and is no unit now, and what it is asked when it is one again cannot be told" };
  }
  return change.op ? heldBy(change.op, key, now, then, before, begun) : null;
}

// Said where it is loaded: @studio/runtime, which the gateway's routes and `vpr` go by, and @studio/agent, whose tools do (run-context.ts).
decidesBy(whoIsAskedLess);

// ── Who reviews a layout sheet ──────────────────────────────────────────────

/** Whose reading of the layout sheet counts in a series' episodes, or a channel's, and who says it (ADR-0140). */
export interface SheetApprovalReading {
  level: "channel" | "series";
  approval: "review" | "auto";
  /** The level whose settings.yaml says it, or that none does. */
  from: "series" | "channel" | "default";
  /** That file, from the library's top; null for the default. */
  file: string | null;
  /** `said`: by a file; `default`: by none; `unreadable`: a file is there that cannot be taken at its word, and a person reviews: `problem` says why. */
  state: "said" | "default" | "unreadable";
  problem: string | null;
  /** What this level's own file says; null for nothing that can be taken at its word. */
  declared: "review" | "auto" | null;
  /** What was read, as one value to send back with a change made on it. */
  revision: string;
}

export function sheetApprovalIn(libraryRoot: string, ref: { channel: string; series?: string | undefined }): SheetApprovalReading {
  const root = realRoot(libraryRoot);
  const reading = new Reading(root, new LibraryView((file) => file));
  const channel = path.join(root, ref.channel);
  const own = ref.series === undefined ? channel : path.join(channel, SERIES, ref.series);
  const level = ref.series === undefined ? "channel" : "series";
  const { approval, from, why } = reading.sheetBy(level === "series" ? [own, channel] : [own]);
  const said = reading.sheetBy([own]);
  const file = from === null ? null : reading.inLibrary(from);
  const values = {
    level, approval, from: from === null ? "default" : path.dirname(from) === channel ? "channel" : "series", file,
    state: why !== null ? "unreadable" : from === null ? "default" : "said", problem: why === null ? null : `${file} ${why}`,
    declared: said.from === null || said.why !== null ? null : said.approval,
  } as const;
  return { ...values, revision: createHash("sha256").update(canonicalJson(values)).digest("hex") };
}

/** Why the agent may not have its own reading count, where a person reviews and an episode is under way. */
export const SHEET_IS_A_PERSONS = "work is under way here, and a person reviews the layout sheet: to have the agent's own reading count is a person's to choose (ADR-0140)";
/** Whether the agent may have its own reading count in what `said` was read of, and why not: of a channel, by the episodes whose series says nothing of its own. Every journal is read while none says that work is under way. */
export function agentMayReadSheet(libraryRoot: string, ref: { channel: string; series?: string | undefined }, said: Pick<SheetApprovalReading, "approval">): { auto: boolean; why: string | null } {
  if (said.approval === "auto") return { auto: true, why: null };
  const root = realRoot(libraryRoot);
  const reading = new Reading(root, new LibraryView((file) => file));
  const channel = path.join(root, ref.channel);
  const own = ref.series === undefined ? channel : path.join(channel, SERIES, ref.series);
  for (const [folder, units] of reading.units()) {
    const reached = units.some(({ level, chain }) => level === "episode" && chain.includes(own) && (ref.series !== undefined || reading.sheetBy([chain[1]!]).from === null));
    if (reached && isUnderWay(folder)) return { auto: false, why: SHEET_IS_A_PERSONS };
  }
  return { auto: true, why: null };
}

// ── A pipeline named for one call ───────────────────────────────────────────

interface Ref { channel: string; series: string; episode: string }

/**
 * Why the agent may not have a unit run, for one call, by the pipeline `named`:
 * it is not the unit's own, and is not shown to ask a person as much. Null when
 * it may. A person may name any.
 */
export function whyNotNamed(libraryRoot: string, ref: Ref, named: string): string | null {
  const own = pipelineSurelyOf(libraryRoot, ref).name;
  if (own === named) return null;
  const root = realRoot(libraryRoot);
  const reading = new Reading(root, new LibraryView((file) => file));
  // An episode of a series reads the folders of its channel and its series, as a shot does those of its film and its scene.
  const unit = unitAt(root, ref);
  const [is, would] = own === null ? [{ why: "what the library declares for it cannot be read" }, null] : [reading.stagesOf(unit, own), reading.stagesOf(unit, named)];
  const why = "why" in is ? is.why : would !== null && "why" in would ? would.why : null;
  const less = why !== null ? cannotTell(why)
    : asksLess((is as { stages: StageDefinition[] }).stages, (would as { stages: StageDefinition[] }).stages);
  if (less === null) return null;
  return `${unitName(ref)} runs ${own === null ? "another pipeline" : `"${own}"`}, and ${called(named)} is not shown to ask a person as much: ${why !== null ? less : `it ${less}`} (ADR-0136). ` +
    "Leave the pipeline out to run it by its own; a person may name another. Nothing was done";
}

const unitName = ({ channel, series, episode }: Ref): string => [channel, series, episode].filter((one, i) => i === 0 || one !== SELF).join("/");

const realRoot = (libraryRoot: string): string => {
  try {
    return realpathSync(path.resolve(libraryRoot));
  } catch {
    return path.resolve(libraryRoot);
  }
};

/** A unit by its names, as the readings take one. */
function unitAt(root: string, ref: Ref): Unit {
  const level = unitLevel(root, ref) as Level;
  const project = path.join(root, ref.channel);
  const [outer, inner] = CONTAINERS[level === "episode" ? "channel" : "film"] as [string, string];
  const series = path.join(project, outer, ref.series);
  const name = unitName(ref);
  if (level === "film") return { level, chain: [project], name };
  if (level === "scene") return { level, chain: [series, project], name };
  return { level, chain: [path.join(series, inner, ref.episode), series, project], name };
}

// ── What the control's route answers ────────────────────────────────────────

/** One value of a unit's control: what is run where it is of, who says so, and whether anything of it is under way. */
export interface ControlValue {
  /** The pipeline's id; null when it cannot be told. */
  pipeline: string | null;
  /** The level whose pipeline.yaml says it, or that nothing does. */
  from: FilmLevel | "default";
  /** That file, from the library's top; null for the default. */
  file: string | null;
  /** `named`: by its id. `inline`: the file defines a pipeline in its own text. `unreadable`: it cannot be told what it says; `problem` says why. */
  state: "named" | "inline" | "unreadable";
  problem?: string;
  /** Whether anything was claimed, done, asked or decided in what this value is of. */
  underWay: boolean;
  /**
   * The first unit of what this value is of that is under way and whose asking
   * cannot be told, with why: until that is put right the agent is refused every
   * change of the value, in these words. Null when there is none.
   */
  unjudged: { unit: string; why: string } | null;
}

export interface ControlReading {
  level: FilmLevel;
  values: Partial<Record<ControlKey, ControlValue>>;
  /** What the unit's own file says under each key. */
  own: Partial<Record<ControlKey, Said>>;
  /** What was read, as one value to send back with a change made on it. */
  revision: string;
  /** The manifests that the unit, or one under it, would read and that cannot be read, each a sentence: what they define is not found. */
  warnings: string[];
}

/** What a unit's control is: the pipeline in force for it and for the levels under it, and who says each. */
export function controlOf(libraryRoot: string, ref: Ref): ControlReading {
  const root = realRoot(libraryRoot);
  const reading = new Reading(root, new LibraryView((file) => file));
  const { level, chain } = unitAt(root, ref) as { level: FilmLevel; chain: string[] };
  const under = [...reading.units()].flatMap(([folder, units]) => units.filter((unit) => unit.chain.includes(chain[0]!)).map((unit) => ({ folder, unit })));
  const values: ControlReading["values"] = {};
  const own: ControlReading["own"] = {};
  for (const key of CONTROL_KEYS[level]) {
    own[key] = reading.said(chain[0]!, key);
    const of = governs(level, key);
    // What a unit below that declares nothing nearer would be told.
    const declared = key === "pipeline" ? reading.declared(level, chain) : belowBy(reading, level, chain, key);
    const governed = key === "pipeline" ? under.filter(({ unit }) => unit.chain[0] === chain[0])
      : under.filter(({ unit }) => unit.level === of && !unit.chain.slice(0, unit.chain.indexOf(chain[0]!)).some((at, i) => reading.said(at, i === 0 ? "pipeline" : key).is !== "nothing"));
    // Whether it can be told is asked first: a journal is then read only of a unit where it cannot.
    const untold = governed.find(({ folder, unit }) => reading.untold(unit) !== null && isUnderWay(folder))?.unit;
    values[key] = {
      ...valueOf(declared), underWay: governed.some(({ folder }) => isUnderWay(folder)),
      unjudged: untold === undefined ? null : { unit: untold.name, why: cannotTell(reading.untold(untold)!) },
    };
  }
  const read = Object.fromEntries(Object.entries(values).map(([key, { underWay: _underWay, unjudged: _unjudged, ...value }]) => [key, { ...value, said: own[key as ControlKey] }]));
  const warnings = [...new Set([{ level, chain }, ...under.map(({ unit }) => unit)].flatMap((unit) => reading.unreadOf(unit)))].map((what) => `${what}: what it defines is not found, and the rest is read without it`);
  return { level, values, own, revision: createHash("sha256").update(canonicalJson(read)).digest("hex"), warnings };
}

/** What a level says, or one above it, of the levels under it by `key`. */
function belowBy(reading: Reading, level: FilmLevel, chain: readonly string[], key: "scenes" | "shots"): Declared {
  for (const [i, at] of chain.entries()) {
    const said = reading.said(at, key);
    if (said.is !== "nothing") return { ...said, from: i === 0 ? level : "film", file: reading.inLibrary(path.join(at, DECLARES)) };
  }
  return { is: "named", name: DEFAULT_FILM_PIPELINES[key === "scenes" ? "scene" : "shot"], from: null, file: null };
}

function valueOf(declared: Declared): Omit<ControlValue, "underWay" | "unjudged"> {
  const { from, file } = declared;
  const by = { from: (from ?? "default") as FilmLevel | "default", file };
  if (declared.is === "named") return { pipeline: declared.name, ...by, state: "named" };
  if (declared.is === "inline") return { pipeline: declared.id, ...by, state: "inline" };
  return { pipeline: null, ...by, state: "unreadable", problem: `${file} ${declared.why}` };
}

/**
 * Why a level cannot be told to run the pipeline `name`: there is none that
 * what the value is of can run, or it is of another level. Null when it can.
 * One kept for a scene is there for that scene's shots. A manifest that cannot
 * be read is gone past, as a run does; `controlOf` says it. Which level a
 * pipeline is of is told by the engine's own that it extends; one of the
 * library's that extends none, whatever its id, says nothing of it, and is taken
 * at its word.
 */
export function whyNotOfLevel(libraryRoot: string, ref: Ref, key: ControlKey, name: string): string | null {
  const root = realRoot(libraryRoot);
  const reading = new Reading(root, new LibraryView((file) => file));
  const { level, chain } = unitAt(root, ref) as { level: FilmLevel; chain: string[] };
  const under = key === "pipeline" ? [] : [...reading.units().values()].flat().filter((unit) => unit.level === "scene" && unit.chain.includes(chain[0]!));
  const of = governs(level, key);
  let none: string | null = null;
  let another: string | null = null;
  for (const unit of [{ level, chain }, ...under]) {
    const found = reading.stagesOf(unit, name, { past: true });
    if ("why" in found) {
      if (found.twice) return null;
      none ??= found.why;
      continue;
    }
    const first = found.chain[0]!;
    const is = (Object.entries(DEFAULT_FILM_PIPELINES) as [FilmLevel, string][]).find(([, id]) => id === first)?.[0];
    if (found.own || is === of) return null;
    another ??= `"${name}" is a pipeline of ${is === undefined ? "an episode of a series" : `a ${is}`}, not of a ${of}`;
  }
  return another ?? none;
}
