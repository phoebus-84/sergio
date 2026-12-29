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

const names = (of: keyof typeof RENDER_CACHES) => {
  const [top, cache] = RENDER_CACHES[of].split("/") as [string, string];
  return [[top], [top, cache], ...RENDER_CACHE_KINDS.map((kind) => [top, cache, kind])];
};
/** The first of the folders that is there and is none: a link or a file, by its place in the episode. */
const notAFolder = (dir: string, of: keyof typeof RENDER_CACHES) => names(of).find((place) => lstatSync(join(dir, ...place), { throwIfNoEntry: false })?.isDirectory() === false)?.join("/");

/** One of those folders is a link, or a file: nothing was drawn. The application does not always take one away, so it says where that is done. */
class RenderCacheRefused extends EngineFolderRefused {
  constructor(place: string) {
    super(place);
    this.message = `${place} is not a folder of its own: it is a link, or a file, where what is drawn is kept. Nothing was drawn. Take it away on the disk, and ask again`;
  }
}

/** One of those folders became a link while something was drawn: what was kept meanwhile may be elsewhere, and what was drawn is not to be vouched for. */
export class RenderCacheMoved extends Error {
  readonly code = "ENGINE_FOLDER";
  constructor(readonly place: string) {
    super(`${place} became a link, or a file, while it was drawn: what was kept of the drawing may be where it leads, and what was drawn is not put in place. Take it away on the disk, and render again`);
    this.name = "RenderCacheMoved";
  }
}

/** Asked again once it is drawn, of what `renderCacheOf` answered for: throws RenderCacheMoved. It tells that a folder became a link; it does not keep one from becoming it. */
export function requireSameCache(dir: string, of: keyof typeof RENDER_CACHES = "render"): void {
  const place = notAFolder(dir, of);
  if (place !== undefined) throw new RenderCacheMoved(place);
}

/** The folder where the renders of the episode at `dir` keep what they draw, or its sections; EngineFolderRefused, in words and by its place in the episode, when a name of it is a link or a file. */
export function renderCacheOf(dir: string, of: keyof typeof RENDER_CACHES = "render"): string {
  const place = notAFolder(dir, of);
  if (place !== undefined) throw new RenderCacheRefused(place);
  return join(dir, ...RENDER_CACHES[of].split("/"));
}
