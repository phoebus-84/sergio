// What changes a character, in the history of the channel, the series or the
// film whose it is (contracts kept-in-one-go.mjs). A cast is kept by what
// writes it (casting.ts).
//
// The agent's tools do any of characters.ts and forms.ts in it (`inCharacter`).
// A person's change is made on what was read before, by one that follows no link,
// and is written only while the file is as it was read (ADR-0133).

import { lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CHARACTERS_DIR, CHARACTER_MANIFEST } from "@studio/contracts/src/character.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { CHARACTER_FILES, createCharacter, type CreateCharacterInput, type CreateResult } from "./characters.js";
import { CastError, characterDir, ownerDir, ownerLabel, unitOf, type Owner } from "./owners.js";
import { LONGEST } from "./record-reader.js";

export interface KeptOptions { /** Told of what the history could not say: the console by default. */ warn?: ((message: string) => void) | undefined }

/** Change the character `id` of an owner, its releases included, by `work`, which writes at once. */
export const inCharacter = async <T>(root: string, owner: Owner, id: string, work: () => T, { warn }: KeptOptions = {}): Promise<T> =>
  keptInOneGo(root, ownerDir(root, owner), [join(CHARACTERS_DIR, id)], work, { unit: unitOf(root, owner), ...(warn ? { warn } : {}) });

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
    for (const name of CHARACTER_FILES) refuseLinks(root, owner, join(dir, name));
    if (isThere(file)) throw new CastError(`${ownerLabel(owner)} already has a character "${input.id}": it is left as it is. Change it, or give the new one another id`, "character-exists");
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
    putFile(file, content);
    return revisionOf(content);
  }, kept);
