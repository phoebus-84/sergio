// ---------------------------------------------------------------------------
// The characters a level sees, and a production's cast (ADR-0052, ADR-0120)
// ---------------------------------------------------------------------------
// Which owners a level looks in, which character a name means and whether what
// a role pins still stands are @studio/cast's to say, by the functions the
// agent's tools call. What is here is how their files are read: through a
// HeldReading, which follows no link, waits on nothing and has ceilings. What
// it did not read is said, and never taken for a character that is not there
// or for a role that is ready.
//
// A person's change of a cast is made here on what was so read, by the
// functions the agent's tool changes one with (ADR-0129).
// ---------------------------------------------------------------------------

import { isUtf8 } from "node:buffer";
import {
  CastError, CastNotWritten, DAMAGED, RECORD_WRITTEN_MOST, RecordNotRead, assertOwner, castingOwners, castsAsked, findCharacterBy, isReleased, judgeRole, ownerDir, ownerLabel, ownersAsked, productionAt,
  productionLabel, productionOwner, recast, rolesSeen, stateOfTree, treeOf, usable, withoutRole, writeCast, writeOut,
  type CastAsRead, type CastBy, type CastRoleInput, type FoundCharacter, type Owner, type Production, type ReleaseState, type ResolvedRole, type StoredCharacter,
} from "@studio/cast";
import type {
  CastMember, CastRead, CastRoleChanged, CharacterForm as FormSeen, CharacterList, CharacterRelease, HeldFile, ReadProblem, SeenCharacter,
} from "@studio/contracts/bindings/ts/character-answers.ts";
import {
  CAST_MANIFEST, CHARACTERS_DIR, CHARACTER_MANIFEST, currentReleaseOf, defaultFormOf,
  type CastManifest, type CastRole, type CharacterForm, type CharacterManifest, type FormRelease,
} from "@studio/contracts/src/character.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import type { Level } from "@studio/contracts/src/research.mjs";
import { HeldLevel, HeldReading, Said, namesOf, type Ceilings } from "./held-reading.js";

/** How an answer is read: its ceilings, the signal of the client that asked, and whether that is a person. */
export interface ReadOptions { ceilings?: Ceilings | undefined; signal?: AbortSignal | undefined; person?: boolean }

/** A channel or a film, or one of a channel's series (a film's scene), as a route names it. */
export interface CastingLevel { channel: string; series?: string | undefined }

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The record a release made by pva_release_model keeps of itself. */
const RELEASED_FORM_FILE = "form.json";

/** An owner as a level's name says it. */
export function levelOf(root: string, owner: Owner): Level {
  const film = projectKind(root, owner[0]) === "film";
  return owner.length === 2 ? { level: film ? "scene" : "series", channel: owner[0], series: owner[1] } : { level: film ? "film" : "channel", channel: owner[0] };
}

/** The owners a level sees the characters of, the nearest first. */
export const ownersSeen = (root: string, level: CastingLevel): Owner[] => {
  const production = productionAt(root, level);
  return production ? castingOwners(production) : [[level.channel]];
};

export const folderOf = (root: string, owner: Owner): string => (owner.length === 2 ? seriesPath(root, owner[0], owner[1]) : channelPath(root, owner[0]));

// ── A character ─────────────────────────────────────────────────────────────

/** `revision`: the state its record was read at; null when it was not opened. */
export type Read = { revision: string | null } & (
  | { state: "usable"; stored: StoredCharacter; manifest: CharacterManifest; /** About how long it is, written out. */ written: number; /** A byte of it is no text's. */ isDamaged: boolean }
  | { state: "broken"; stored: StoredCharacter; problem: ReadProblem }
  | { state: "not-read"; problem: ReadProblem });

