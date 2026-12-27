// ---------------------------------------------------------------------------
// The words GET /health says of a part, with no place of this machine in them
// ---------------------------------------------------------------------------
// An absolute path is said by what it means to a person where it means
// something (a file of the library from the library's top, `~`, Sergio's
// folder, a command the operator named), and by its last name otherwise.
// Addresses and the gateway's own routes are left as they are.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { homedir } from "node:os";

export interface MachinePlaces {
  libraryRoot: string;
  /** Where Sergio's own code is. */
  engineRoot: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

/** The variables by which an operator names an agent's command. */
const COMMANDS = ["AVG_PI_COMMAND", "AVG_CODEX_COMMAND"] as const;

/** Where a path can begin: not inside a word, a relative path or `~/…`, but after an option's letter (`-I/usr/…`). */
const BEGINS = String.raw`(?:(?<![\w.~\\/-])|(?<=(?:^|[\s"'(=])-[A-Za-z]))`;
/** Part of a name in a path; a space is one only where the path goes on after it (`My Disk/bin`): words before a later slash can go with it, never stay. */
const NAME = String.raw`[^\s"'\x60()<>,;:\\/]+`;
const FOLDER = String.raw`${NAME}(?: (?!-)${NAME})*(?=[\\/])`;
/** An address that is no file's, left as it is. */
const ADDRESS = String.raw`(?!file:)\b[a-z][a-z0-9+.-]*:\/\/[^\s"'\x60<>]*`;
/** A path between quotes, whose every space is its own. */
const QUOTED = String.raw`(?<=(["'\x60]))(?:[A-Za-z]:)?[\\/][^"'\x60\n]*[\\/][^"'\x60\n]*(?=\1)`;
/** A path of two names or more; one name is enough after `file://`, a drive or `\\server`. */
const PATH = String.raw`(?:file:\/\/|${BEGINS})(?:(?:[A-Za-z]:|\\)[\\/]|[\\/](?=(?:${FOLDER}|${NAME})[\\/]${NAME}))(?:${FOLDER}[\\/])*${NAME}`;

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function real(place: string): string {
  try {
    return realpathSync(place);
  } catch {
    return place;
  }
}

/** `text` with no absolute path of this machine in it. */
export function withoutMachinePlaces(text: string, { libraryRoot, engineRoot, home = homedir(), env = process.env }: MachinePlaces): string {
  // Each place that has a word, and how a path in it is said. The longest first: one can be inside another.
  const words = new Map<string, (rest: string) => string>();
  const name = (place: string, say: (rest: string) => string) => {
    // The top of a disk is in every path, and says nothing.
    for (const one of [place, real(place)]) if (one.length > 1 && !words.has(one)) words.set(one, say);
  };
  for (const command of COMMANDS) if (env[command] && /[\\/]/.test(env[command])) name(env[command], (rest) => `the one ${command} names${rest}`);
  name(libraryRoot, (rest) => (rest ? rest.slice(1) : "the library"));
  name(engineRoot, (rest) => `Sergio's folder${rest}`);
  name(home, (rest) => `~${rest}`);
  const known = [...words.keys()].sort((a, b) => b.length - a.length).map(literally).join("|");
  // A place ends where its last name does: /home/al is not in /home/alba.
  const places = String.raw`(?:file:\/\/|${BEGINS})(?<place>${known})(?![\w-]|\.\w)(?<rest>(?:[\\/]${NAME})*)`;
  return text.replace(new RegExp(`${ADDRESS}|${places}|${QUOTED}|${PATH}`, "g"), (whole, ...groups) => {
    const { place, rest } = groups.at(-1) as { place?: string; rest?: string };
    if (place !== undefined) return words.get(place)!(rest ?? "");
    if (/^(?!file:)[a-z][a-z0-9+.-]*:\/\//.test(whole) || whole.startsWith("/api/")) return whole;
    return whole.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  });
}
