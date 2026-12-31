// ---------------------------------------------------------------------------
// What of a channel stays on the machine it was made on
// ---------------------------------------------------------------------------
// A channel is shared by git (ADR-0045). What its units are travels; what only
// one machine can use, or would be wrong on another, does not. Which record is
// which is said once, where the records are (engine-records.mjs,
// RECORD_TRAVELS): here it becomes the rules a channel's .gitignore has, and the
// answer to whether a path is of those that stay. A unit can be at any depth, so
// a place is known by its last names, as a record is.
// ---------------------------------------------------------------------------

import { CUT_LOCK_PATH, LOCAL_FOLDERS, PEOPLE_DIR, RECORD_FILES, RECORD_FOLDERS, RECORD_TRAVELS, REVISIONS_DIR, REVISIONS_THAT_TRAVEL, engineRecordAt } from "./engine-records.mjs";
import { CAST_MANIFEST } from "./character.mjs";
import { LOCATIONS_DIR, PLACE_MANIFEST } from "./layout.mjs";

const namesOf = (place) => place.split("/");
const inLocalFolder = (place) => LOCAL_FOLDERS.includes(namesOf(place)[0]);

/** Of the records said with the folders, one that is a file. */
const isFile = (place) => place === CUT_LOCK_PATH;

/** The folders that stay: those that do whole, and each of a record that does and is in none of them. */
const FOLDERS = [...LOCAL_FOLDERS, ...RECORD_FOLDERS.filter(([kind, place]) => !RECORD_TRAVELS[kind] && !inLocalFolder(place) && !isFile(place)).map(([, place]) => place)].map(namesOf);
const FILES = [...Object.entries(RECORD_FILES), ...RECORD_FOLDERS.filter(([, place]) => isFile(place))].filter(([kind]) => !RECORD_TRAVELS[kind]).map(([, place]) => namesOf(place));
/** What a write puts beside its place for an instant (write-temporary.mjs). */
const TEMPORARIES = ["write", "removing", "removed"];
const TEMPORARY = new RegExp(`^\\..+\\.\\d+\\.\\d+\\.sergio-(${TEMPORARIES.join("|")})$`);

/** One name is matched where it stands in any folder; several, only as a path. */
const anywhere = (names) => (names.length === 1 ? names[0] : `**/${names.join("/")}`);

/** The part of the earlier contents that travels is let back in a folder at a time: git looks in no folder that is left out. */
const [STORE, REFERENCES, RECORD] = REVISIONS_THAT_TRAVEL;
const EARLIER = [`!**/${STORE}/`, `**/${STORE}/*`, `!**/${STORE}/${REFERENCES}/`, `**/${STORE}/${REFERENCES}/*`, `!**/${STORE}/${REFERENCES}/${RECORD}/`];

/**
 * What stays, each with the rules of git's that leave it out, in their order,
 * and a path that is of it.
 */
export const LOCAL_PLACES = Object.freeze([
  ...FOLDERS.map((names) => (names.join("/") === REVISIONS_DIR
    ? { place: `${REVISIONS_DIR}/`, rules: EARLIER, example: `${REVISIONS_DIR}/a.json/1` }
    : { place: `${names.join("/")}/`, rules: [`${anywhere(names)}/`], example: `${names.join("/")}/a` })),
  ...FILES.map((names) => ({ place: names.join("/"), rules: [anywhere(names)], example: names.join("/") })),
  ...TEMPORARIES.map((what) => ({ place: `.*.sergio-${what}`, rules: [`.*.[0-9]*.[0-9]*.sergio-${what}`], example: `.a.json.1.2.sergio-${what}` })),
].map((one) => Object.freeze(one)));

/** A path that travels though the folder it is in stays, for whoever asks whether rules let it. */
export const TRAVELLING_EXAMPLE = [STORE, REFERENCES, RECORD.replace("*", "a"), "1"].join("/");

/** Where `names` are, one after another, in `parts` with something below them; -1 when they are not. */
const below = (parts, names) => parts.findIndex((_, i) => i + names.length < parts.length && names.every((name, j) => parts[i + j] === name));

/**
 * The place a file of a channel is in that stays on the machine, as
 * LOCAL_PLACES names it; null for one that travels. `path` is from the channel's
 * folder, or a unit's, forward-slashed.
 */
export function localPlaceOf(path) {
  const parts = path.split("/");
  for (const names of FOLDERS) {
    const at = below(parts, names);
    if (at < 0) continue;
    const [, references, record, ...rest] = parts.slice(at);
    if (names[0] === STORE && references === REFERENCES && record?.endsWith(RECORD.slice(1)) && rest.length > 0) continue;
    return `${names.join("/")}/`;
  }
  // git leaves out what is below such a name too, were it a folder
  const file = FILES.find((names) => below([...parts, ""], names) >= 0);
  if (file) return file.join("/");
  const temporary = parts.map((part) => TEMPORARY.exec(part)?.[1]).find(Boolean);
  return temporary ? `.*.sergio-${temporary}` : null;
}

/** What says what a level is and how it is made, by its name. */
const MANIFESTS = new Set(["channel.md", "series.md", "episode.yaml", "episode-spec.json", "film.yaml", "scene.yaml", "shot.yaml", "settings.yaml", CAST_MANIFEST, PLACE_MANIFEST]);
/** The work a channel is shared for, one path of each sort, for whoever asks whether rules let it. */
export const WORK_EXAMPLES = Object.freeze([
  ...Object.entries(RECORD_FILES).filter(([kind]) => RECORD_TRAVELS[kind]).map(([, place]) => place),
  ...RECORD_FOLDERS.filter(([kind, place]) => RECORD_TRAVELS[kind] && !inLocalFolder(place)).map(([, place]) => `${place}/a.json`),
  "artifacts/cut.json", "artifacts/cut-record.json", "reviews/a.json", "settings.yaml", "episode.yaml", CAST_MANIFEST, `${LOCATIONS_DIR}/place/${PLACE_MANIFEST}`, `${LOCATIONS_DIR}/place/sets/set/set.json`,
]);
/** Whether a file is of that work, by its names: a record that travels, what a level is, who decides in the channel, or what its stages and its reviews wrote. */
export function isWork(path) {
  if (localPlaceOf(path) || /\.bak\.json$/.test(path)) return false;
  const parts = path.split("/");
  const kind = engineRecordAt(parts);
  return (kind !== null && RECORD_TRAVELS[kind]) || MANIFESTS.has(parts.at(-1)) || parts[0] === PEOPLE_DIR || (["artifacts", "reviews"].includes(parts.at(-2)) && parts.at(-1).endsWith(".json"));
}