/** A character's record, as far as it can be read; null when there is none, as @studio/cast has it: a folder with no manifest is not one. `whole`: as it is to be written again, with its metadata. */
export async function readOne(level: HeldLevel, id: string, whole = false): Promise<Read | null> {
  const notRead = (problem: ReadProblem, revision: string | null = null): Read => ({ state: "not-read", problem, revision });
  const folder = [CHARACTERS_DIR, id];
  const names = [...folder, CHARACTER_MANIFEST];
  const path = names.join("/");
  const look = await level.look(names);
  if (look.is === "missing") return null;
  if (look.is === "folder") return notRead(level.problem("not-regular", path, `${path} is a folder, where a file should be`));
  if (look.is !== "file") return notRead(level.problemOf(path, look));
  const read = await level.text(names, look);
  if ("problem" in read) return notRead(level.problem(read.problem, path, read.message));
  const revision = revisionOf(read.bytes);
  const said = await level.reading.record({ kind: "character", id, text: read.text, whole }, { at: level.at, path });
  if (!("kind" in said)) return notRead(said, revision);
  if (said.kind !== "character") throw new Error("a character was asked for, and a cast was read");
  // What YAML says once and points at many times is written out each time in an answer.
  if (said.written > RECORD_WRITTEN_MOST) return notRead(level.problem("too-large", path, `${path} says more, written out, than a record may`), revision);
  const stored: StoredCharacter = { manifest: said.manifest, exists: true, dir: level.place(folder), problems: said.problems };
  if (!stored.manifest || stored.problems.length > 0) {
    return { state: "broken", stored, revision, problem: level.problem("invalid", path, `it cannot be used: ${stored.problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ")}`) };
  }
  return { state: "usable", stored, manifest: stored.manifest, revision, written: said.written, isDamaged: !isUtf8(read.bytes) };
}

/** What a level sees: CharacterList. */
export async function charactersSeen(root: string, asked: CastingLevel, { ceilings, signal, person }: ReadOptions = {}): Promise<CharacterList> {
  const reading = new HeldReading(ceilings, signal, person);
  const levels = await Promise.all(ownersSeen(root, asked).map((owner) => reading.level(levelOf(root, owner), folderOf(root, owner))));
  const characters: SeenCharacter[] = [];
  /** The ids a nearer level has in the place of one above it. */
  const taken = new Set<string>();
  let left = reading.ceilings.characters;
  reading: for (const [index, level] of levels.entries()) {
    const above = levels[index + 1];
    const ids = await idsIn(level);
    for (const [place, { id, link }] of ids.entries()) {
      await reading.breathe();
      if (taken.has(id)) continue;
      if (left === 0) {
        reading.reached("characters", { at: level.at, path: `${CHARACTERS_DIR}/${id}` }, ids.length - place);
        break;
      }
      const read: Read | null = link ? { state: "not-read", revision: null, problem: level.problemOf(`${CHARACTERS_DIR}/${id}`, { is: "link", at: `${CHARACTERS_DIR}/${id}` }) } : await readOne(level, id);
      if (!read) continue;
      left -= 1;
      const one = shell(level, id, read);
      if (read.state === "usable") {
        taken.add(id);
        one.hides = await hiddenBy(above, id);
      }
      if (!reading.room({ at: level.at, path: one.path }, one)) break reading;
      characters.push(one);
      if (read.state === "usable") await describe(level, one, read.manifest);
    }
  }
  return { at: levels[0]!.at, characters, problems: reading.problems, limits: reading.limits };
}

/** The names in a level's characters/ that a character can have; what else is there and is no file goes beside the list. */
async function idsIn(level: HeldLevel): Promise<{ id: string; link: boolean }[]> {
  const look = await level.look([CHARACTERS_DIR]);
  if (look.is === "missing") return [];
  if (look.is === "file") {
    level.reading.beside(level.problem("not-regular", CHARACTERS_DIR, `${CHARACTERS_DIR} is a file, where a folder should be`));
    return [];
  }
  if (look.is !== "folder") {
    level.reading.beside(level.problemOf(CHARACTERS_DIR, look));
    return [];
  }
  const ids: { id: string; link: boolean }[] = [];
  for (const { name, is } of (await level.names([CHARACTERS_DIR])).found) {
    if (name.startsWith(".") || is === "file") continue;
    const path = `${CHARACTERS_DIR}/${name}`;
    const held = SLUG.test(name) && name.length <= 64;
    if (is === "not-regular" || (is === "link" && !held)) level.reading.beside(level.problemOf(path, { is, at: path }));
    else if (held) ids.push({ id: name, link: is === "link" });
    else if ((await level.look([CHARACTERS_DIR, name, CHARACTER_MANIFEST])).is !== "missing") {
      level.reading.beside(level.problem("name", path, `${JSON.stringify(name)} is not a name a character can be cast by: lowercase letters, digits and single hyphens, at most 64`));
    }
  }
  return ids;
}

/** Whether a level has something a casting would look at under this id. */
export const isThere = async (level: HeldLevel, id: string): Promise<boolean> => (await level.look([CHARACTERS_DIR, id, CHARACTER_MANIFEST])).is !== "missing";

/** The character of the level above that one of this level of the same id is seen in place of; null for none. */
export const hiddenBy = async (above: HeldLevel | undefined, id: string): Promise<SeenCharacter["hides"]> =>
  (above && await isThere(above, id) ? { at: above.at, path: `${CHARACTERS_DIR}/${id}` } : null);

