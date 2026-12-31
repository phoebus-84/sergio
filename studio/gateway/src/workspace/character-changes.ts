// ---------------------------------------------------------------------------
// A character made, changed, and copied into a series by a person (ADR-0134)
// ---------------------------------------------------------------------------
// What a change makes of a character is @studio/cast's to say, by the
// functions the agent's tools call, and so is how it is written: in the history
// of the channel, the series or the film whose it is. What is here is how it is
// read before: through a HeldReading, as the characters a level sees are.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  CastError, CharacterMoved, assertSlug, changedCharacter, characterDir, damaged, heldText, isPlaceTaken, isSame, makeCharacter, ownerDir, ownerLabel, placeCopy, placeTaken, stateOfTree, treeOf, writeCharacter,
  type CharacterPatch, type CreateCharacterInput, type KeptOptions, type Owner,
} from "@studio/cast";
import type { CharacterChange, CharacterChanged, CharacterCreation, ReadProblem } from "@studio/contracts/bindings/ts/character-answers.ts";
import { CHARACTERS_DIR, CHARACTER_MANIFEST } from "@studio/contracts/src/character.mjs";
import { revisionOfFile } from "@studio/contracts/src/file-revisions.mjs";
import { withStaging } from "@studio/contracts/src/unit-outputs.mjs";
import { describe, folderOf, hiddenBy, isThere, levelOf, ownersSeen, readOne, releasedFiles, shell, textApart, type CastingLevel, type Read, type ReadOptions } from "./characters.js";
import { HeldReading, namesOf, type HeldLevel } from "./held-reading.js";

/** The record of a character could not be read as it is to be written again. Nothing was written. */
export class CharacterNotRead extends Error {
  constructor(readonly problem: ReadProblem, whatOfIt = "The character was not changed") {
    super(`${problem.message}. ${whatOfIt}`);
    this.name = "CharacterNotRead";
  }
}

/** The path of a character's record in its level's folder. */
export const recordPath = (id: string): string => `${CHARACTERS_DIR}/${id}/${CHARACTER_MANIFEST}`;

/** The level asked, and the one above it when there is one, looked at anew. */
async function levelsOf(root: string, asked: CastingLevel, { ceilings, signal, person }: ReadOptions): Promise<{ reading: HeldReading; owner: Owner; level: HeldLevel; above: HeldLevel | undefined }> {
  const reading = new HeldReading(ceilings, signal, person);
  const owners = ownersSeen(root, asked);
  const [level, above] = await Promise.all(owners.map((owner) => reading.level(levelOf(root, owner), folderOf(root, owner))));
  return { reading, owner: owners[0]!, level: level!, above };
}

/** A character as `GET {level}/characters` says it, of what was just written: its folder is looked at after. */
async function said(root: string, asked: CastingLevel, id: string, { manifest, revision }: { manifest: Extract<Read, { state: "usable" }>["manifest"]; revision: string }, options: ReadOptions): Promise<CharacterChanged> {
  const { reading, level, above } = await levelsOf(root, asked, options);
  const character = shell(level, id, { state: "usable", stored: { manifest, exists: true, dir: "", problems: [] }, manifest, revision, written: 0, isDamaged: false });
  character.hides = await hiddenBy(above, id);
  await describe(level, character, manifest);
  return { character, problems: reading.problems, limits: reading.limits };
}

/** Refuse a file, or a pipe, that is where the level has the folder of its characters. */
async function refuseFileThere(level: HeldLevel, whatOfIt: string): Promise<void> {
  const { is } = await level.look([CHARACTERS_DIR]);
  if (is !== "file" && is !== "not-regular") return;
  throw new CharacterNotRead(level.problem("not-regular", CHARACTERS_DIR, `${CHARACTERS_DIR} is ${is === "file" ? "a file" : "no folder"}, where the folder of the characters goes`), whatOfIt);
}

