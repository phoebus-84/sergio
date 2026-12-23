// ---------------------------------------------------------------------------
// The one guard of the names that address a unit (ADR-0097)
// ---------------------------------------------------------------------------
// The layout joins the names it is given, and `..` or a slash in one climbs
// out of the library. So whoever is handed names by a caller holds them by
// this before a path is made of them: the gateway's hook, for every route
// (studio/gateway/src/workspace/unit-address.ts), and the studio's tools, for
// every tool registered (studio/agent/src/unit-params.ts).
//
// What a name may be is what a folder of the library may be called, not what
// the studio calls the ones it makes: a slug is asked of a name to make
// something of, by whoever makes it, and a folder a person made by hand
// (`Vol. 2`, `Caffè`) is addressed as it is. A name so held names an entry of
// its level's folder and nothing else. Where that entry leads is not asked
// here: a unit its owner keeps on another disk, through a link, is a unit, and
// what is read or written through a link is the path guard's to say
// (path-guard.mjs, #280), where it is asked.
// ---------------------------------------------------------------------------

import { SELF, UnitNameError } from "./layout.mjs";

/** The code of a name that is no unit's: a separator, `..`, a NUL, a leading `.` or `_`, nothing at all. */
export const UNIT_NAME = "UNIT_NAME";

/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export function isName(name) {
  return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[/\\\u0000]/.test(name);
}

/** The words that name a project, and those that name a level below one: a film's scene is a series', its shot an episode's. */
const PROJECTS = Object.freeze(["channel", "film", "project", "owner"]);
const BELOW = Object.freeze(["series", "scene", "episode", "shot"]);

/** Whether a parameter so called names a unit, or a level above one. */
export const namesUnit = (word) => PROJECTS.includes(word) || BELOW.includes(word);

/** A name as a refusal says it: never a control character, never at length. */
const said = (name) => JSON.stringify(typeof name === "string" && name.length > 80 ? `${name.slice(0, 80)}…` : name);

/**
 * Hold every name of a unit that a request's or a tool's parameters give, by
 * whichever words: each is one folder's name, and none that the library keeps
 * for itself (a leading `.` or `_`, but for `_`, a film's level itself:
 * ADR-0050). `source`, a channel's shared material (ADR-0035), is one too
 * where `sourceIsUnit` says the parameter means that. Throws a UnitNameError.
 * A name that is not there passes: what is missing is for whoever looks for it
 * to say, and so is a shot named without its scene.
 */
export function guardUnitNames(params, { sourceIsUnit = false } = {}) {
  for (const [word, name] of Object.entries(params)) {
    if (!namesUnit(word) && !(sourceIsUnit && word === "source")) continue;
    if (name === undefined || name === null) continue;
    const self = name === SELF && BELOW.includes(word);
    if (!isName(name) || name.startsWith(".") || (name.startsWith("_") && !self)) {
      throw new UnitNameError(UNIT_NAME, `${said(name)} is no name of a unit: one folder's name, without a slash, a backslash or \`..\`, that does not begin with \`.\` or \`_\``);
    }
  }
}