/** What an answer says of a character before its forms and its texts are looked at. */
export function shell(level: HeldLevel, id: string, read: Read): SeenCharacter {
  const path = `${CHARACTERS_DIR}/${id}`;
  const one: SeenCharacter = {
    id, at: level.at, path, state: read.state, revision: read.revision, name: null, summary: null, nature: null, status: null, voice: null, likeness: null,
    tags: [], documents: [], forms: [], hides: null, problems: [],
  };
  if (read.state !== "usable") {
    level.reading.note(one.problems, read.problem);
    return one;
  }
  const { manifest } = read;
  return Object.assign(one, {
    name: manifest.name, summary: manifest.summary ?? null, nature: manifest.nature ?? null, status: manifest.status ?? null,
    voice: manifest.voice?.profile ?? null, likeness: manifest.likeness ?? null, tags: level.first("tags", manifest.tags ?? [], path),
  });
}

/** The texts and the forms of a character, put in what the answer says of it. */
export async function describe(level: HeldLevel, one: SeenCharacter, manifest: CharacterManifest): Promise<void> {
  const folder = [CHARACTERS_DIR, one.id];
  for (const as of ["identity", "backstory", "performance"] as const) {
    const said = manifest.documents?.[as];
    const file = said === undefined ? null : await level.file(folder, said, one.problems);
    if (file) one.documents.push({ as, file });
  }
  const worn = defaultFormOf(manifest);
  for (const form of level.first("forms", manifest.forms ?? [], one.path)) {
    const current = currentReleaseOf(form);
    const said: FormSeen = {
      id: form.id, medium: form.medium, mediumNote: form.mediumNote ?? null, title: form.title ?? null, description: form.description ?? null,
      can: canDo(level, form, one.path), isDefault: form === worn, current: current?.id ?? null, releases: [],
    };
    if (!level.reading.room({ at: level.at, path: one.path }, said)) return;
    one.forms.push(said);
    for (const release of level.first("releases", form.releases ?? [], one.path)) {
      await level.reading.breathe();
      const seen = await describeRelease(level, folder, release, release === current);
      if (!level.reading.room({ at: level.at, path: seen.path }, seen)) return;
      said.releases.push(seen);
    }
  }
}

/** What a form can do, the first names of each kind. */
function canDo(level: HeldLevel, form: CharacterForm, path: string): FormSeen["can"] {
  if (!form.can) return null;
  const can = { ...form.can };
  for (const kind of ["actions", "expressions", "mouths", "views"] as const) if (can[kind]) can[kind] = level.first("names", can[kind], path);
  return can;
}

// ── A release ───────────────────────────────────────────────────────────────

async function describeRelease(level: HeldLevel, character: readonly string[], release: FormRelease, current: boolean): Promise<CharacterRelease> {
  const names = namesOf(release.path);
  const folder = [...character, ...(names ?? [])];
  const path = names ? folder.join("/") : character.join("/");
  const one: CharacterRelease = {
    id: release.id, path, current, state: "not-read", tree: release.tree, createdAt: release.createdAt ?? null, note: release.note ?? null,
    licence: release.licence ?? null, madeWith: level.first("makers", release.madeWith ?? [], path), entry: null, preview: null, clips: [], sheets: [], face: null, record: null, problems: [],
  };
  if (!names) {
    level.note(one.problems, "name", path, `the release "${release.id}" is recorded at a path that is not one of the character's folder`);
    return one;
  }
  const look = await level.look(folder);
  if (look.is !== "folder") {
    if (look.is === "missing") one.state = "missing";
    level.reading.note(one.problems, look.is === "file" ? level.problem("not-regular", path, `${path} is a file, where a folder should be`) : level.problemOf(path, look));
    return one;
  }
  one.state = "there";
  const record = await releasedRecord(level, folder, one.problems);
  const entry = record?.text("entry") ?? release.entry;
  if (entry !== undefined) one.entry = await level.file(folder, entry, one.problems);
  if (record) await describeRecord(level, folder, record, one);
  one.preview = await previewOf(level, folder, record, one);
  return one;
}

/** The release's form.json, when it has one that is one: read as pva_release_model's own reader takes it. */
async function releasedRecord(level: HeldLevel, folder: readonly string[], problems: ReadProblem[]): Promise<Said | null> {
  const names = [...folder, RELEASED_FORM_FILE];
  const read = await level.json(names);
  if (!read) return null;
  if ("wrong" in read) {
    level.reading.note(problems, read.wrong);
    return null;
  }
  if (read.doc["version"] === 1 && typeof read.doc["entry"] === "string" && Array.isArray(read.doc["clips"])) return new Said(level, names.join("/"), read.doc, problems);
  level.note(problems, "invalid", names.join("/"), `${names.join("/")} is not a released form's record: its version, its entry or its clips are not there`);
  return null;
}

