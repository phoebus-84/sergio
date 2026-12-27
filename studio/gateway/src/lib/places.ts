// Where things are on the machine the gateway runs on, which its answers do
// not say: a file of the library is named from the library's top, and the home
// folder of whoever runs the gateway as `~`. For words that came from somewhere
// else (an error of the system's, of a program) and for the few fields that
// hold a place. Never for a file's text, which is served as it is.

import { homedir } from "node:os";
import { isAbsolute, sep } from "node:path";
import { withoutLibraryPlace } from "@studio/agent/mcp/answer-size.mjs";

/** A value whose texts say neither where a library is nor where the home folder is. */
export function withoutPlaces<T>(value: T, roots: readonly string[], home: string = homedir()): T {
  const libraryLess = roots.reduce((out, root) => withoutLibraryPlace(out, root), value);
  // A home at the top of the disk says nothing of anybody, and is in every place.
  if (!isAbsolute(home) || home === sep) return libraryLess;
  const named = new RegExp(`(^|[^\\w.~-])${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g");
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return item.replace(named, "$1~");
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]));
    return item;
  };
  return walk(libraryLess) as T;
}

/** A place in the library as an answer says it, from the library's top; null for one that is not in it, which has no name there. */
export function placeInLibrary(place: string, root: string): string | null {
  const said = withoutLibraryPlace(place, root);
  return isAbsolute(said) ? null : said.split(sep).join("/");
}
