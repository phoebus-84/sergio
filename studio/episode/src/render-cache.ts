// ---------------------------------------------------------------------------
// Where what is drawn for an episode is kept, for the next render to take
// ---------------------------------------------------------------------------
// The composer writes there by itself, past the doors, and makes what is not
// there. The folder is the engine's (contracts engine-records.mjs), as
// `.making/` is, so none of the names on the way, nor a kind of thing kept, may
// be a link: it would write, or read, wherever that leads. Asked before the
// composer is, and before a machine is paid for that would draw for it.
// ---------------------------------------------------------------------------

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { RENDER_CACHE_KINDS, RENDER_CACHES } from "@studio/contracts/src/engine-records.mjs";

/** The folder where the renders of the episode at `dir` keep what they draw, or its sections; EngineFolderRefused, in words and by its place in the episode, when a name of it is a link or a file. */
export function renderCacheOf(dir: string, of: keyof typeof RENDER_CACHES = "render"): string {
  const [top, cache] = RENDER_CACHES[of].split("/") as [string, string];
  for (const names of [[top], [top, cache], ...RENDER_CACHE_KINDS.map((kind) => [top, cache, kind])]) {
    const there = lstatSync(join(dir, ...names), { throwIfNoEntry: false });
    if (there && !there.isDirectory()) throw new EngineFolderRefused(names.join("/"));
  }
  return join(dir, top, cache);
}