async function describeRecord(level: HeldLevel, folder: readonly string[], record: Said, one: CharacterRelease): Promise<void> {
  const file = (path: unknown): Promise<HeldFile | null> => level.file(folder, path, one.problems);
  const given = (path: unknown): Promise<HeldFile | null> => (path === undefined || path === null ? Promise.resolve(null) : file(path));
  for (const clip of record.parts("clips", "clips")) {
    const name = clip.text("name");
    const at = name ? await file(clip.raw("file")) : null;
    if (name && at) one.clips.push({ name, file: at, seconds: clip.number("seconds"), travel: clip.number("travel"), made: clip.text("made"), sheet: await given(clip.raw("sheet")) });
  }
  const sheet = record.part("sheet");
  for (const path of [sheet?.raw("poses"), sheet?.raw("report")]) {
    const at = await given(path);
    if (at) one.sheets.push(at);
  }
  const face = record.part("face");
  const dir = namesOf(face?.raw("dir"));
  const layer = face && dir ? await file(`${dir.join("/")}/face.json`) : null;
  if (face && dir && layer) one.face = { path: [...folder, ...dir].join("/"), layer, sheet: await given(face.raw("sheet")), picture: await given(face.raw("picture")), found: face.text("found") };

  const size = record.raw("size");
  const skeleton = record.part("skeleton");
  const from = record.part("from");
  const [channel, series, episode, path] = ["channel", "series", "episode", "path"].map((key) => from?.text(key));
  one.record = {
    path: [...folder, RELEASED_FORM_FILE].join("/"), medium: record.text("medium"), faces: record.text("faces"),
    size: Array.isArray(size) && size.length === 3 && size.every((side) => typeof side === "number" && Number.isFinite(side)) ? (size as number[]) : null,
    skeleton: skeleton && { joints: skeleton.count("joints"), kind: skeleton.text("kind") },
    leftOut: record.parts("leftOut", "left-out").flatMap((left) => {
      const [name, why] = [left.text("name"), left.text("why")];
      return name && why ? [{ name, why }] : [];
    }),
    from: channel && series && episode && path ? { channel, series, episode, path } : null, madeAt: record.text("madeAt"),
  };
}

const isPicture = (file: HeldFile | null): file is HeldFile => file !== null && file.there && (file.contentType ?? "").startsWith("image/");

/** A picture to show a release by: the preview released with it, its poses, the picture it was made from, its entry, or the first picture of its folder. */
async function previewOf(level: HeldLevel, folder: readonly string[], record: Said | null, one: CharacterRelease): Promise<HeldFile | null> {
  const files = record?.raw("files");
  const named = (start: string): string | undefined => {
    if (Array.isArray(files)) for (const kept of files) if (typeof kept?.file === "string" && kept.file.startsWith(start)) return kept.file as string;
    return undefined;
  };
  for (const path of [named("reference/preview."), one.sheets.map((sheet) => sheet.path.slice(folder.join("/").length + 1))[0], named("reference/picture.")]) {
    const file = path ? await level.file(folder, path, []) : null;
    if (isPicture(file)) return file;
  }
  if (isPicture(one.entry)) return one.entry;
  if (one.entry !== null) return null;
  for (const name of (await level.picturesIn(folder)).slice(0, 10)) {
    const file = await level.file(folder, name, []);
    if (isPicture(file)) return file;
  }
  return null;
}

// ── The cast ────────────────────────────────────────────────────────────────

export interface CastOptions extends ReadOptions {
  /** A file's SHA-256, in hexadecimal: remembered by whoever gives it while the file stays the same. */
  hashOf: (file: string) => Promise<string>;
}

/** What a person is told of a link that stands between a role and what it uses. */
const FOLLOWED = "The agent's tools follow the link and use what it leads to";

const unknownFor = (level: HeldLevel, path: string, look: Parameters<HeldLevel["problemOf"]>[1]): string => {
  const { code, message } = level.problemOf(path, look);
  return code === "link" ? `${message}. ${FOLLOWED}` : message;
};

/** What of a release's files could be told: their state beside the record, or why it is not known. */
type FilesRead = { state: ReleaseState } | { unknown: string };

/** What there is in the place of a production's cast.yaml, and what is wrong with it: of one that is damaged, both. */
interface CastFile { stored: CastAsRead; problem: ReadProblem | null; /** About how long it is, written out. */ written?: number }

