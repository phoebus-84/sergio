// ---------------------------------------------------------------------------
// What a tool writes in the unit it works in (ADR-0088)
// ---------------------------------------------------------------------------
// The one way a making tool puts what it made in its unit: at the end, all
// the files of a call at once, each held inside the unit (#280), kept, placed
// and journaled by the function every change of a unit's file goes through.
// Who asked and which run it is come from the run in progress
// (./run-context.ts). What cannot be put there is not lost, for what a
// provider was paid for or a program worked at is not made again for nothing:
// it is kept beside the library's channels, and the error says where.
//
// What a program writes itself (FFmpeg, Blender, a download) it writes in the
// hidden folder `withStaging` gives, and its file is handed here as
// `temporary`: a run that fails or is stopped leaves the unit as it was.
//
// A tool a person runs that writes in the unit otherwise is named, with why,
// in WRITES_UNJOURNALED (../mcp/operator-tools.ts), and a test holds the two.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { describeRescued, keepOutputs, placeOutputs, putKept, rescueOutputs, stagedFiles, type ChangeBy, type KeptOutput, type Output, type PlacedOutput } from "@studio/contracts/src/unit-outputs.mjs";
import { runBy } from "./run-context.js";
import { withStaging } from "./paid-work.js";
import { writePlace } from "./trust-guards.js";

export { stagedFiles, withStaging, type Output };

export interface PutOptions {
  /** Files of the unit to take away once the others are in place: kept, and journaled, as they are. Those that are not there are left out. */
  remove?: readonly string[];
  /** Who asked, and the run: the one in progress by default. Asked once and handed on by a call that puts files more than once. */
  by?: ChangeBy;
  /** Whether what cannot be put in place is kept elsewhere: yes, but for a record its caller writes again. */
  rescue?: boolean;
}

/** Put what a tool made in the unit at `dir`: a record beside a file is given after it, in the same call. */
export async function putInUnit(libraryRoot: string, dir: string, files: readonly Output[], { remove = [], by = runBy(), rescue = true }: PutOptions = {}): Promise<PlacedOutput[]> {
  const held: Output[] = [];
  try {
    for (const file of files) held.push({ ...file, path: await writePlace(libraryRoot, dir, file.path) });
  } catch (error) {
    throw rescue ? await keptElsewhere(dir, files, by, error) : error;
  }
  return placeOutputs(dir, held, { library: libraryRoot, ...by }, { remove, rescue });
}

/** Keep one of several results a tool made, each file held inside the unit, and put none in place (ADR-0106). */
export async function keepInUnit(libraryRoot: string, dir: string, files: readonly { path: string; content: Uint8Array | string }[], by: ChangeBy = runBy()): Promise<KeptOutput[]> {
  try {
    for (const file of files) await writePlace(libraryRoot, dir, file.path);
  } catch (error) {
    throw await keptElsewhere(dir, files, by, error);
  }
  return keepOutputs(dir, files, { library: libraryRoot, ...by });
}

export { putKept, type KeptOutput };

/** The error of files that have no place in the unit, saying where they are kept instead. */
export async function keptElsewhere(dir: string, files: readonly Output[], by: ChangeBy, error: unknown): Promise<unknown> {
  const rescued = await rescueOutputs(dir, files, by);
  if (rescued.length > 0 && error instanceof Error) error.message += `; ${describeRescued(rescued)}`;
  return error;
}

/** The files of a folder whose names start so and that are not among those about to be put there: what an earlier attempt left. */
export function othersNamed(folder: string, start: string, files: readonly Output[]): string[] {
  if (!existsSync(folder)) return [];
  const names = new Set(files.map((file) => basename(file.path)));
  return readdirSync(folder).filter((name) => name.startsWith(start) && !names.has(name)).map((name) => join(folder, name));
}

/** A document as the studio's tools write one. */
export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
