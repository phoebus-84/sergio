// ---------------------------------------------------------------------------
// The places of a film, and their sets (ADR-0057, ADR-0120)
// ---------------------------------------------------------------------------
// A place is `locations/<name>.md`, the folder `locations/<name>/`, or both;
// its sets are `sets/<set>/`, each saying in set.json what it holds. Read
// through a HeldReading, as the characters are. The sets of a channel's or a
// series' place are read by the same (`setsOf`, ADR-0137).
// ---------------------------------------------------------------------------

import type { FilmPlace, HeldFile, PlaceList, PlaceSet, PlaceViews, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import { PLACE_JOBS_DIR, channelPath } from "@studio/contracts/src/layout.mjs";
import type { ReadOptions } from "./characters.js";
import { HeldLevel, HeldReading, Said, namesOf } from "./held-reading.js";

const LOCATIONS = "locations";
/** A set's name, as the tools that make one take it. */
const SET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The places of a film: PlaceList. */
export async function placesOf(root: string, film: string, { ceilings, signal }: ReadOptions = {}): Promise<PlaceList> {
  const reading = new HeldReading(ceilings, signal);
  const level = await reading.level({ level: "film", channel: film }, channelPath(root, film));
  const answer: PlaceList = { at: level.at, places: [], problems: reading.problems, limits: reading.limits };
  const look = await level.look([LOCATIONS]);
  if (look.is !== "folder" && look.is !== "missing") {
    reading.beside(look.is === "file" ? level.problem("not-regular", LOCATIONS, `${LOCATIONS} is a file, where a folder should be`) : level.problemOf(LOCATIONS, look));
    return answer;
  }

  const places = new Map<string, { text: boolean; folder: boolean; problems: ReadProblem[] }>();
  for (const { name, is } of look.is === "folder" ? (await level.names([LOCATIONS])).found : []) {
    if (name.startsWith(".")) continue;
    const path = `${LOCATIONS}/${name}`;
    // A text of the folder itself is no place.
    if (/^readme\.md$/i.test(name)) continue;
    const text = /\.md$/i.test(name) && is !== "folder";
    if (is === "file" && !text) continue;
    if (is === "not-regular" && !text) {
      reading.beside(level.problemOf(path, { is, at: path }));
      continue;
    }
    const called = text ? name.slice(0, -3) : name;
    const place = places.get(called) ?? { text: false, folder: false, problems: [] };
    places.set(called, place);
    if (is === "link" || is === "not-regular") reading.note(place.problems, level.problemOf(path, { is, at: path }));
    else if (text) place.text = true;
    else place.folder = true;
  }
  for (const [name, { text, folder, problems }] of level.first("places", [...places], LOCATIONS)) {
    await reading.breathe();
    const place: FilmPlace = { name, path: `${LOCATIONS}/${name}`, description: null, sets: [], problems };
    if (text) place.description = await level.file([LOCATIONS], `${name}.md`, problems);
    if (!reading.room({ at: level.at, path: place.path }, place)) break;
    answer.places.push(place);
    if (folder) await setsOf(level, [LOCATIONS, name], place);
    await notedSets(level, place);
  }
  // Nor has the place of the first job of all to be more than a name.
  for (const name of (await foldersIn(level, [PLACE_JOBS_DIR])).filter((one) => !places.has(one))) {
    const place: FilmPlace = { name, path: `${LOCATIONS}/${name}`, description: null, sets: [], problems: [] };
    await notedSets(level, place);
    if (place.sets.length === 0) continue;
    if (!reading.room({ at: level.at, path: place.path }, place)) break;
    answer.places.push(place);
  }
  return answer;
}

/** The sets of a film's place whose first job is under way: they have no folder yet. */
async function notedSets(level: HeldLevel, place: FilmPlace): Promise<void> {
  const noted = [PLACE_JOBS_DIR, place.name];
  const names = (await foldersIn(level, noted)).filter((name) => SET_NAME.test(name) && !place.sets.some((set) => set.name === name));
  for (const name of level.first("sets", names, noted.join("/"))) {
    const one = notReadYet(name, `${place.path}/sets/${name}`);
    one.pending = await jobsOf(level, [LOCATIONS, place.name, "sets", name], one.problems);
    if (one.pending.length === 0) continue;
    if (!level.reading.room({ at: level.at, path: one.path }, one)) return;
    place.sets.push(one);
  }
}

const foldersIn = async (level: HeldLevel, folder: readonly string[]): Promise<string[]> =>
  (await level.look(folder)).is === "folder" ? (await level.names(folder)).found.filter(({ is }) => is === "folder").map(({ name }) => name) : [];

/** A set of which nothing is read yet. */
export const notReadYet = (name: string, path: string): PlaceSet => ({
  name, path, state: "not-read", provider: null, createdAt: null, size: null, prompt: null, pictures: [], posed: null, splats: [], meshes: [], views: [], licence: null, pending: [], problems: [],
});

/** What is said besides of a set several episodes share, by its record; and the steps it waits for, in place of the notes in its folder. */
export type AboutSet = (set: PlaceSet, record: Said | null) => Promise<void>;

/** The sets of a place, put in what the answer says of it. */
export async function setsOf(level: HeldLevel, place: readonly string[], { sets, problems }: Pick<FilmPlace, "sets" | "problems">, about?: AboutSet): Promise<void> {
  const folder = [...place, "sets"];
  const look = await level.look(folder);
  if (look.is === "missing") return;
  if (look.is !== "folder") return level.reading.note(problems, look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
  const found = (await level.names(folder)).found.filter(({ name, is }) => !name.startsWith(".") && is !== "file");
  for (const { name, is } of level.first("sets", found, folder.join("/"))) {
    await level.reading.breathe();
    const path = [...folder, name].join("/");
    if (is === "not-regular") level.reading.note(problems, level.problemOf(path, { is, at: path }));
    else if (!SET_NAME.test(name)) level.note(problems, "name", path, `${JSON.stringify(name)} is not a name a set can have`);
    else if (!await describeSet(level, [...folder, name], name, sets, about)) return;
  }
}

/** Put a set in the answer, with what it holds; false when the answer has no room for more. */
async function describeSet(level: HeldLevel, folder: readonly string[], name: string, sets: PlaceSet[], about?: AboutSet): Promise<boolean> {
  const path = folder.join("/");
  const one = notReadYet(name, path);
  const put = (): boolean => level.reading.room({ at: level.at, path }, one) && sets.push(one) > 0;
  const look = await level.look(folder);
  if (look.is !== "folder") {
    level.reading.note(one.problems, look.is === "file" ? level.problem("not-regular", path, `${path} is a file, where a folder should be`) : level.problemOf(path, look));
    return put();
  }
  one.state = "there";
  const licence = await record(level, [...folder, "licence.json"], one.problems);
  if (licence) one.licence = { plan: licence.text("plan"), commercialUse: licence.flag("commercialUse") };
  if (!about) one.pending = await jobsOf(level, folder, one.problems);
  const said = await record(level, [...folder, "set.json"], one.problems, true);
  await about?.(one, said);
  if (!said) return put();

  const file = (at: unknown): Promise<HeldFile | null> => level.file(folder, at, one.problems);
  Object.assign(one, { provider: said.text("provider"), createdAt: said.text("createdAt"), size: said.text("size"), prompt: said.text("prompt") });
  for (const picture of said.parts("pictures", "pictures")) {
    // By its path in the film.
    const at = await level.file([], picture.raw("file"), one.problems);
    if (at) one.pictures.push(at);
  }
  const posed = said.part("posed");
  if (posed) {
    one.posed = { at: posed.text("at"), frames: posed.count("frames"), files: [] };
    for (const kept of posed.list("kept", "posed")) {
      const at = await file(kept);
      if (at) one.posed.files.push(at);
    }
  }
  for (const [quality, splat] of said.named("splats", "splats")) {
    const at = await file(splat.raw("file"));
    if (at) one.splats.push({ quality, file: at, at: splat.text("at"), frames: splat.count("frames"), splats: splat.count("splats"), approvedBy: splat.text("approvedBy") });
  }
  for (const [id, mesh] of said.named("meshes", "meshes")) {
    const at = await file(mesh.raw("file"));
    if (at) one.meshes.push({ id, file: at, from: mesh.text("from"), at: mesh.text("at"), texture: mesh.text("texture"), targetFaces: mesh.count("targetFaces") });
  }
  if (!put()) return false;
  for (const [id, views] of said.named("views", "views")) {
    await level.reading.breathe();
    const dir = namesOf(views.raw("dir"));
    if (!dir) {
      level.note(one.problems, "name", path, `the views ${JSON.stringify(id.slice(0, 80))} are recorded at a path that is not one of the set's folder`);
      continue;
    }
    const at = [...folder, ...dir];
    const plate = views.text("plate");
    const seen: PlaceViews = {
      id, path: at.join("/"), at: views.text("at"), along: views.text("path"), width: views.count("width"), height: views.count("height"), depth: views.flag("depth") === true,
      stills: await stillsIn(level, at, one.problems), plate: plate ? await level.file(at, plate, one.problems) : null,
    };
    if (!level.reading.room({ at: level.at, path: seen.path }, seen)) return false;
    one.views.push(seen);
  }
  return true;
}

/** A record of a set; what is wrong with it, or that it is not there when it must be, goes to `problems`. */
export async function record(level: HeldLevel, names: readonly string[], problems: ReadProblem[], needed = false): Promise<Said | null> {
  const read = await level.json(names);
  if (read && "doc" in read) return new Said(level, names.join("/"), read.doc, problems);
  if (read) level.reading.note(problems, read.wrong);
  else if (needed) level.note(problems, "missing", names.join("/"), `${names.join("/")} is not there: what the set holds is not said`);
  return null;
}

/** The stills of some views: the numbered pictures of their folder. */
async function stillsIn(level: HeldLevel, folder: readonly string[], problems: ReadProblem[]): Promise<HeldFile[]> {
  const look = await level.look(folder);
  if (look.is !== "folder") {
    level.reading.note(problems, look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
    return [];
  }
  const stills: HeldFile[] = [];
  const numbered = (await level.picturesIn(folder)).filter((name) => /^\d+\./.test(name));
  for (const name of level.first("stills", numbered, folder.join("/"))) {
    const still = await level.file(folder, name, problems);
    if (still) stills.push(still);
  }
  return stills;
}

/** The steps of a film's set asked for and not collected: the names of the notes of their jobs, beside the film's places (ADR-0138), and in the set's own jobs/, where they were before. */
async function jobsOf(level: HeldLevel, set: readonly string[], problems: ReadProblem[]): Promise<string[]> {
  const steps: string[] = [];
  const [, place, , name] = set as [string, string, string, string];
  for (const folder of [[PLACE_JOBS_DIR, place, name], [...set, "jobs"]]) {
    const look = await level.look(folder);
    if (look.is === "missing") continue;
    if (look.is !== "folder") {
      level.reading.note(problems, look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
      continue;
    }
    const isOld = folder[0] !== PLACE_JOBS_DIR;
    const notes = (await level.names(folder)).found.filter(({ name: note, is }) => is === "file" && (isOld ? note.endsWith(".json") && !note.startsWith(".") : isJobNote(note)));
    for (const { name: note } of level.first("pending", notes, folder.join("/"))) {
      const step = note.slice(0, -".json".length);
      // One that is over is only to be let go.
      if (!steps.includes(step) && (isOld || !(await record(level, [...folder, note], problems))?.part("over"))) steps.push(step);
    }
  }
  return steps;
}

/** Whether a name in the folder of a level's jobs is a note's: what is kept beside one has a dot in its name. */
export const isJobNote = (name: string): boolean => /^[^.]+\.json$/.test(name);