/** `whole`: as it is to be written again, with its metadata. */
async function castFile(level: HeldLevel, whole = false): Promise<CastFile> {
  const none: CastAsRead = { cast: null, exists: false, problems: [], revision: null };
  const look = await level.look([CAST_MANIFEST]);
  if (look.is === "missing") return { stored: none, problem: null };
  const notUsed = (problem: ReadProblem, read: Partial<CastAsRead> = {}): CastFile => ({ stored: { ...none, exists: true, ...read }, problem });
  if (look.is !== "file") return notUsed(look.is === "folder" ? level.problem("not-regular", CAST_MANIFEST, `${CAST_MANIFEST} is a folder, where a file should be`) : level.problemOf(CAST_MANIFEST, look));
  const text = await level.text([CAST_MANIFEST], look);
  if ("problem" in text) return notUsed(level.problem(text.problem, CAST_MANIFEST, text.message));
  const revision = revisionOf(text.bytes);
  const said = await level.reading.record({ kind: "cast", id: "", text: text.text, whole }, { at: level.at, path: CAST_MANIFEST });
  if (!("kind" in said)) return notUsed(said, { revision });
  if (said.kind !== "cast") throw new Error("a cast was asked for, and a character was read");
  if (said.written > RECORD_WRITTEN_MOST) return notUsed(level.problem("too-large", CAST_MANIFEST, `${CAST_MANIFEST} says more, written out, than a record may`), { revision });
  const { cast, problems } = said;
  if (!cast) return notUsed(level.problem("invalid", CAST_MANIFEST, `the cast cannot be read: ${problems.map((p) => `${p.path} ${p.message}`).slice(0, 4).join("; ")}`), { revision, problems });
  return { written: said.written, stored: { cast, exists: true, problems, revision }, problem: isUtf8(text.bytes) ? null : level.problem("unreadable", CAST_MANIFEST, DAMAGED) };
}

/** Why the engine casts nobody at a production by its name, which its tools refuse; null when they take it. */
function refusedName(production: Production): string | null {
  try {
    assertOwner(productionOwner(production));
    return null;
  } catch (error) {
    if (error instanceof CastError) return error.message;
    throw error;
  }
}

/** Who plays what in a series, a film or a film's scene, whose shots have the film's roles too: CastRead. Null at a channel, which has no cast. */
export async function castRead(root: string, asked: CastingLevel, { hashOf, ceilings, signal, person }: CastOptions): Promise<CastRead | null> {
  const production = productionAt(root, asked);
  if (!production) return null;
  const reading = new HeldReading(ceilings, signal, person);
  const refused = refusedName(production);
  if (refused !== null) {
    const owner = productionOwner(production);
    const level = await reading.level(levelOf(root, owner), folderOf(root, owner));
    reading.beside(level.problem("name", CAST_MANIFEST, `nobody can be cast here: ${refused}`));
    return { at: level.at, path: CAST_MANIFEST, exists: (await level.look([CAST_MANIFEST])).is !== "missing", revision: null, roles: [], problems: reading.problems, limits: reading.limits };
  }
  const casts = new Map<Production, { level: HeldLevel; file: CastFile; roles: CastRole[] | null }>();
  for (const one of castsAsked(root, production)) {
    const owner = productionOwner(one);
    const level = await reading.level(levelOf(root, owner), folderOf(root, owner));
    const file = await castFile(level);
    if (file.problem) reading.beside(file.problem);
    // What a cast that cannot be read gives is not known, and so neither is what of the one above it is hidden.
    const roles = file.stored.cast?.roles ?? (file.stored.exists ? null : []);
    casts.set(one, { level, file, roles });
    if (roles === null) break;
  }
  const { level, file: { stored: { exists, revision } } } = casts.get(production)!;
  const answer: CastRead = { at: level.at, path: CAST_MANIFEST, exists, revision, roles: [], problems: reading.problems, limits: reading.limits };

  const casting = new Casting(root, reading, hashOf);
  const seen = rolesSeen([...casts.keys()], (one) => casts.get(one)!.roles?.map((role) => ({ role })) ?? null);
  for (const [index, { role, castIn }] of seen.entries()) {
    await reading.breathe();
    const at = { at: casts.get(castIn)!.level.at, path: CAST_MANIFEST };
    if (index === reading.ceilings.roles) {
      reading.reached("roles", at, seen.length - index);
      break;
    }
    const member = await casting.member(role, castIn, at.at);
    if (!reading.room(at, member)) break;
    answer.roles.push(member);
  }
  return answer;
}

