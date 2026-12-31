// What changes a character, in the history of the channel, the series or the
// film whose it is (contracts kept-in-one-go.mjs). A cast is kept by what
// writes it (casting.ts).
//
// The agent's tools do any of characters.ts and forms.ts in it (`inCharacter`).
// A person's change is made on what was read before, by one that follows no link,
// and is written only while the file is as it was read (ADR-0134).

import { lstatSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CHARACTERS_DIR, CHARACTER_MANIFEST } from "@studio/contracts/src/character.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { putMade, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { CHARACTER_FILES, createCharacter, writeRecord, type CreateCharacterInput, type CreateResult } from "./characters.js";
import { CastError, characterDir, ownerDir, ownerLabel, unitOf, type Owner } from "./owners.js";
import { LONGEST } from "./record-reader.js";

export interface KeptOptions { /** Of the record it makes: what that is a copy of, said in the history. */ copiedFrom?: { channel: string; path: string; revision: string } | undefined; /** Told of what the history could not say: the console by default. */ warn?: ((message: string) => void) | undefined }

/** Change the character `id` of an owner, its releases included, by `work`, which writes at once. */
export const inCharacter = async <T>(root: string, owner: Owner, id: string, work: () => T, { warn, copiedFrom }: KeptOptions = {}): Promise<T> =>
  keptInOneGo(root, ownerDir(root, owner), [join(CHARACTERS_DIR, id)], work, { unit: unitOf(root, owner), ...(copiedFrom ? { copied: { path: `${CHARACTERS_DIR}/${id}/${CHARACTER_MANIFEST}`, from: copiedFrom } } : {}), ...(warn ? { warn } : {}) });

/** A character is not at the state a change of it was asked against; `current`, the one it is at. Nothing was written. */
export class CharacterMoved extends CastError {
  constructor(readonly current: string | null) {
    super(current === null ? "The character is not there any more, or cannot be read: read the characters again" : "The character changed since it was read: read it again and repeat the change", "stale");
    this.name = "CharacterMoved";
  }
}

const isThere = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Refuse a link below the owner's folder on the way to a file of a character, or at it: nothing of a person's change goes through one. */
function refuseLinks(root: string, owner: Owner, file: string): void {
  const base = ownerDir(root, owner);
  let at = base;
  for (const name of relative(base, file).split(sep)) {
    at = join(at, name);
    if (isThere(at)?.isSymbolicLink()) throw new CastError(`${relative(base, at).split(sep).join("/")} is a symbolic link: nothing is written through one`, "link");
  }
}

/** The state a character's record is at; null when there is none that can be read. */
function stateNow(file: string): string | null {
  try {
    return revisionOf(readRegularFileSync(file, { maxBytes: LONGEST }));
  } catch {
    return null;
  }
}

/** Make a character, its record and its three texts; refused where there is one, whatever its record is worth (`character-exists`). A text that is there already stays. Answers the state its record is at. */
export const makeCharacter = (root: string, owner: Owner, input: CreateCharacterInput, kept?: KeptOptions): Promise<CreateResult & { revision: string }> =>
  inCharacter(root, owner, input.id, () => {
    const dir = characterDir(root, owner, input.id);
    const file = join(dir, CHARACTER_MANIFEST);
    const taken = () => new CastError(`${ownerLabel(owner)} already has a character "${input.id}": it is left as it is. Change it, or give the new one another id`, "character-exists");
    const there = isThere(dir);
    if (there && !there.isDirectory() && !there.isSymbolicLink()) throw taken();
    for (const name of CHARACTER_FILES) refuseLinks(root, owner, join(dir, name));
    if (isThere(file)) throw taken();
    const made = createCharacter(root, owner, input);
    return { ...made, revision: stateNow(file)! };
  }, kept);

/** Write the record of a character over the one read at `revision`, and only over that one (CharacterMoved). Answers the state it is then at. */
export const writeCharacter = (root: string, owner: Owner, id: string, revision: string, content: Buffer, kept?: KeptOptions): Promise<string> =>
  inCharacter(root, owner, id, () => {
    const file = join(characterDir(root, owner, id), CHARACTER_MANIFEST);
    refuseLinks(root, owner, file);
    const current = stateNow(file);
    if (current !== revision) throw new CharacterMoved(current);
    writeRecord(file, content);
    return revisionOf(content);
  }, kept);

/** Whether anything has a character's place but folders with nothing in them, which an undo leaves. */
export function isPlaceTaken(folder: string): boolean {
  const there = isThere(folder);
  return there !== undefined && (!there.isDirectory() || readdirSync(folder).some((name) => isPlaceTaken(join(folder, name))));
}

/** The refusal of a character where there is one, or something of one. */
export const placeTaken = (owner: Owner, id: string): CastError =>
  new CastError(`${ownerLabel(owner)} already has a folder ${CHARACTERS_DIR}/${id} with something in it: it is left as it is, and nothing was copied`, "character-exists");

/**
 * Give a level its own copy of the character `id` of the level above, `from`, made in the
 * folder `made` of the same disk: whole, by one rename, or not at all. Refused where the level
 * has anything of that id, and where the other is no longer at `revision`.
 */
export const placeCopy = (root: string, owner: Owner, from: Owner, id: string, revision: string, made: string, kept?: KeptOptions): Promise<void> =>
  inCharacter(root, owner, id, () => {
    const folder = characterDir(root, owner, id);
    refuseLinks(root, owner, folder);
    if (isPlaceTaken(folder)) throw placeTaken(owner, id);
    const current = stateNow(join(characterDir(root, from, id), CHARACTER_MANIFEST));
    if (current !== revision) throw new CharacterMoved(current);
    takeFolder(folder);
    try {
      putMade(made, folder, { own: "character" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      throw new CastError(`${ownerLabel(owner)}/${CHARACTERS_DIR} is on another disk than the rest of its level, and a copy is given its place whole, on one: nothing was copied`, "other-disk");
    }
  }, { ...kept, copiedFrom: { channel: ownerLabel(from), path: `${CHARACTERS_DIR}/${id}/${CHARACTER_MANIFEST}`, revision } });
