// What changes a character or a cast, in the history of the channel or the
// series whose it is (contracts kept-in-one-go.mjs). A film's are written as
// they were: its history does not say them.

import { join } from "node:path";
import { CAST_MANIFEST, CHARACTERS_DIR } from "@studio/contracts/src/character.mjs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
import { ownerDir, productionDir, type Owner, type Production } from "./owners.js";

/** Change the character `id` of an owner, its releases included, by `work`, which writes at once. */
export const inCharacter = async <T>(root: string, owner: Owner, id: string, work: () => T): Promise<T> =>
  keptInOneGo(root, ownerDir(root, owner), [join(CHARACTERS_DIR, id)], work);

/** Change a production's cast by `work`, which writes at once. */
export const inCast = async <T>(root: string, production: Production, work: () => T): Promise<T> =>
  keptInOneGo(root, productionDir(root, production), [CAST_MANIFEST], work);
