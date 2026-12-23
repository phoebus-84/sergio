// ---------------------------------------------------------------------------
// The one guard of the names that address a unit
// ---------------------------------------------------------------------------
// The layout joins the names it is given: `..` climbs, and a name that is a
// link leads where it leads. So whoever is handed names by a caller holds them
// by this before a path is made of them: the gateway's hook, for every route
// (studio/gateway/src/workspace/unit-address.ts), and the studio's tools, for
// every tool registered (studio/agent/src/unit-params.ts).
//
// What a name may be is what a folder of the library may be called, not what
// the studio calls the ones it makes: a slug is asked of a name to make
// something of, by whoever makes it, and a folder a person made by hand
// (`Vol. 2`, `Caffè`) is addressed as it is. Where the name leads is the path
// guard's to say (path-guard.mjs, #280): this asks it, and has no reading of
// a link of its own.
// ---------------------------------------------------------------------------

import { SELF, UnitNameError, channelPath, episodePath, seriesPath, sourcePath } from "./layout.mjs";
import { realPlaceWithin } from "./path-guard.mjs";

/** The code of a name that no folder of the library has: a separator, `..`, a leading `.` or `_`, nothing at all. */
export const UNIT_NAME = "UNIT_NAME";
/** The code of a name whose folder is, through a link, outside the library. */
export const UNIT_OUTSIDE = "UNIT_OUTSIDE";

/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export function isName(name) {
  return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[/\\\u0000]/.test(name);
}

/** The words for each of a unit's names: a film's is a channel's, its scene a series', its shot an episode's. */
const WORDS = Object.freeze({
  channel: Object.freeze(["channel", "film", "project", "owner"]),
  series: Object.freeze(["series", "scene"]),
  episode: Object.freeze(["episode", "shot"]),
  source: Object.freeze(["source"]),
});
const UNIT_WORDS = new Set([...WORDS.channel, ...WORDS.series, ...WORDS.episode]);

/** Whether a parameter so called names a unit, or a level above one. */
export const namesUnit = (word) => UNIT_WORDS.has(word);

const LEVELS = Object.freeze(["channel", "series", "episode", "source"]);

/** A name as a refusal says it: never a control character, never at length. */
const said = (name) => JSON.stringify(typeof name === "string" && name.length > 80 ? `${name.slice(0, 80)}…` : name);

/**
 * Hold the names of a unit, or of a level above one, to the library: each is
 * one folder's name, and each level's folder really is in the library, links
 * followed. Throws a UnitNameError, which says the name and never where it
 * leads. A level that is not there passes: what is missing is for whoever
 * looks for it to say, and so is a shot named without its scene.
 *
 * `source` is a channel's shared material, beside its series (ADR-0035).
 */
export async function guardUnitNames(root, unit) {
  for (const level of LEVELS) {
    const name = unit[level];
    if (name === undefined) continue;
    // `_` is a film's level itself (ADR-0050): it is no project's name.
    const self = name === SELF && (level === "series" || level === "episode");
    if (!isName(name) || name.startsWith(".") || (name.startsWith("_") && !self)) {
      throw new UnitNameError(UNIT_NAME, `${said(name)} is no name of a unit: one folder's name, without a slash, a backslash or \`..\`, that does not begin with \`.\` or \`_\``);
    }
  }
  const { channel, series, episode, source } = unit;
  if (channel === undefined) return;
  const places = [[channel, () => channelPath(root, channel)]];
  if (series !== undefined) places.push([series, () => seriesPath(root, channel, series)]);
  // A shot named without its scene has no place: the layout's refusal, made by whoever asks it for one.
  if (series !== undefined && episode !== undefined && !(series === SELF && episode !== SELF)) places.push([episode, () => episodePath(root, channel, series, episode)]);
  if (source !== undefined) places.push([source, () => sourcePath(root, channel, source)]);
  for (const [name, place] of places) {
    if (!(await realPlaceWithin(root, place())).inside) {
      throw new UnitNameError(UNIT_OUTSIDE, `${said(name)} is no unit of the library: its folder is a link that leads outside`);
    }
  }
}

/**
 * The same of whatever units a request's or a tool's parameters name, by
 * whichever words. Every word given is held: where two name one level (a tool
 * that takes a channel or a film, given both) neither stands for the other.
 */
export async function guardNamedUnits(root, params) {
  const given = (level) => {
    const names = WORDS[level].map((word) => params[word]).filter((name) => name !== undefined && name !== null);
    return names.length > 0 ? names : [undefined];
  };
  for (const channel of given("channel")) {
    for (const series of given("series")) {
      for (const episode of given("episode")) {
        for (const source of given("source")) await guardUnitNames(root, { channel, series, episode, source });
      }
    }
  }
}