/** What a change of a cast stands on was not read: the cast itself, a character it names, or a level that is a link. Nothing was written. */
export class CastNotRead extends Error {
  constructor(readonly problem: ReadProblem, soWhat = "") {
    super(`${problem.message}${soWhat}. The cast was not changed`);
    this.name = "CastNotRead";
  }
}

/** A cast is not at the state a change of it was asked against; `current`, the one it is at. Nothing was written. */
export class CastMoved extends Error {
  /** `scene`: whose cast it is, when that is a film's scene, which shows its film's roles with none of its own. */
  constructor(readonly current: string | null, scene: string | null = null) {
    super(current === null ? `${scene === null ? "There is no cast.yaml here now" : `${scene} has no cast of its own, and the revision sent may be the film's`}: read the cast again and repeat the change` : "The cast changed since it was read: read it again and repeat the change");
    this.name = "CastMoved";
  }
}

/** The text of a record, written out apart from this process's other work. */
export async function textApart(what: "cast" | "character", record: Parameters<typeof writeOut>[0], options: Parameters<typeof writeOut>[1]): Promise<string | null> {
  try {
    return await writeOut(record, options);
  } catch (error) {
    if (!(error instanceof RecordNotRead) || error.why === "failed") throw error;
    if (error.why === "time" || error.why === "memory") throw new CastError(`the ${what} was not written: its metadata takes too long, or too much memory, to be written out. Make it plainer by hand`, "too-large");
    throw new CastError(`the ${what} was not written: the engine was busy with other records, and its turn did not come in time. Try again`, "FILE_BUSY");
  }
}

/** The role that a level has of the cast above its own, a scene of its film's; null where there is none, and `unread` where that cast was not. Of one that is `isDamaged` nothing is to be copied. */
async function roleAbove(root: string, production: Production, reading: HeldReading, role: string): Promise<{ role: CastRole; castIn: Production; isDamaged: boolean } | { unread: ReadProblem } | null> {
  for (const castIn of castsAsked(root, production).slice(1)) {
    const owner = productionOwner(castIn);
    const { stored, problem } = await castFile(await reading.level(levelOf(root, owner), folderOf(root, owner)));
    if (problem && !stored.cast) return { unread: problem };
    const found = stored.cast?.roles.find((one) => one.role === role);
    if (found) return { role: found, castIn, isDamaged: problem !== null };
  }
  return null;
}

/** Why a role a level shows is not its to take out, when it is of the cast above and not of its own, or may be: said also to one that names no revision, for a level with no cast.yaml has none. Null otherwise. */
export async function castAbove(root: string, asked: CastingLevel, role: string, { ceilings, signal, person }: ReadOptions): Promise<CastError | null> {
  const production = productionAt(root, asked);
  if (!production || refusedName(production) !== null) return null;
  const reading = new HeldReading(ceilings, signal, person);
  const owner = productionOwner(production);
  const { stored } = await castFile(await reading.level(levelOf(root, owner), folderOf(root, owner)));
  if (stored.exists && (!stored.cast || stored.cast.roles.some((one) => one.role === role))) return null;
  const above = await roleAbove(root, production, reading, role);
  if (above && "unread" in above) return new CastError(`${productionLabel(production)} has no role "${role}" of its own, and whether the film casts it is not known: ${above.unread.message}`, "no-role");
  return above && new CastError(`"${role}" is not cast by ${productionLabel(production)}: it is of the film's cast (${productionLabel(above.castIn)}). Take it out of the whole film there, or give it to another character for this scene alone`, "no-role");
}

/** What a person asks of a role: to give it, or, with no `give`, to take it out. */
export interface RoleAsked { role: string; expectedRevision: string | null; give?: Omit<CastRoleInput, "role"> }

/**
 * Give a role of a cast, or take it out, for a person: what the agent's tool
 * does, by the same functions, on what was read here (`recast`, `withoutRole`,
 * `writeCast`). Null at a channel. Throws CastNotRead, CastMoved, and a CastError
 * for what the cast or a character has not, or as it is not written.
 */
export async function changeRole(root: string, asked: CastingLevel, { role, expectedRevision, give }: RoleAsked, by: CastBy, { hashOf, ceilings, signal, person }: CastOptions): Promise<CastRoleChanged | null> {
  const production = productionAt(root, asked);
  if (!production) return null;
  const reading = new HeldReading(ceilings, signal, person);
  const own = productionOwner(production);
  const level = await reading.level(levelOf(root, own), folderOf(root, own));
  const refused = refusedName(production);
  if (refused !== null) throw new CastNotRead(level.problem("name", CAST_MANIFEST, `nobody can be cast here: ${refused}`));

  const { stored, problem, written = 0 } = await castFile(level, true);
  if (problem && stored.revision === null) throw new CastNotRead(problem);
  const scene = castsAsked(root, production).length > 1 ? productionLabel(production) : null;
  if (stored.revision !== expectedRevision) throw new CastMoved(stored.revision, scene);
  if (problem && problem.code !== "invalid") throw new CastNotRead(problem);

  const casting = new Casting(root, reading, hashOf);
  let next: { cast: CastManifest; role: CastRole | null };
  if (give) {
    // Another owner's character is the agent's to bring in: a person's may keep the one the role has.
    const isSeen = !give.character.includes("/") || castingOwners(production).some((owner) => give.character.startsWith(`${ownerLabel(owner)}/`) && !give.character.slice(ownerLabel(owner).length + 1).includes("/"));
    const ownRole = stored.cast?.roles.find((one) => one.role === role);
    const above = ownRole ? null : await roleAbove(root, production, reading, role);
    const known = above && "role" in above ? above.role : null;
    if (!isSeen && above && "unread" in above) {
      usable(production, stored); // its own first: that is known, and is what there is to mend
      throw new CastNotRead(above.unread, `, so whether the film's "${role}" holds ${give.character} is not known`);
    }
    if (!isSeen && (ownRole ?? known)?.character !== give.character) {
      throw new CastError(`the role "${role}" does not hold ${give.character}, which is another owner's: name a character of this level, or of the one above it, by its id alone. Another owner's is kept by the role that has it, and the agent can cast one`, "other-owner");
    }
    const found = await casting.find(give.character, production);
    if ("unread" in found) throw new CastNotRead(found.unread);
    next = recast(production, stored, { ...give, role }, found, above && "role" in above && !above.isDamaged ? above.role : null);
  } else next = { cast: withoutRole(production, stored, role), role: null };

  let revision: string;
  try {
    revision = await writeCast(root, production, stored, next.cast, by, { throughLinks: false, textOf: (cast) => textApart("cast", cast, { length: written, waitMs: reading.ceilings.waiting, signal }) });
  } catch (error) {
    if (!(error instanceof CastNotWritten)) throw error;
    if (error.refusal.outcome === "stale") throw new CastMoved(error.refusal.stale.currentRevision, scene);
    if (error.refusal.outcome === "link") throw new CastNotRead(level.problem("link", CAST_MANIFEST, `${CAST_MANIFEST} is a symbolic link: nothing is cast through one`));
    throw error;
  }
  return { at: level.at, path: CAST_MANIFEST, revision, role: next.role && await casting.member(next.role, production, level.at) };
}

/** The files of a release's folder that are counted in its tree, in the order they are; none where there is no folder; or why they are not all known. */
export async function releasedFiles(level: HeldLevel, folder: readonly string[]): Promise<{ names: string[]; bytes: number }[] | { unknown: string }> {
  const look = await level.look(folder);
  if (look.is === "missing" || look.is === "file") return [];
  if (look.is !== "folder") return { unknown: unknownFor(level, folder.join("/"), look) };
  const files: { names: string[]; bytes: number }[] = [];
  const walk = async (names: readonly string[]): Promise<string | null> => {
    const { found, whole } = await level.names(names);
    if (!whole) return `the names in ${names.join("/")} could not all be read`;
    for (const { name, is } of found) {
      if (!isReleased(name) || is === "not-regular") continue;
      await level.reading.breathe();
      const here = [...names, name];
      const what = await level.look(here);
      if (what.is === "folder") {
        const why = await walk(here);
        if (why !== null) return why;
      } else if (what.is === "file") {
        if (!level.reading.take("hashed-bytes", what.bytes)) return "there is more to compare than one reading compares";
        files.push({ names: here, bytes: what.bytes });
      } else return unknownFor(level, here.join("/"), what);
    }
    return null;
  };
  const why = await walk(folder);
  return why === null ? files : { unknown: why };
}

/** One reading of the characters a cast names: each record, and each release, once. */
class Casting {
  private readonly levels = new Map<string, Promise<HeldLevel>>();
  private readonly read = new Map<string, Promise<Read | null | CastError>>();
  private readonly files = new Map<string, Promise<FilesRead>>();

