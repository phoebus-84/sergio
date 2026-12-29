// Where things are on the machine the gateway runs on, which its answers do
// not say: a file of the library is named from the library's top, one of the
// engine's own from the engine's (`(engine)/…`), and the home folder of whoever
// runs the gateway as `~`. For words that came from somewhere else (an error of
// the system's, of a program, what a tool says) and for the few fields that
// hold a place. Never for a file's text, which is served as it is.

import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { placeIn, withoutLibraryPlace } from "@studio/agent/mcp/answer-size.mjs";

const real = (place: string): string => {
  try {
    return realpathSync(place);
  } catch {
    return place;
  }
};

/** Where the engine is, as it is started and as it is on the disk. */
const ENGINE = (() => {
  const top = resolve(dirname(createRequire(import.meta.url).resolve("@studio/agent/package.json")), "..", "..");
  return [...new Set([top, real(top)])];
})();

/** A value whose texts say neither where a library is nor where the engine or the home folder is. */
export function withoutPlaces<T>(value: T, roots: readonly string[], home: string = homedir(), engine: readonly string[] = ENGINE): T {
  const libraryLess = roots.reduce((out, root) => withoutLibraryPlace(out, root), value);
  // One at the top of the disk says nothing of anybody, and is in every place. The engine first: it may be in the home.
  const named = [...engine.map((place) => [place, "(engine)"] as const), ...[...new Set([home, real(home)])].map((place) => [place, "~"] as const)]
    .filter(([place]) => isAbsolute(place) && place !== sep)
    .map(([place, name]) => [new RegExp(`(^|[^\\w.~-])${placeIn(place)}`, "g"), name] as const);
  const scrub = (text: string): string => named.reduce((out, [place, name]) => out.replace(place, (_whole, before: string) => before + name), text);
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return scrub(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, inner]) => [scrub(key), walk(inner)]));
    return item;
  };
  return walk(libraryLess) as T;
}

/** A place in the library as an answer says it, from the library's top; null for one that is not in it, which has no name there. */
export function placeInLibrary(place: string, root: string): string | null {
  const said = withoutLibraryPlace(place, root);
  return isAbsolute(said) ? null : said.split(sep).join("/");
}
