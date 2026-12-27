// ---------------------------------------------------------------------------
// What GET /health says of a part, with no place of this machine in it
// ---------------------------------------------------------------------------
// The route needs no token, and what a part says of itself may carry a path:
// where an agent was found, the file that kept a session from starting, what a
// program said last on stderr (#308). A place that means something to a person
// is said by its name (the library, the home folder, Sergio's own folder, a
// command the operator named); any other path is left its last name.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { sep } from "node:path";
import { withoutLibraryPlace } from "../errors/index.js";

export interface MachinePlaces {
  libraryRoot: string;
  /** Where Sergio's own code is. */
  engineRoot: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

/** The variables by which an operator names an agent's command. */
const COMMANDS = ["AVG_PI_COMMAND", "AVG_CODEX_COMMAND"] as const;

/** An absolute path of two names or more, `/` or `C:\`: not the rest of an address, of a relative path, or of `~/…`. */
const PATH = /(?<![\w.~:/\\@-])(?:[A-Za-z]:)?(?:[\\/][^\s"'`()<>,;:\\/]+){2,}/g;

function real(place: string): string {
  try {
    return realpathSync(place);
  } catch {
    return place;
  }
}

/** `text` with no absolute path of this machine in it. A route of the gateway's (`/api/…`) is not one. */
export function withoutMachinePlaces(text: string, { libraryRoot, engineRoot, home = homedir(), env = process.env }: MachinePlaces): string {
  const named = COMMANDS.flatMap((name): [string, string][] => (env[name] && /[\\/]/.test(env[name]) ? [[env[name], `the one ${name} names`]] : []));
  const places = ([[engineRoot, "Sergio's folder"], [home, "~"]] as [string, string][])
    .flatMap(([place, word]): [string, string][] => [[place, word], [real(place), word]])
    // A home of `/` or none is not a place to look for in a text.
    .filter(([place]) => place.length > 1)
    .sort(([a], [b]) => b.length - a.length);
  let said = named.reduce((out, [place, word]) => out.split(place).join(word), text);
  said = withoutLibraryPlace(said, libraryRoot) as string;
  for (const [place, word] of places) said = said.split(place + sep).join(`${word}/`).split(place).join(word);
  return said.replace(PATH, (path) => (path.startsWith("/api/") ? path : path.split(/[\\/]/).at(-1)!));
}