  constructor(private readonly root: string, private readonly reading: HeldReading, private readonly hashOf: CastOptions["hashOf"]) {}

  private once<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
    let made = map.get(key);
    if (!made) map.set(key, made = make());
    return made;
  }

  private levelOf(owner: Owner): Promise<HeldLevel> {
    return this.once(this.levels, owner.join("/"), async () => this.reading.level(levelOf(this.root, owner), ownerDir(this.root, owner)));
  }

  private character(owner: Owner, id: string): Promise<Read | null | CastError> {
    return this.once(this.read, `${owner.join("/")}/${id}`, async () => {
      try {
        return await readOne(await this.levelOf(owner), id);
      } catch (error) {
        if (error instanceof CastError) return error;
        throw error;
      }
    });
  }

  /** The character a cast of `production` means by a name; `unread`, when one that may be it was not read: which is meant is then not known. */
  async find(ref: string, production: Production): Promise<FoundCharacter | { missing: string } | { unread: ReadProblem }> {
    const { owners, id } = ownersAsked(production, ref);
    const read = new Map<string, Read | null | CastError>();
    for (const owner of owners) read.set(owner.join("/"), await this.character(owner, id));

    // The first that was not read, when the search came to it.
    const unread: { problem: ReadProblem | null } = { problem: null };
    const found = findCharacterBy(production, ref, (owner) => {
      const one = read.get(owner.join("/"));
      if (one instanceof CastError) throw one;
      if (one?.state === "not-read") unread.problem ??= one.problem;
      return one && one.state !== "not-read" ? one.stored : { manifest: null, exists: false, dir: "", problems: [] };
    });
    return unread.problem ? { unread: unread.problem } : found;
  }

