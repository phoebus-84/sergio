// ---------------------------------------------------------------------------
// The places of a film, and their sets (ADR-0057, ADR-NNNN)
// ---------------------------------------------------------------------------
// A place is `locations/<name>.md`, the folder `locations/<name>/`, or both;
// its sets are `sets/<set>/`, each saying in set.json what it holds. Read
// through a HeldReading, as the characters are. Only a film has places.
// ---------------------------------------------------------------------------

import type { FilmPlace, HeldFile, PlaceList, PlaceSet, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import { channelPath } from "@studio/contracts/src/layout.mjs";
import { HeldLevel, HeldReading, countOf, listOf, namesOf, recordOf, textOf, type Ceilings } from "./held-reading.js";

const LOCATIONS = "locations";
/** A set's name, as the tools that make one take it. */
const SET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The places of a film: PlaceList. */
export async function placesOf(root: string, film: string, ceilings?: Ceilings): Promise<PlaceList> {
  const reading = new HeldReading(ceilings);
  const level = await reading.level({ level: "film", channel: film }, channelPath(root, film));
  const answer: PlaceList = { at: level.at, places: [], problems: reading.problems, limits: reading.limits };
  const look = await level.look([LOCATIONS]);
  if (look.is === "missing") return answer;
  if (look.is !== "folder") {
    reading.beside(look.is === "file" ? level.problem("not-regular", LOCATIONS, `${LOCATIONS} is a file, where a folder should be`) : level.problemOf(LOCATIONS, look));
    return answer;
  }

  const places = new Map<string, { text: boolean; folder: boolean; problems: ReadProblem[] }>();
  for (const { name, is } of (await level.names([LOCATIONS])).found) {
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
    if (is === "link" || is === "not-regular") place.problems.push(level.problemOf(path, { is, at: path }));
    else if (text) place.text = true;
    else place.folder = true;
  }
  for (const [name, { text, folder, problems }] of reading.first("places", [...places])) {
    const place: FilmPlace = { name, path: `${LOCATIONS}/${name}`, description: null, sets: [], problems };
    if (text) place.description = await level.file([LOCATIONS], `${name}.md`, problems);
    if (folder) place.sets = await setsOf(level, [LOCATIONS, name], problems);
    answer.places.push(place);
  }
  return answer;
}

async function setsOf(level: HeldLevel, place: readonly string[], problems: ReadProblem[]): Promise<PlaceSet[]> {
  const folder = [...place, "sets"];
  const look = await level.look(folder);
  if (look.is === "missing") return [];
  if (look.is !== "folder") {
    problems.push(look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
    return [];
  }
  const sets: PlaceSet[] = [];
  const found = (await level.names(folder)).found.filter(({ name, is }) => !name.startsWith(".") && is !== "file");
  for (const { name, is } of level.reading.first("sets", found)) {
    const path = [...folder, name].join("/");
    if (is === "not-regular") problems.push(level.problemOf(path, { is, at: path }));
    else if (!SET_NAME.test(name)) problems.push(level.problem("name", path, `${JSON.stringify(name)} is not a name a set can have`));
    else sets.push(await describeSet(level, [...folder, name], name));
  }
  return sets;
}

async function describeSet(level: HeldLevel, folder: readonly string[], name: string): Promise<PlaceSet> {
  const path = folder.join("/");
  const one: PlaceSet = {
    name, path, state: "not-read", provider: null, createdAt: null, size: null, prompt: null, pictures: [], posed: null, splats: [], meshes: [], views: [], licence: null, pending: [], problems: [],
  };
  const look = await level.look(folder);
  if (look.is !== "folder") {
    one.problems.push(look.is === "file" ? level.problem("not-regular", path, `${path} is a file, where a folder should be`) : level.problemOf(path, look));
    return one;
  }
  one.state = "there";
  const licence = await record(level, [...folder, "licence.json"], one.problems);
  if (licence) one.licence = { plan: textOf(licence["plan"]), commercialUse: typeof licence["commercialUse"] === "boolean" ? licence["commercialUse"] : null };
  one.pending = await jobsOf(level, [...folder, "jobs"], one.problems);
  const said = await record(level, [...folder, "set.json"], one.problems, true);
  if (!said) return one;

  const file = (at: unknown): Promise<HeldFile | null> => level.file(folder, at, one.problems);
  Object.assign(one, { provider: textOf(said["provider"]), createdAt: textOf(said["createdAt"]), size: textOf(said["size"]), prompt: textOf(said["prompt"]) });
  for (const picture of listOf(said["pictures"])) {
    // By its path in the film.
    const at = await level.file([], recordOf(picture)?.["file"], one.problems);
    if (at) one.pictures.push(at);
  }
  const posed = recordOf(said["posed"]);
  if (posed) {
    one.posed = { at: textOf(posed["at"]), frames: countOf(posed["frames"]), files: [] };
    for (const kept of listOf(posed["kept"])) {
      const at = await file(kept);
      if (at) one.posed.files.push(at);
    }
  }
  for (const [quality, splat] of entriesOf(said["splats"])) {
    const at = await file(splat["file"]);
    if (at) one.splats.push({ quality, file: at, at: textOf(splat["at"]), frames: countOf(splat["frames"]), splats: countOf(splat["splats"]), approvedBy: textOf(splat["approvedBy"]) });
  }
  for (const [id, mesh] of entriesOf(said["meshes"])) {
    const at = await file(mesh["file"]);
    if (at) one.meshes.push({ id, file: at, from: textOf(mesh["from"]), at: textOf(mesh["at"]), texture: textOf(mesh["texture"]), targetFaces: countOf(mesh["targetFaces"]) });
  }
  for (const [id, views] of level.reading.first("views", entriesOf(said["views"]))) {
    const dir = namesOf(views["dir"]);
    if (!dir) {
      one.problems.push(level.problem("name", path, `the views ${JSON.stringify(id.slice(0, 80))} are recorded at a path that is not one of the set's folder`));
      continue;
    }
    const at = [...folder, ...dir];
    const plate = textOf(views["plate"]);
    one.views.push({
      id, path: at.join("/"), at: textOf(views["at"]), along: textOf(views["path"]), width: countOf(views["width"]), height: countOf(views["height"]), depth: views["depth"] === true,
      stills: await stillsIn(level, at, one.problems), plate: plate ? await level.file(at, plate, one.problems) : null,
    });
  }
  return one;
}

const entriesOf = (value: unknown): [string, Record<string, unknown>][] => Object.entries(recordOf(value) ?? {}).flatMap(([key, each]) => {
  const entry = recordOf(each);
  return entry ? [[key, entry] as [string, Record<string, unknown>]] : [];
});

/** A record of a set; what is wrong with it, or that it is not there when it must be, goes to `problems`. */
async function record(level: HeldLevel, names: readonly string[], problems: ReadProblem[], needed = false): Promise<Record<string, unknown> | null> {
  const read = await level.json(names);
  if (read && "doc" in read) return read.doc;
  if (read) problems.push(read.wrong);
  else if (needed) problems.push(level.problem("missing", names.join("/"), `${names.join("/")} is not there: what the set holds is not said`));
  return null;
}

/** The stills of some views: the numbered pictures of their folder. */
async function stillsIn(level: HeldLevel, folder: readonly string[], problems: ReadProblem[]): Promise<HeldFile[]> {
  const look = await level.look(folder);
  if (look.is !== "folder") {
    problems.push(look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
    return [];
  }
  const stills: HeldFile[] = [];
  for (const { name, is } of (await level.names(folder)).found) {
    if (is === "folder" || !/^\d+\.(?:jpe?g|png|webp)$/i.test(name)) continue;
    const still = await level.file(folder, name, problems);
    if (still) stills.push(still);
  }
  return stills;
}

/** The steps asked for and not collected: the names of the notes in jobs/. */
async function jobsOf(level: HeldLevel, folder: readonly string[], problems: ReadProblem[]): Promise<string[]> {
  const look = await level.look(folder);
  if (look.is === "missing") return [];
  if (look.is !== "folder") {
    problems.push(look.is === "file" ? level.problem("not-regular", folder.join("/"), `${folder.join("/")} is a file, where a folder should be`) : level.problemOf(folder.join("/"), look));
    return [];
  }
  return (await level.names(folder)).found.filter(({ name, is }) => is === "file" && name.endsWith(".json") && !name.startsWith(".")).map(({ name }) => name.slice(0, -".json".length));
}
