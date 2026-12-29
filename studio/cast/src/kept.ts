// What changes a character, in the history of the channel or the series whose
// it is (contracts kept-in-one-go.mjs). A film's is written as it was: its
// history does not say it. A cast is kept by what writes it (casting.ts).

import { join } from "node:path";
import { CHARACTERS_DIR } from "@studio/contracts/src/character.mjs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
import { ownerDir, type Owner } from "./owners.js";

/** Change the character `id` of an owner, its releases included, by `work`, which writes at once. */
export const inCharacter = async <T>(root: string, owner: Owner, id: string, work: () => T): Promise<T> =>
  keptInOneGo(root, ownerDir(root, owner), [join(CHARACTERS_DIR, id)], work);