  /** A role of the cast of `production`, which is at `castAt`. */
  async member(role: CastRole, production: Production, castAt: Level): Promise<CastMember> {
    return { ...await this.judged(role, production), castAt };
  }

  private async judged(role: CastRole, production: Production): Promise<Omit<CastMember, "castAt">> {
    const found = await this.find(role.character, production);
    if ("unread" in found) return this.said(judgeRole(role, { missing: "" }), null, found.unread.code === "link" ? `${found.unread.message}. ${FOLLOWED}` : found.unread.message);

    const judged = judgeRole(role, found);
    if ("missing" in found) return this.said(judged, null);
    const level = await this.levelOf(found.owner);
    // The records agree: whether the files are what was released is the last thing asked.
    if (!judged.release || (judged.state !== "ready" && judged.state !== "behind")) return this.said(judged, { level, found });
    const names = namesOf(judged.release.path);
    const files: FilesRead = names
      ? await this.filesOf(level, [CHARACTERS_DIR, found.manifest.id, ...names], judged.release)
      : { unknown: `the release "${judged.release.id}" is recorded at a path that is not one of the character's folder` };
    if ("unknown" in files) return this.said(judged, { level, found }, files.unknown);
    return this.said(judgeRole(role, found, () => files.state), { level, found });
  }

  private said(judged: ResolvedRole, at: { level: HeldLevel; found: FoundCharacter } | null, notChecked?: string): Omit<CastMember, "castAt"> {
    const { role, form, release } = judged;
    const names = release ? namesOf(release.path) : null;
    const folder = at ? `${CHARACTERS_DIR}/${at.found.manifest.id}` : "";
    return {
      role: role.role, name: role.name ?? null, standing: role.standing ?? null, voice: judged.voice, note: role.note ?? null, character: role.character,
      pinned: { form: role.form ?? null, release: role.release ?? null, treeSha256: role.treeSha256 ?? null },
      state: notChecked === undefined ? judged.state : "not-checked", reason: notChecked === undefined ? judged.reason : `not checked: ${notChecked}`,
      found: at ? { id: at.found.manifest.id, name: at.found.manifest.name, at: at.level.at, path: folder } : null,
      medium: form?.medium ?? null, releasePath: names ? `${folder}/${names.join("/")}` : null, current: form ? currentReleaseOf(form)?.id ?? null : null,
    };
  }

  private filesOf(level: HeldLevel, folder: readonly string[], release: FormRelease): Promise<FilesRead> {
    return this.once(this.files, JSON.stringify([level.at, folder, release.tree.sha256]), () => this.lookAtFiles(level, folder, release));
  }

  /** The files of a release beside the tree on record: @studio/cast's comparison, of files read without following a link. */
  private async lookAtFiles(level: HeldLevel, folder: readonly string[], release: FormRelease): Promise<FilesRead> {
    const files = await releasedFiles(level, folder);
    if ("unknown" in files) return files;
    if (files.length === 0) return { state: "missing" };
    try {
      const hashed: { path: string; sha256: string; bytes: number }[] = [];
      for (const { names, bytes } of files) hashed.push({ path: names.slice(folder.length).join("/"), sha256: await this.hashOf(level.place(names)), bytes });
      return { state: stateOfTree(treeOf(hashed), release) };
    } catch {
      this.reading.signal?.throwIfAborted();
      return { unknown: `the files of ${folder.join("/")} could not all be read` };
    }
  }
}