/** Make a character of the level asked, for a person. Throws CharacterNotRead, and a CastError. */
export async function makeAsked(root: string, asked: CastingLevel, { voice, ...input }: CharacterCreation, kept: KeptOptions, options: ReadOptions): Promise<CharacterChanged> {
  const { owner, level } = await levelsOf(root, asked, options);
  await refuseFileThere(level, "Nothing was made");
  const made = await makeCharacter(root, owner, { ...input as Omit<CreateCharacterInput, "voice">, ...(voice === undefined ? {} : { voice: { profile: voice } }) }, kept);
  return said(root, asked, input.id, made, options);
}

/** Change a character of the level asked, for a person, on the state they read. Throws CharacterNotRead, CharacterMoved (@studio/cast), and a CastError. */
export async function changeAsked(root: string, asked: CastingLevel, id: string, { expectedRevision, voice, ...change }: CharacterChange, kept: KeptOptions, options: ReadOptions): Promise<CharacterChanged> {
  assertSlug("the character's id", id);
  const { reading, owner, level, above } = await levelsOf(root, asked, options);
  characterDir(root, owner, id); // an owner whose name the engine takes
  const read = await readOne(level, id, true);
  if (!read) {
    const more = above && await isThere(above, id) ? `. The one it sees is of the level above, and is changed there` : "";
    throw new CastError(`${ownerLabel(owner)} has no character "${id}" of its own${more}`, "no-character");
  }
  if (read.revision === null) throw new CharacterNotRead((read as Extract<Read, { state: "not-read" }>).problem);
  if (read.revision !== expectedRevision) throw new CharacterMoved(read.revision);
  if (read.state === "broken") throw new CastError(`${read.problem.path}: ${read.problem.message}. It was left as it is`, "invalid-character", read.stored.problems);
  if (read.state !== "usable") throw new CharacterNotRead(read.problem);
  if (read.isDamaged) throw new CharacterNotRead(level.problem("unreadable", recordPath(id), damaged(recordPath(id))));

  const { manifest } = read;
  if (change.form && !manifest.forms?.some((form) => form.id === change.form!.id)) {
    throw new CastError(`${manifest.name} has no form "${change.form.id}" (it has: ${(manifest.forms ?? []).map((form) => form.id).join(", ") || "none"})`, "no-form");
  }
  const next = changedCharacter(manifest, { ...change as CharacterPatch, ...(voice === undefined ? {} : { voiceProfile: voice }) });
  if (isSame(next, manifest)) return said(root, asked, id, { manifest, revision: read.revision }, options);
  const text = await textApart("character", next, { length: read.written, waitMs: reading.ceilings.waiting, signal: options.signal });
  const revision = await writeCharacter(root, owner, id, read.revision, heldText("character", text, "the descriptions of its forms, the notes of its releases or its metadata: its three texts are files of their own"), kept);
  return said(root, asked, id, { manifest: next, revision }, options);
}

/** The SHA-256 of a file, in hexadecimal, read without holding the process. */
async function sha256Of(file: string, signal: AbortSignal | undefined): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash, { signal });
  return hash.digest("hex");
}

/**
 * Give a series its own copy of its channel's character, or a scene of its film's, for a person who read the
 * other at `expectedRevision`: the record to the letter, the files it names, and its releases, whose files are held
 * to the hash on record as they are copied. So a role that names the character by its id, and pinned one of them, has
 * the same from the copy. Null at a channel or a film, which has no level above. Throws as `changeAsked` does.
 */
