// ---------------------------------------------------------------------------
// The places of a channel and of a series (ADR-0133)
// ---------------------------------------------------------------------------
// Which place an id means is @studio/cast's to say (`judgePlaces`), by the
// function the agent's tools call. What is here is how the records are read:
// through a HeldReading, as the characters are (ADR-0120). A person's change is
// made on what was so read, by the functions the agent's tools change one with.
//
// Which episodes use a place is what each says in its episode.json, by an id
// that means what the episode's series sees.
// ---------------------------------------------------------------------------

import {
  PlaceError, PlaceNotWritten, RECORD_WRITTEN_MOST, assertPlaceId, judgePlaces, newPlace, ownerDir, patchedPlace, placeOwners, placeRead, usablePlace, writePlace,
  type CastBy, type Owner, type Place, type PlaceInput, type PlacePatch,
} from "@studio/cast";
import type { PlaceSet, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import type { LevelPlaces, MissingPlace, PlaceChanged, PlaceUse, SeenPlace, SetAsker, SetJob, SharedSet } from "@studio/contracts/bindings/ts/place-answers.ts";
import { EPISODES_CONTAINER, LOCATIONS_DIR, PLACE_JOBS_DIR, PLACE_MANIFEST, SERIES_CONTAINER, episodePath, episodesContainerPath, isLevelName, seriesContainerPath } from "@studio/contracts/src/layout.mjs";
import { isPlaceId, placesNamed } from "@studio/contracts/src/place.mjs";
import type { Level } from "@studio/contracts/src/research.mjs";
import type { CastingLevel, ReadOptions } from "./characters.js";
import { HeldLevel, HeldReading, type Said } from "./held-reading.js";
import { record, setsOf } from "./places.js";

type Read =
  | { state: "usable"; place: Place; revision: string }
  | { state: "broken"; revision: string; problem: ReadProblem }
  | { state: "not-read"; revision: null; problem: ReadProblem };

const atOf = (owner: Owner): Level => (owner.length === 2 ? { level: "series", channel: owner[0], series: owner[1] } : { level: "channel", channel: owner[0] });
const folderOf = (id: string): string => `${LOCATIONS_DIR}/${id}`;

/** A place's record, as far as it can be read; null when there is none: a folder with no record is no place. */
async function readOne(level: HeldLevel, id: string): Promise<Read | null> {
  const names = [LOCATIONS_DIR, id, PLACE_MANIFEST];
  const path = names.join("/");
  const notRead = (problem: ReadProblem): Read => ({ state: "not-read", revision: null, problem });
  const look = await level.look(names);
  if (look.is === "missing") return null;
  if (look.is === "folder") return notRead(level.problem("not-regular", path, `${path} is a folder, where a file should be`));
  if (look.is !== "file") return notRead(level.problemOf(path, look));
  const text = await level.text(names, look);
  if ("problem" in text) return notRead(level.problem(text.problem, path, text.message));
  const said = await level.reading.record({ kind: "place", id, text: text.text }, { at: level.at, path });
  if (!("kind" in said)) return notRead(said);
  if (said.kind !== "place") throw new Error("a place was asked for, and another record was read");
  if (said.written > RECORD_WRITTEN_MOST) return notRead(level.problem("too-large", path, `${path} says more, written out, than a record may`));
  const read = placeRead(text.bytes, said);
  if (read.state === "usable") return read;
  if (read.state === "not-read") return notRead(level.problem("unreadable", path, read.problem.message));
  const { revision, problems } = read;
  return { state: "broken", revision, problem: level.problem("invalid", path, `it cannot be used: ${problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ")}`) };
}

/** The episode a record of a set names as who asked: of the channel the place is in. */
function askerOf(said: Said | null, channel: string): SetAsker | null {
  const [of, series, episode] = [said?.text("channel"), said?.text("series"), said?.text("episode")];
  return of === channel && series && episode ? { series, episode } : null;
}

/** What is noted beside a note, of the engine's own too, has a dot in its name. */
const isSetNote = (name: string): boolean => /^[^.]+\.json$/.test(name);
const noteOf = (level: HeldLevel, id: string, set: PlaceSet): Promise<Said | null> => record(level, [PLACE_JOBS_DIR, id, `${set.name}.json`], set.problems);

/** The job a note is of; null when it is over, and is only to be let go. */
function jobOf(note: Said | null, channel: string): SetJob | null {
  const [step, startedAt, askedBy] = [note?.text("step"), note?.text("startedAt"), askerOf(note?.part("by") ?? null, channel)];
  return note && !note.part("over") && step && startedAt && askedBy ? { step, askedBy, startedAt, heard: note.text("operationId") !== null } : null;
}

/** The 3D sets of a place, each with who asked for it and the job it has (ADR-0137): the engine's note, beside the places. */
async function sharedSets(level: HeldLevel, id: string, problems: ReadProblem[]): Promise<SharedSet[]> {
  const { channel } = level.at;
  const about = new Map<PlaceSet, Omit<SharedSet, "set">>();
  const sets: PlaceSet[] = [];
  await setsOf(level, [LOCATIONS_DIR, id], { sets, problems }, async (set, said) => {
    const note = await noteOf(level, id, set);
    const job = jobOf(note, channel);
    if (job) set.pending = [job.step];
    about.set(set, { askedBy: askerOf(said?.part("askedBy") ?? null, channel), job });
  });
  // One whose first job is under way has no folder yet.
  const noted = [PLACE_JOBS_DIR, id];
  if ((await level.look(noted)).is === "folder") {
    const names = (await level.names(noted)).found.filter(({ name, is }) => is === "file" && isSetNote(name)).map(({ name }) => name.slice(0, -".json".length));
    for (const name of level.first("sets", names.filter((one) => !sets.some((set) => set.name === one)), noted.join("/"))) {
      const path = `${folderOf(id)}/sets/${name}`;
      const set: PlaceSet = { name, path, state: "not-read", provider: null, createdAt: null, size: null, prompt: null, pictures: [], posed: null, splats: [], meshes: [], views: [], licence: null, pending: [], problems: [] };
      const job = jobOf(await noteOf(level, id, set), channel);
      if (!job) continue;
      set.pending = [job.step];
      about.set(set, { askedBy: null, job });
      if (!level.reading.room({ at: level.at, path }, set)) break;
      sets.push(set);
    }
  }
  return sets.map((set) => ({ set, ...(about.get(set) ?? { askedBy: null, job: null }) }));
}

/** One reading of the places a level sees: each record once, whoever asks for it. */
class Places {
  readonly reading: HeldReading;
  readonly owners: Owner[];
  private readonly levels = new Map<string, Promise<HeldLevel>>();
  private readonly reads = new Map<string, Promise<Read | null>>();

  constructor(private readonly root: string, private readonly asked: CastingLevel, { ceilings, signal, person }: ReadOptions) {
    this.owners = placeOwners(root, asked);
    this.reading = new HeldReading(ceilings, signal, person);
  }

  level(owner: Owner): Promise<HeldLevel> {
    const key = owner.join("/");
    let level = this.levels.get(key);
    if (!level) this.levels.set(key, level = (async () => this.reading.level(atOf(owner), ownerDir(this.root, owner)))());
    return level;
  }

  read(owner: Owner, id: string): Promise<Read | null> {
    const key = [...owner, id].join("/");
    let read = this.reads.get(key);
    if (!read) this.reads.set(key, read = this.level(owner).then((level) => readOne(level, id)));
    return read;
  }

  /** What a place was just written as stands for what would be read of it. */
  wrote(owner: Owner, place: Place, revision: string): void {
    this.reads.set([...owner, place.id].join("/"), Promise.resolve({ state: "usable", place, revision }));
  }

  /** What the level sees under an id, nearest first, with each one's owner. */
  async seen(id: string): Promise<{ owner: Owner; place: SeenPlace }[]> {
    const reads = await Promise.all(this.owners.map((owner) => this.read(owner, id)));
    const elsewhere = (at: number | null) => (at === null ? null : { at: atOf(this.owners[at]!), path: folderOf(id) });
    const seen: { owner: Owner; place: SeenPlace }[] = [];
    for (const { owner: at, read, hides, instead } of judgePlaces(reads).seen) {
      const owner = this.owners[at]!;
      const level = await this.level(owner);
      const place: SeenPlace = {
        id, at: level.at, path: folderOf(id), state: read.state, revision: read.revision, name: null, text: null, pictures: [], tags: [], createdAt: null,
        hides: elsewhere(hides), instead: elsewhere(instead), sets: [], usedIn: [], problems: [],
      };
      if (read.state !== "usable") this.reading.note(place.problems, read.problem);
      else {
        Object.assign(place, { name: read.place.name, text: read.place.text ?? null, tags: read.place.tags ?? [], createdAt: read.place.createdAt ?? null });
        for (const { path, note } of level.first("pictures", read.place.pictures ?? [], place.path)) {
          const file = await level.file([LOCATIONS_DIR, id], path, place.problems);
          if (file) place.pictures.push({ file, note: note ?? null });
        }
      }
      if (read.state !== "not-read") place.sets = await sharedSets(level, id, place.problems);
      seen.push({ owner, place });
    }
    return seen;
  }

  /** The folders in `name` of a level, which a link its owner made may lead to, as it may to each of them (ADR-0097): `real`, where it is. */
  private async levelsIn(holder: HeldLevel, name: string, real: string): Promise<string[]> {
    const look = await holder.look([name]);
    if (look.is === "missing" || look.is === "file") return [];
    let listed = null;
    if (look.is === "folder") listed = await holder.names([name]);
    else if (look.is === "link") listed = await this.reading.level(holder.at, real).then((level) => level.names([]), () => null);
    if (!listed) this.reading.beside(holder.problemOf(name, look as Parameters<HeldLevel["problemOf"]>[1]));
    return (listed?.found ?? []).filter(({ name: each, is }) => isLevelName(each) && (is === "folder" || is === "link")).map(({ name: each }) => each);
  }

  /**
   * Say of each place seen which episodes of the level asked name it. An id an
   * episode names is looked for as its series does, so that one a series has a
   * place of its own for is not said to use the channel's. What they name and no
   * place that can be used has goes to `missing`, when that is asked.
   */
  async sayUses(seen: readonly { owner: Owner; place: SeenPlace }[], missing?: MissingPlace[]): Promise<void> {
    const { channel } = this.asked;
    const ids = new Set(seen.map(({ place }) => place.id));
    const places = new Map(seen.map(({ owner, place }) => [[...owner, place.id].join("/"), place]));
    const all = this.asked.series === undefined ? await this.levelsIn(await this.level([channel]), SERIES_CONTAINER, seriesContainerPath(this.root, channel)) : [this.asked.series];
    for (const series of all) {
      const owners: Owner[] = [[channel, series], [channel]];
      // A link that leads to nothing is no series.
      const holder = await this.level(owners[0]!).catch(() => null);
      this.reading.signal?.throwIfAborted();
      if (!holder) continue;
      for (const episode of await this.levelsIn(holder, EPISODES_CONTAINER, episodesContainerPath(this.root, channel, series))) {
        for (const id of await this.namedBy(channel, series, episode)) {
          if (!missing && !ids.has(id)) continue;
          const { used } = judgePlaces(await Promise.all(owners.map((owner) => this.read(owner, id))));
          const place = typeof used === "number" ? places.get([...owners[used]!, id].join("/")) : undefined;
          const use: PlaceUse = { series, episode };
          if (used === null && missing) {
            const said = missing.find((one) => one.id === id) ?? { id, namedIn: [] };
            if (!this.reading.room({ at: holder.at, path: folderOf(id) }, use)) continue;
            if (said.namedIn.push(use) === 1) missing.push(said);
          }
          if (place && this.reading.room({ at: place.at, path: place.path }, use)) place.usedIn.push(use);
        }
      }
    }
  }

  /** The places an episode names, in its episode.json. */
  private async namedBy(channel: string, series: string, episode: string): Promise<string[]> {
    await this.reading.breathe();
    const level = await this.reading.level({ level: "episode", channel, series, episode }, episodePath(this.root, channel, series, episode)).catch(() => null);
    this.reading.signal?.throwIfAborted();
    const read = await level?.json(["episode.json"]);
    if (!level || !read) return [];
    if ("wrong" in read) {
      this.reading.beside(read.wrong);
      return [];
    }
    const { ids, problem } = placesNamed(read.doc);
    if (problem) this.reading.beside(level.problem("invalid", "episode.json", `episode.json: ${problem}`));
    return ids;
  }

  /** The names in a level's locations/ that a place can have. What else is there with a record in it, or is a link, goes beside the list. */
  async ids(owner: Owner): Promise<string[]> {
    const level = await this.level(owner);
    const look = await level.look([LOCATIONS_DIR]);
    if (look.is === "missing") return [];
    if (look.is !== "folder") {
      this.reading.beside(look.is === "file" ? level.problem("not-regular", LOCATIONS_DIR, `${LOCATIONS_DIR} is a file, where a folder should be`) : level.problemOf(LOCATIONS_DIR, look));
      return [];
    }
    const ids: string[] = [];
    for (const { name, is } of (await level.names([LOCATIONS_DIR])).found) {
      if (name.startsWith(".")) continue;
      if (is === "file") {
        // One by a place's name is in the place's way; another is a text of the folder.
        if (isPlaceId(name)) this.reading.beside(level.problem("not-regular", folderOf(name), `${folderOf(name)} is a file, where a folder should be`));
        continue;
      }
      if (isPlaceId(name) && is !== "not-regular") ids.push(name);
      else if (is === "folder" && (await level.look([LOCATIONS_DIR, name, PLACE_MANIFEST])).is !== "missing") {
        this.reading.beside(level.problem("name", `${LOCATIONS_DIR}/${name}`, `${JSON.stringify(name)} is not a name a place can have: lowercase letters, digits and single hyphens, at most 64`));
      } else if (is !== "folder") this.reading.beside(level.problemOf(`${LOCATIONS_DIR}/${name}`, { is, at: `${LOCATIONS_DIR}/${name}` }));
    }
    return ids;
  }
}

/** The places a channel or a series sees: LevelPlaces. Throws a PlaceError (`a-film`) for a film. */
export async function levelPlaces(root: string, asked: CastingLevel, options: ReadOptions = {}): Promise<LevelPlaces> {
  const places = new Places(root, asked, options);
  const { reading, owners } = places;
  const answer: LevelPlaces = { at: atOf(owners[0]!), places: [], missing: [], problems: reading.problems, limits: reading.limits };
  const ids: { id: string; owner: Owner }[] = [];
  const taken = new Set<string>();
  for (const owner of owners) for (const id of await places.ids(owner)) if (!taken.has(id)) ids.push({ id, owner }), taken.add(id);

  const seen: { owner: Owner; place: SeenPlace }[] = [];
  let much = 0;
  for (const { id, owner } of ids) {
    await reading.breathe();
    const found = await places.seen(id);
    if (found.length === 0) continue;
    const here = { at: atOf(owner), path: folderOf(id) };
    if (much === reading.ceilings.places) {
      reading.reached("places", here);
      break;
    }
    much += 1;
    if (!reading.room(here, found.map(({ place }) => place))) break;
    seen.push(...found);
  }
  await places.sayUses(seen, answer.missing);
  // The level's own by id, and then those of the one above it.
  for (const owner of owners) answer.places.push(...seen.filter((one) => one.owner === owner).map(({ place }) => place));
  return answer;
}

/** A place is not at the state a change of it was asked against; `current`, the one it is at. Nothing was written. */
export class PlaceMoved extends Error {
  constructor(readonly current: string | null) {
    super(current === null ? "There is no such place here now: read the places again" : "The place changed since it was read: read it again and repeat the change");
    this.name = "PlaceMoved";
  }
}

/** What a change of a place stands on was not read: its record, or a folder on the way to it. Nothing was written. */
export class PlaceNotRead extends Error {
  constructor(readonly problem: ReadProblem) {
    super(`${problem.message}. Nothing was written`);
    this.name = "PlaceNotRead";
  }
}

/** Write a place, and answer it as the level then sees it. */
async function written(root: string, places: Places, before: { place: Place; revision: string } | null, place: Place, by: CastBy): Promise<PlaceChanged> {
  const owner = places.owners[0]!;
  let revision: string;
  try {
    revision = await writePlace(root, owner, before, place, by);
  } catch (error) {
    if (!(error instanceof PlaceNotWritten)) throw error;
    if (error.refusal.outcome === "stale") throw new PlaceMoved(error.refusal.stale.currentRevision);
    if (error.refusal.outcome === "not-a-folder") {
      throw new PlaceNotRead({ code: "not-regular", at: atOf(owner), path: error.refusal.path, message: `${error.refusal.path} is a file, where a folder should be` });
    }
    if (error.refusal.outcome === "link" || error.refusal.outcome === "outside") {
      const at = error.refusal.path;
      throw new PlaceNotRead({ code: "link", at: atOf(owner), path: at, message: `${at} is, or is reached through, a symbolic link: no place is written through one` });
    }
    throw error;
  }
  places.wrote(owner, place, revision);
  const seen = await places.seen(place.id);
  await places.sayUses(seen);
  return { place: seen[0]!.place, limits: places.reading.limits };
}

/** Make a place of a level, for a person. Throws a PlaceError (`place-exists`) where a record is, whatever it holds. */
export async function makePlace(root: string, asked: CastingLevel, input: PlaceInput, by: CastBy, options: ReadOptions): Promise<PlaceChanged> {
  return written(root, new Places(root, asked, options), null, newPlace(input), by);
}

/** Change a place of a level itself, for a person, on the state it was read at. */
export async function changePlace(root: string, asked: CastingLevel, id: string, patch: PlacePatch, expectedRevision: string, by: CastBy, options: ReadOptions): Promise<PlaceChanged> {
  assertPlaceId(id);
  const places = new Places(root, asked, options);
  const [own, ...above] = places.owners as [Owner, ...Owner[]];
  const read = await places.read(own, id);
  if (read?.state === "not-read") throw new PlaceNotRead(read.problem);
  if (read && read.revision !== expectedRevision) throw new PlaceMoved(read.revision);
  if (read?.state === "broken") throw new PlaceError(`${read.problem.message}. It was left as it is: mend it by hand, or put back an earlier version`, "invalid-place", [{ code: read.problem.code, path: read.problem.path, message: read.problem.message }]);
  const isAbove = read === null && (await Promise.all(above.map((owner) => places.read(owner, id)))).some((one) => one !== null);
  const before = usablePlace(own, id, read, isAbove);
  return written(root, places, before, patchedPlace(before.place, patch), by);
}
