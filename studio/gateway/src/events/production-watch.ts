// ---------------------------------------------------------------------------
// What changed in a production, read from the files that changed
// ---------------------------------------------------------------------------
// The browser shows a cut and a pipeline that the agent, the CLI and a person
// with a text editor all write, from other processes. Only this gateway's own
// routes used to say so on the event stream: an edit the agent made with
// `pva_edit_cut` reached an open editor at its next poll, and a stage that
// moved reached it never (#91: `pollForEpisode` had no caller).
//
// The library is the record, so the files say what happened whoever wrote
// them. The workspace watcher already reports each changed file; this turns
// two of those reports into the events the browser listens for:
//
//   <unit>/artifacts/cut.json     → `cut.changed`, with the revision it left
//                                   and the one it reached
//   <unit>/journal/events.jsonl   → the unit's stages are read again, and
//                                   the publisher says which moved
//   <unit>/episode-spec.json      → the same: a spec's change undoes the
//                                   decision made on it (ADR-0099)
//   <unit>/source/pins/<id>.json  → the same: the stages that read the source
//   <episode>/output/sections/…,  → the episode's sections are read again, when
//   and what they are made from     it has any rendered, and `sections.changed`
//                                   says those that are not as they were last
//                                   said (ADR-0117)
//
// A cut event this gateway already published for the same revision is not
// said twice: its routes name the revision they wrote.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CUT_TIMELINE_PATH } from "@studio/contracts/src/cut-timeline.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import {
  EPISODES_CONTAINER, EPISODE_SPEC_PATH, SCENES_CONTAINER, SELF, SERIES_CONTAINER, SHOTS_CONTAINER, episodePath, isLevelName, projectKind,
} from "@studio/contracts/src/layout.mjs";
import { CUT_LOCK_PATH, SECTION_RECORDS_DIR, SECTIONS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { PINS_DIR } from "@studio/contracts/src/source-pins.mjs";
import { readSections, type SectionState } from "@studio/episode";
import { CUT_RECORD_PATH, cutPath, filmUnit, readCut, revisionOf, sceneUnit, shotUnit, unitKey, type UnitRef } from "@studio/film";
import { createEvent, type EventBus, type EventChannel, type EventSubscriber, type GatewayEvent } from "./bus.js";
import type { EventPublisher } from "./publisher.js";

/** A unit's pin on a source, at the end of a path. */
const PIN = new RegExp(`/${PINS_DIR}/[^/]+\\.json$`);

const posix = (path: string): string => (sep === "/" ? path : path.split(sep).join("/"));

/** What of an episode its sections are drawn from, or are. */
const OF_SECTIONS = [`${SECTIONS_DIR}/`, `${SECTION_RECORDS_DIR}/`, "artifacts/", "assets/", `${PINS_DIR}/`, EPISODE_SPEC_PATH];
/** What of `artifacts/` is the cut's, which no section is drawn from: each edit writes all three. */
const OF_THE_CUT = new Set<string>([CUT_TIMELINE_PATH, CUT_RECORD_PATH, CUT_LOCK_PATH]);
/** How long after one is seen being made its episode is read again: whoever makes it may be killed, and no file says so. */
const STILL_RENDERING_MS = 30_000;

/** The film unit a library-relative folder is, or null when it is not one. */
function filmUnitAt(parts: string[]): UnitRef | null {
  const [film, scenes, scene, shots, shot, ...rest] = parts;
  if (!film) return null;
  if (scenes === undefined) return filmUnit(film);
  if (scenes !== SCENES_CONTAINER || !scene) return null;
  if (shots === undefined) return sceneUnit(film, scene);
  if (shots !== SHOTS_CONTAINER || !shot || rest.length > 0) return null;
  return shotUnit(film, scene, shot);
}

/** The production unit a library-relative folder is: a film's, or a series' episode; null where a name in it is no level's. */
export function unitAt(root: string, folder: string): UnitRef | null {
  const parts = posix(folder).split("/").filter(Boolean);
  const [project, container, series, episodes, episode, ...rest] = parts;
  if (!project || !parts.every(isLevelName)) return null;
  if (projectKind(root, project) === "film") return filmUnitAt(parts);
  if (container !== SERIES_CONTAINER || !series || episodes !== EPISODES_CONTAINER || !episode || rest.length > 0) return null;
  return { channel: project, series, episode };
}

/** The channel or the series itself that a library-relative folder is, as the journal of its own files names it: `<channel>/_/_`, `<channel>/<series>/_`. Null for any other folder. It is no unit (`unitAt`). */
export function levelItselfAt(root: string, folder: string): UnitRef | null {
  const parts = posix(folder).split("/").filter(Boolean);
  const [channel, container, series, ...rest] = parts;
  if (!channel || rest.length > 0 || !parts.every(isLevelName) || projectKind(root, channel) === "film") return null;
  if (container === undefined) return { channel, series: SELF, episode: SELF };
  return container === SERIES_CONTAINER && series ? { channel, series, episode: SELF } : null;
}

/** Every channel and series of the library that has a journal of its own files, in name order. */
export function levelsWithJournal(root: string): UnitRef[] {
  return folders(root).flatMap((project) => [project, ...folders(join(root, project, SERIES_CONTAINER)).map((series) => join(project, SERIES_CONTAINER, series))])
    .flatMap((folder) => {
      const ref = existsSync(join(root, folder, JOURNAL_RELATIVE_PATH)) ? levelItselfAt(root, folder) : null;
      return ref ? [ref] : [];
    });
}

/**
 * The production unit a library-relative path is in: the deepest folder of
 * it that is a unit, the path itself included. Null outside every unit (a
 * channel's or a series' own files, a film's footage is the film's).
 */
export function unitContaining(root: string, path: string): UnitRef | null {
  const parts = posix(path).split("/").filter(Boolean);
  for (let end = parts.length; end > 0; end -= 1) {
    try {
      const ref = unitAt(root, parts.slice(0, end).join("/"));
      if (ref) return ref;
    } catch { /* a project that cannot be read is no unit */ }
  }
  return null;
}

/** The folders directly inside a folder of the library, by name, in name order; none when it cannot be read. */
function folders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Every unit of the library that keeps a journal: what the publisher reads
 * once when the gateway starts (#236).
 */
export function unitsWithJournal(root: string): UnitRef[] {
  return unitsOf(root, (folder) => existsSync(join(folder, JOURNAL_RELATIVE_PATH)));
}

/**
 * Every unit of the library, or those whose folder `of` takes: each episode
 * of each channel's series, and each film, scene and shot. Read from the
 * folders, in name order.
 */
export function unitsOf(root: string, of: (folder: string) => boolean = () => true): UnitRef[] {
  const found: UnitRef[] = [];
  const keep = (folder: string[]) => {
    try {
      const ref = unitAt(root, folder.join("/"));
      if (ref && of(join(root, ...folder))) found.push(ref);
    } catch { /* a project that cannot be read has no unit to keep */ }
  };
  for (const project of folders(root)) {
    let film = false;
    try {
      film = projectKind(root, project) === "film";
    } catch { /* not a project */ }
    if (film) {
      keep([project]);
      for (const scene of folders(join(root, project, SCENES_CONTAINER))) {
        keep([project, SCENES_CONTAINER, scene]);
        for (const shot of folders(join(root, project, SCENES_CONTAINER, scene, SHOTS_CONTAINER))) {
          keep([project, SCENES_CONTAINER, scene, SHOTS_CONTAINER, shot]);
        }
      }
      continue;
    }
    for (const series of folders(join(root, project, SERIES_CONTAINER))) {
      for (const episode of folders(join(root, project, SERIES_CONTAINER, series, EPISODES_CONTAINER))) {
        keep([project, SERIES_CONTAINER, series, EPISODES_CONTAINER, episode]);
      }
    }
  }
  return found;
}

export interface ProductionWatchOptions {
  bus: EventBus;
  root: string;
  /** Reads a unit's stages again and publishes the ones that moved. */
  publisher?: Pick<EventPublisher, "pollForEpisode">;
  /** The pipeline a unit runs, when it is not the default one. */
  pipelineOf?: (ref: UnitRef) => Promise<string | undefined>;
}

export class ProductionWatch implements EventSubscriber {
  readonly channels: EventChannel[] = ["workspace", "pipeline"];
  private readonly revisions = new Map<string, number>();
  private alive = true;
  /** The sections of each episode as they were last said. */
  private readonly sections = new Map<string, Map<string, { state: SectionState; rendering: boolean }>>();
  /** The episodes whose sections are being read, and whether they are to be read again after. */
  private readonly reading = new Map<string, boolean>();
  private readonly later = new Map<string, NodeJS.Timeout>();

  constructor(private readonly options: ProductionWatchOptions) {}

  /** Listen to the bus. Returns the watch, so the server can stop it. */
  start(): this {
    this.options.bus.subscribe(this);
    return this;
  }

  close(): void {
    this.alive = false;
    for (const timer of this.later.values()) clearTimeout(timer);
    this.later.clear();
    this.options.bus.unsubscribe(this);
  }

  isAlive(): boolean {
    return this.alive;
  }

  send(event: GatewayEvent): void {
    if (event.channel === "pipeline") {
      // A cut event that names its revision: said already, not to be said again.
      if (event.type === "cut.changed" && typeof event.data.unit === "string" && typeof event.data.revision === "number") {
        this.revisions.set(event.data.unit, event.data.revision);
      }
      return;
    }
    if (event.type !== "file-changed" || typeof event.data.path !== "string") return;
    const path = posix(event.data.path);
    this.sectionsMoved(path);
    if (path.endsWith(`/${CUT_TIMELINE_PATH}`)) this.cutChanged(path.slice(0, -CUT_TIMELINE_PATH.length - 1));
    else if (path.endsWith(`/${posix(JOURNAL_RELATIVE_PATH)}`)) this.stagesMoved(path.slice(0, -posix(JOURNAL_RELATIVE_PATH).length - 1), JOURNAL_RELATIVE_PATH);
    else if (path.endsWith(`/${EPISODE_SPEC_PATH}`)) this.stagesMoved(path.slice(0, -EPISODE_SPEC_PATH.length - 1));
    else if (PIN.test(path)) this.stagesMoved(path.replace(PIN, ""));
  }

  private cutChanged(folder: string): void {
    const { root, bus } = this.options;
    try {
      const ref = unitAt(root, folder);
      if (!ref) return;
      if (cutPath(root, ref) !== join(root, ...folder.split("/"), ...CUT_TIMELINE_PATH.split("/"))) return;
      // The revision the cut's status says: none when it is not one a cut can
      // have (a fraction, below 1, a word), and then no event, whose schema
      // takes a whole number (#249).
      const revision = revisionOf(readCut(root, ref).cut);
      if (revision === 0) return;
      const key = unitKey(ref);
      const previous = this.revisions.get(key);
      if (previous === revision) return;
      bus.publish(createEvent("pipeline", "cut.changed", {
        unit: key, revision, ...(previous !== undefined ? { previousRevision: previous } : {}), by: "file",
      }, key));
    } catch { /* a cut that cannot be read says nothing; the editor shows why when it is opened */ }
  }

  /** Read an episode's sections again when `path` is one's, or what one is made from, and say those that changed. */
  private sectionsMoved(path: string): void {
    const { root } = this.options;
    let ref: UnitRef | null = null;
    let dir: string;
    try {
      ref = unitContaining(root, path);
      if (!ref || projectKind(root, ref.channel) === "film") return;
      dir = episodePath(root, ref.channel, ref.series, ref.episode);
    } catch {
      return;
    }
    const own = posix(relative(root, dir));
    const file = path.slice(own.length + 1);
    if (!path.startsWith(`${own}/`) || OF_THE_CUT.has(file) || !OF_SECTIONS.some((of) => file.startsWith(of))) return;
    this.readSectionsOf(ref, dir);
  }

  private readSectionsOf(ref: UnitRef, dir: string): void {
    const unit = unitKey(ref);
    // An episode none of whose sections was ever rendered has nothing to say, and is not compiled for it.
    if (!this.alive || (!this.sections.has(unit) && ![SECTIONS_DIR, SECTION_RECORDS_DIR].some((own) => existsSync(join(dir, ...own.split("/")))))) return;
    if (this.reading.has(unit)) {
      this.reading.set(unit, true);
      return;
    }
    this.reading.set(unit, false);
    void readSections(dir, { episodeRef: ref }).then((read) => {
      if (!this.alive) return;
      const before = this.sections.get(unit) ?? new Map<string, { state: SectionState; rendering: boolean }>();
      const now = new Map(read.sections.map(({ id, state, rendering }) => [id, { state, rendering }]));
      const changed = [
        ...[...now].filter(([id, { state, rendering }]) => before.get(id)?.state !== state || before.get(id)?.rendering !== rendering).map(([id, said]) => ({ id, ...said })),
        ...[...before.keys()].filter((id) => !now.has(id)).map((id) => ({ id, state: null, rendering: false })),
      ];
      this.sections.set(unit, now);
      if (changed.length > 0) this.options.bus.publish(createEvent("pipeline", "sections.changed", { unit, sections: changed }, unit));
      clearTimeout(this.later.get(unit));
      this.later.delete(unit);
      if ([...now.values()].some(({ rendering }) => rendering)) {
        const timer = setTimeout(() => this.readSectionsOf(ref, dir), STILL_RENDERING_MS);
        timer.unref();
        this.later.set(unit, timer);
      }
    }).catch(() => { /* an episode that cannot be read says nothing; the route says why when it is asked */ }).finally(() => {
      const again = this.reading.get(unit);
      this.reading.delete(unit);
      if (again) this.readSectionsOf(ref, dir);
    });
  }

  /** Read the stages of the unit at `folder` again; with `needs`, only while that file of it is there. */
  private stagesMoved(folder: string, needs?: string): void {
    const { root, publisher, pipelineOf } = this.options;
    if (!publisher) return;
    let ref: UnitRef | null;
    try {
      ref = unitAt(root, folder);
      const dir = join(root, ...folder.split("/"));
      if (!ref || episodePath(root, ref.channel, ref.series, ref.episode) !== dir || !existsSync(needs ? join(dir, needs) : dir)) return;
    } catch {
      return;
    }
    const unit = ref;
    void (async () => {
      const pipeline = pipelineOf ? await pipelineOf(unit).catch(() => undefined) : undefined;
      await publisher.pollForEpisode(unit, pipeline);
    })().catch(() => { /* an episode that cannot be read publishes nothing */ });
  }
}