export async function copyAsked(root: string, asked: CastingLevel, id: string, expectedRevision: string, kept: KeptOptions, options: ReadOptions): Promise<CharacterChanged | null> {
  assertSlug("the character's id", id);
  const { owner, level, above } = await levelsOf(root, asked, options);
  const from = ownersSeen(root, asked)[1];
  if (!above || !from) return null;
  const notRead = (problem: ReadProblem) => new CharacterNotRead(problem, "Nothing was copied");
  const folder = [CHARACTERS_DIR, id];
  const place = characterDir(root, owner, id);
  await refuseFileThere(level, "Nothing was copied");
  const own = await level.look(folder);
  if (own.is !== "missing" && own.is !== "folder" && own.is !== "file") throw notRead(level.problemOf(folder.join("/"), own));
  if (isPlaceTaken(place)) throw placeTaken(owner, id);

  const read = await readOne(above, id);
  if (!read) throw new CastError(`${ownerLabel(from)} has no character "${id}" to copy`, "no-character");
  if (read.revision === null) throw notRead((read as Extract<Read, { state: "not-read" }>).problem);
  if (read.revision !== expectedRevision) throw new CharacterMoved(read.revision);
  if (read.state === "broken") throw new CastError(`${read.problem.path} of ${ownerLabel(from)}: ${read.problem.message}. Nothing was copied`, "invalid-character", read.stored.problems);
  if (read.state !== "usable") throw notRead(read.problem);
  const { manifest } = read;

  await withStaging(ownerDir(root, owner), async (staging) => {
    const made = join(staging, id);
    const copied = new Set<string>();
    /** Copy one file of the character, by its names in the level above. */
    const copy = async (names: readonly string[]): Promise<string> => {
      options.signal?.throwIfAborted();
      const to = join(made, ...names.slice(folder.length));
      if (copied.has(to)) return to;
      await mkdir(dirname(to), { recursive: true });
      if (!(await above.copy(names, to))) throw notRead(above.problem("link", names.join("/"), `${names.join("/")} is behind a symbolic link: it is not followed`));
      copied.add(to);
      return to;
    };
    // The record that was copied is the one that was read, whatever the other says by the time the copy has its place.
    const copiedAt = await revisionOfFile(await copy([...folder, CHARACTER_MANIFEST]));
    if (copiedAt !== expectedRevision) throw new CharacterMoved(copiedAt);
    for (const said of [...Object.values(manifest.documents ?? {}), manifest.voice?.motif, manifest.likeness?.evidence]) {
      const names = said === undefined ? null : namesOf(said);
      if (!names) continue;
      const path = [...folder, ...names].join("/");
      const look = await above.look([...folder, ...names]);
      if (look.is === "file") {
        if (!above.reading.take("hashed-bytes", look.bytes)) throw notRead(above.problem("not-read", path, `${path} is more than one copy takes, with the rest of the character`));
        await copy([...folder, ...names]);
      } else if (look.is !== "missing" && look.is !== "folder") throw notRead(above.problemOf(path, look));
    }
    for (const form of manifest.forms ?? []) for (const release of form.releases ?? []) {
      const names = namesOf(release.path);
      const files = names ? await releasedFiles(above, [...folder, ...names]) : { unknown: `it is recorded at ${release.path}, which is not a folder that is read` };
      if ("unknown" in files) throw notRead(above.problem("not-read", folder.join("/"), `the release "${release.id}" of "${form.id}" could not be read whole: ${files.unknown}`));
      const hashed: { path: string; sha256: string; bytes: number }[] = [];
      for (const { names: file, bytes } of files) hashed.push({ path: file.slice(folder.length + names!.length).join("/"), sha256: await sha256Of(await copy(file), options.signal), bytes });
      if (hashed.length === 0 || stateOfTree(treeOf(hashed), release) !== "as-released") {
        throw new CastError(`the release "${release.id}" of "${form.id}" of ${ownerLabel(from)}/${id} ${hashed.length === 0 ? "is not there" : "is not what was released"}: its files are put back first, or there would be a copy that no role can have. Nothing was copied`, "release-changed");
      }
    }
    await placeCopy(root, owner, from, id, expectedRevision, made, kept);
  });
  return said(root, asked, id, { manifest, revision: expectedRevision }, options);
}
