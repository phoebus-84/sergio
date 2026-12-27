// ---------------------------------------------------------------------------
// The characters a level sees, and a production's cast (ADR-0052, ADR-NNNN)
// ---------------------------------------------------------------------------
// Which owners a level looks in, which character a name means and whether what
// a role pins still stands are @studio/cast's to say, by the functions the
// agent's tools call. What is here is how their files are read: through a
// HeldReading, which follows no link, waits on nothing and has ceilings. What
// it did not read is said, and never taken for a character that is not there
// or for a role that is ready.
// ---------------------------------------------------------------------------

import {
  CastError, castFrom, castingOwners, characterFrom, findCharacterBy, isReleased, judgeRole, ownerDir, ownersAsked, stateOfTree, treeOf,
  type FoundCharacter, type Owner, type Production, type ReleaseState, type ResolvedRole, type StoredCharacter,
} from "@studio/cast";
import type {
  CastMember, CastRead, CharacterForm as FormSeen, CharacterList, CharacterRelease, HeldFile, ReadProblem, SeenCharacter,
} from "@studio/contracts/bindings/ts/character-answers.ts";
import {
  CAST_MANIFEST, CHARACTERS_DIR, CHARACTER_MANIFEST, currentReleaseOf, defaultFormOf,
  type CharacterForm, type CharacterManifest, type FormRelease,
} from "@studio/contracts/src/character.mjs";
import { SELF, channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import type { Level } from "@studio/contracts/src/research.mjs";
import { HeldLevel, HeldReading, RECORD_LIMIT, countOf, listOf, namesOf, numberOf, recordOf, textOf, type Ceilings } from "./held-reading.js";

/** A channel or a film, or one of a channel's series (a film's scene), as a route names it. */
export interface CastingLevel { channel: string; series?: string | undefined }

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The record a release made by pva_release_model keeps of itself. */
const RELEASED_FORM_FILE = "form.json";

/** An owner as a level's name says it. */
function levelOf(root: string, owner: Owner): Level {
  const film = projectKind(root, owner[0]) === "film";
  return owner.length === 2 ? { level: film ? "scene" : "series", channel: owner[0], series: owner[1] } : { level: film ? "film" : "channel", channel: owner[0] };
}

/** The production at a level; null for a channel, which casts nobody. */
export function productionAt(root: string, { channel, series }: CastingLevel): Production | null {
  if (series !== undefined && series !== SELF) return { channel, series };
  return projectKind(root, channel) === "film" ? { film: channel } : null;
}

/** The owners a level sees the characters of, the nearest first. */
const ownersSeen = (root: string, level: CastingLevel): Owner[] => {
  const production = productionAt(root, level);
  return production ? castingOwners(production) : [[level.channel]];
};

const folderOf = (root: string, owner: Owner): string => (owner.length === 2 ? seriesPath(root, owner[0], owner[1]) : channelPath(root, owner[0]));

// ── A character ─────────────────────────────────────────────────────────────

type Read =
  | { state: "usable"; stored: StoredCharacter; manifest: CharacterManifest }
  | { state: "broken"; stored: StoredCharacter; problem: ReadProblem }
  | { state: "not-read"; problem: ReadProblem };

/** A character's record, as far as it can be read; null when there is none, as @studio/cast has it: a folder with no manifest is not one. */
async function readOne(level: HeldLevel, id: string): Promise<Read | null> {
  const folder = [CHARACTERS_DIR, id];
  const names = [...folder, CHARACTER_MANIFEST];
  const path = names.join("/");
  const look = await level.look(names);
  if (look.is === "missing") return null;
  if (look.is === "folder") return { state: "not-read", problem: level.problem("not-regular", path, `${path} is a folder, where a file should be`) };
  if (look.is !== "file") return { state: "not-read", problem: level.problemOf(path, look) };
  const read = await level.text(names, look);
  if ("problem" in read) return { state: "not-read", problem: level.problem(read.problem, path, read.message) };
  const stored = characterFrom(level.place(folder), id, () => read.text);
  if (!stored.manifest || stored.problems.length > 0) {
    return { state: "broken", stored, problem: level.problem("invalid", path, `it cannot be used: ${stored.problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ").slice(0, 1000)}`) };
  }
  // What YAML says once and points at many times is written out each time in an answer.
  if (read.text.includes("&") && JSON.stringify(stored.manifest).length > 2 * RECORD_LIMIT) {
    return { state: "not-read", problem: level.problem("too-large", path, `${path} says more, written out, than a record may`) };
  }
  return { state: "usable", stored, manifest: stored.manifest };
}

/** What a level sees: CharacterList. */
export async function charactersSeen(root: string, asked: CastingLevel, ceilings?: Ceilings): Promise<CharacterList> {
  const reading = new HeldReading(ceilings);
  const levels = await Promise.all(ownersSeen(root, asked).map((owner) => reading.level(levelOf(root, owner), folderOf(root, owner))));
  const characters: SeenCharacter[] = [];
  /** The ids a nearer level has in the place of one above it. */
  const taken = new Set<string>();
  let left = reading.ceilings.characters;
  for (const [index, level] of levels.entries()) {
    const above = levels[index + 1];
    for (const { id, link } of await idsIn(level)) {
      if (taken.has(id)) continue;
      if (left === 0) {
        reading.reached("characters");
        break;
      }
      const read: Read | null = link ? { state: "not-read", problem: level.problemOf(`${CHARACTERS_DIR}/${id}`, { is: "link", at: `${CHARACTERS_DIR}/${id}` }) } : await readOne(level, id);
      if (!read) continue;
      left -= 1;
      const one = await describe(level, id, read);
      if (read.state === "usable") {
        taken.add(id);
        if (above && await isThere(above, id)) one.hides = { at: above.at, path: `${CHARACTERS_DIR}/${id}` };
      }
      characters.push(one);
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
const isThere = async (level: HeldLevel, id: string): Promise<boolean> => (await level.look([CHARACTERS_DIR, id, CHARACTER_MANIFEST])).is !== "missing";

async function describe(level: HeldLevel, id: string, read: Read): Promise<SeenCharacter> {
  const folder = [CHARACTERS_DIR, id];
  const one: SeenCharacter = {
    id, at: level.at, path: folder.join("/"), state: read.state, name: null, summary: null, nature: null, status: null, voice: null,
    tags: [], documents: [], forms: [], hides: null, problems: read.state === "usable" ? [] : [read.problem],
  };
  if (read.state !== "usable") return one;
  const { manifest } = read;
  Object.assign(one, {
    name: manifest.name, summary: manifest.summary ?? null, nature: manifest.nature ?? null, status: manifest.status ?? null,
    voice: manifest.voice?.profile ?? null, tags: manifest.tags ?? [],
  });
  for (const as of ["identity", "backstory", "performance"] as const) {
    const said = manifest.documents?.[as];
    const file = said === undefined ? null : await level.file(folder, said, one.problems);
    if (file) one.documents.push({ as, file });
  }
  const worn = defaultFormOf(manifest);
  for (const form of level.reading.first("forms", manifest.forms ?? [])) one.forms.push(await describeForm(level, folder, form, form === worn));
  return one;
}

async function describeForm(level: HeldLevel, folder: readonly string[], form: CharacterForm, isDefault: boolean): Promise<FormSeen> {
  const current = currentReleaseOf(form);
  const releases: CharacterRelease[] = [];
  for (const release of level.reading.first("releases", form.releases ?? [])) releases.push(await describeRelease(level, folder, release, release === current));
  return {
    id: form.id, medium: form.medium, mediumNote: form.mediumNote ?? null, title: form.title ?? null, description: form.description ?? null,
    can: form.can ?? null, isDefault, current: current?.id ?? null, releases,
  };
}

// ── A release ───────────────────────────────────────────────────────────────

async function describeRelease(level: HeldLevel, character: readonly string[], release: FormRelease, current: boolean): Promise<CharacterRelease> {
  const names = namesOf(release.path);
  const folder = [...character, ...(names ?? [])];
  const path = names ? folder.join("/") : character.join("/");
  const one: CharacterRelease = {
    id: release.id, path, current, state: "not-read", tree: release.tree, createdAt: release.createdAt ?? null, note: release.note ?? null,
    licence: release.licence ?? null, madeWith: release.madeWith ?? [], entry: null, preview: null, clips: [], sheets: [], face: null, record: null, problems: [],
  };
  if (!names) {
    one.problems.push(level.problem("name", path, `the release "${release.id}" is recorded at a path that is not one of the character's folder`));
    return one;
  }
  const look = await level.look(folder);
  if (look.is !== "folder") {
    if (look.is === "missing") one.state = "missing";
    one.problems.push(look.is === "file" ? level.problem("not-regular", path, `${path} is a file, where a folder should be`) : level.problemOf(path, look));
    return one;
  }
  one.state = "there";
  const record = await releasedRecord(level, folder, one.problems);
  const entry = textOf(record?.["entry"]) ?? release.entry;
  if (entry !== undefined) one.entry = await level.file(folder, entry, one.problems);
  if (record) await describeRecord(level, folder, record, one);
  one.preview = await previewOf(level, folder, record, one);
  return one;
}

/** The release's form.json, when it has one that is one: read as pva_release_model's own reader takes it. */
async function releasedRecord(level: HeldLevel, folder: readonly string[], problems: ReadProblem[]): Promise<Record<string, unknown> | null> {
  const names = [...folder, RELEASED_FORM_FILE];
  const read = await level.json(names);
  if (!read) return null;
  if ("wrong" in read) {
    problems.push(read.wrong);
    return null;
  }
  if (read.doc["version"] === 1 && typeof read.doc["entry"] === "string" && Array.isArray(read.doc["clips"])) return read.doc;
  problems.push(level.problem("invalid", names.join("/"), `${names.join("/")} is not a released form's record: its version, its entry or its clips are not there`));
  return null;
}

async function describeRecord(level: HeldLevel, folder: readonly string[], record: Record<string, unknown>, one: CharacterRelease): Promise<void> {
  const file = (path: unknown): Promise<HeldFile | null> => level.file(folder, path, one.problems);
  const given = (path: unknown): Promise<HeldFile | null> => (path === undefined || path === null ? Promise.resolve(null) : file(path));
  for (const clip of listOf(record["clips"]).map(recordOf)) {
    const name = textOf(clip?.["name"]);
    const at = clip && name ? await file(clip["file"]) : null;
    if (clip && name && at) one.clips.push({ name, file: at, seconds: numberOf(clip["seconds"]), travel: numberOf(clip["travel"]), made: textOf(clip["made"]), sheet: await given(clip["sheet"]) });
  }
  const sheet = recordOf(record["sheet"]);
  for (const path of [sheet?.["poses"], sheet?.["report"]]) {
    const at = await given(path);
    if (at) one.sheets.push(at);
  }
  const face = recordOf(record["face"]);
  const dir = namesOf(face?.["dir"]);
  const layer = face && dir ? await file(`${dir.join("/")}/face.json`) : null;
  if (face && dir && layer) one.face = { path: [...folder, ...dir].join("/"), layer, sheet: await given(face["sheet"]), picture: await given(face["picture"]), found: textOf(face["found"]) };

  const size = listOf(record["size"]).map(numberOf);
  const skeleton = recordOf(record["skeleton"]);
  const from = recordOf(record["from"]);
  const [channel, series, episode, path] = ["channel", "series", "episode", "path"].map((key) => textOf(from?.[key]));
  one.record = {
    path: [...folder, RELEASED_FORM_FILE].join("/"), medium: textOf(record["medium"]), faces: textOf(record["faces"]),
    size: size.length === 3 && size.every((side) => side !== null) ? (size as number[]) : null,
    skeleton: skeleton && { joints: countOf(skeleton["joints"]), kind: textOf(skeleton["kind"]) },
    leftOut: listOf(record["leftOut"]).flatMap((left) => {
      const [name, why] = [textOf(recordOf(left)?.["name"]), textOf(recordOf(left)?.["why"])];
      return name && why ? [{ name, why }] : [];
    }),
    from: channel && series && episode && path ? { channel, series, episode, path } : null, madeAt: textOf(record["madeAt"]),
  };
}

const isPicture = (file: HeldFile | null): file is HeldFile => file !== null && file.there && (file.contentType ?? "").startsWith("image/");

/** A picture to show a release by: the preview released with it, its poses, the picture it was made from, its entry, or the first picture of its folder. */
async function previewOf(level: HeldLevel, folder: readonly string[], record: Record<string, unknown> | null, one: CharacterRelease): Promise<HeldFile | null> {
  const released = listOf(record?.["files"]).map((kept) => textOf(recordOf(kept)?.["file"]) ?? "");
  const named = (start: string) => released.find((path) => path.startsWith(start));
  for (const path of [named("reference/preview."), textOf(recordOf(record?.["sheet"])?.["poses"]), named("reference/picture.")]) {
    const file = path ? await level.file(folder, path, []) : null;
    if (isPicture(file)) return file;
  }
  if (isPicture(one.entry)) return one.entry;
  if (one.entry !== null) return null;
  for (const { name, is } of (await level.names(folder)).found) {
    if (is !== "file" || name.startsWith(".")) continue;
    if (!/\.(?:png|jpe?g|webp|gif|svg)$/i.test(name)) continue;
    const file = await level.file(folder, name, []);
    if (isPicture(file)) return file;
  }
  return null;
}

// ── The cast ────────────────────────────────────────────────────────────────

export interface CastOptions {
  /** A file's SHA-256, in hexadecimal: remembered by whoever gives it while the file stays the same. */
  hashOf: (file: string) => Promise<string>;
  ceilings?: Ceilings;
}

/** What of a release's files could be told: their state beside the record, or why it is not known. */
type FilesRead = { state: ReleaseState } | { unknown: string };

/** Who plays what in a series or a film: CastRead. Null at a channel, which has no cast. */
export async function castRead(root: string, asked: CastingLevel, { hashOf, ceilings }: CastOptions): Promise<CastRead | null> {
  const production = productionAt(root, asked);
  if (!production) return null;
  const reading = new HeldReading(ceilings);
  const own = castingOwners(production)[0]!;
  const level = await reading.level(levelOf(root, own), folderOf(root, own));
  const answer: CastRead = { at: level.at, path: CAST_MANIFEST, exists: true, roles: [], problems: reading.problems, limits: reading.limits };

  const look = await level.look([CAST_MANIFEST]);
  if (look.is === "missing") return { ...answer, exists: false };
  if (look.is !== "file") {
    reading.beside(look.is === "folder" ? level.problem("not-regular", CAST_MANIFEST, `${CAST_MANIFEST} is a folder, where a file should be`) : level.problemOf(CAST_MANIFEST, look));
    return answer;
  }
  const text = await level.text([CAST_MANIFEST], look);
  if ("problem" in text) {
    reading.beside(level.problem(text.problem, CAST_MANIFEST, text.message));
    return answer;
  }
  const { cast, problems } = castFrom(() => text.text);
  if (!cast) {
    reading.beside(level.problem("invalid", CAST_MANIFEST, `the cast cannot be read: ${problems.map((p) => `${p.path} ${p.message}`).slice(0, 4).join("; ").slice(0, 1000)}`));
    return answer;
  }

  const casting = new Casting(root, production, reading, hashOf);
  for (const role of reading.first("roles", cast.roles)) answer.roles.push(await casting.member(role));
  return answer;
}

/** One reading of the characters a cast names: each record, and each release, once. */
class Casting {
  private readonly levels = new Map<string, Promise<HeldLevel>>();
  private readonly read = new Map<string, Promise<Read | null | CastError>>();
  private readonly files = new Map<string, Promise<FilesRead>>();

  constructor(private readonly root: string, private readonly production: Production, private readonly reading: HeldReading, private readonly hashOf: CastOptions["hashOf"]) {}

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

  async member(role: ResolvedRole["role"]): Promise<CastMember> {
    const { owners, id } = ownersAsked(this.production, role.character);
    const read = new Map<string, Read | null | CastError>();
    for (const owner of owners) read.set(owner.join("/"), await this.character(owner, id));

    // The first that was not read, when the search came to it: which character is meant is then not known.
    const unread: { problem: ReadProblem | null } = { problem: null };
    const found = findCharacterBy(this.production, role.character, (owner) => {
      const one = read.get(owner.join("/"));
      if (one instanceof CastError) throw one;
      if (one?.state === "not-read") unread.problem ??= one.problem;
      return one && one.state !== "not-read" ? one.stored : { manifest: null, exists: false, dir: "", problems: [] };
    });
    if (unread.problem) return this.said(judgeRole(role, { missing: "" }), null, unread.problem.message);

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

  private said(judged: ResolvedRole, at: { level: HeldLevel; found: FoundCharacter } | null, notChecked?: string): CastMember {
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
    const look = await level.look(folder);
    if (look.is === "missing" || look.is === "file") return { state: "missing" };
    if (look.is !== "folder") return { unknown: level.problemOf(folder.join("/"), look).message };
    const files: { names: string[]; bytes: number }[] = [];
    const walk = async (names: readonly string[]): Promise<string | null> => {
      const { found, whole } = await level.names(names);
      if (!whole) return `the names in ${names.join("/")} could not all be read`;
      for (const { name, is } of found) {
        if (!isReleased(name) || is === "not-regular") continue;
        const here = [...names, name];
        const what = await level.look(here);
        if (what.is === "folder") {
          const why = await walk(here);
          if (why !== null) return why;
        } else if (what.is === "file") {
          if (!this.reading.take("hashed-bytes", what.bytes)) return "there is more to compare than one reading compares";
          files.push({ names: here, bytes: what.bytes });
        } else return level.problemOf(here.join("/"), what).message;
      }
      return null;
    };
    const why = await walk(folder);
    if (why !== null) return { unknown: why };
    if (files.length === 0) return { state: "missing" };
    try {
      const hashed: { path: string; sha256: string; bytes: number }[] = [];
      for (const { names, bytes } of files) hashed.push({ path: names.slice(folder.length).join("/"), sha256: await this.hashOf(level.place(names)), bytes });
      return { state: stateOfTree(treeOf(hashed), release) };
    } catch {
      return { unknown: `the files of ${folder.join("/")} could not all be read` };
    }
  }
}
