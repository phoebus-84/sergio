// ---------------------------------------------------------------------------
// A line of narration put in its unit, and the takes that were the line before
// ---------------------------------------------------------------------------
// The one way a speech tool puts a line in place. A line spoken for the first
// time is made a take by pva_register_take; spoken again, the takes that were
// the file in place become the new one in the same step (ADR-0106), so that
// what is heard is what was last asked for, whoever asked.
//
// The line was made, and may have been paid for: it is put in place whatever
// becomes of the takes, and the answer says why they did not follow.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { OutputRefused } from "@studio/contracts/src/unit-outputs.mjs";
import { TAKES_PATH, saidOfLeft, takesFollowing, type FollowingTakes } from "@studio/episode";
import { putInUnit, type Output } from "./unit-writes.js";
import { guardPath } from "./trust-guards.js";

/** One line spoken: its files, where its sound goes, and what its record says. */
export interface SpokenLine {
  /** Where the sound goes, in its unit. */
  audioPath: string;
  files: readonly Output[];
  record: Record<string, unknown>;
}

/** How often takes.json is read again when another process changes it meanwhile. */
const TRIES = 5;

const bytesOf = (file: Output): Buffer => (file.temporary !== undefined ? readFileSync(file.temporary) : Buffer.from(file.content as Uint8Array));

async function followed(dir: string, lines: readonly SpokenLine[]): Promise<FollowingTakes | null> {
  const spoken = [];
  for (const { audioPath, files, record } of lines) {
    const made = files.find((file) => file.path === audioPath);
    // A line that is a link out of the unit is refused where it is put, and is not read here.
    if (!made || !(await guardPath(dir, audioPath)).allowed) continue;
    const there = existsSync(audioPath);
    const path = (there ? relative(realpathSync(dir), realpathSync(audioPath)) : relative(dir, audioPath)).split(sep).join("/");
    spoken.push({ path, replaced: there ? readFileSync(audioPath) : null, audio: bytesOf(made), extension: extname(audioPath), record });
  }
  return takesFollowing(dir, spoken);
}

/** Put lines in place, all or none, and make the takes that were those before them the new ones. What it says of the takes; empty when none was. */
export async function putNarration(libraryRoot: string, dir: string, lines: readonly SpokenLine[]): Promise<string> {
  const files = lines.flatMap((line) => line.files);
  let why: string | null = null;
  let stay = "";
  for (let i = 0; i < TRIES && why === null; i += 1) {
    let takes: FollowingTakes | null;
    try {
      takes = await followed(dir, lines);
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
      break;
    }
    stay = takes && takes.left.length > 0 ? `; ⚠️ left as they were (${saidOfLeft(takes.left)}): pva_register_take what is to be this line` : "";
    if (!takes || takes.takes.length === 0) break;
    try {
      await putInUnit(libraryRoot, dir, [...files, ...takes.files.map((file) => ({ ...file, path: join(dir, file.path) }))], { remove: takes.remove, rescue: false });
      return `; ${takes.takes.join(", ")} in ${TAKES_PATH} ${takes.takes.length > 1 ? "are" : "is"} now this: pva_align_take again${stay}`;
    } catch (error) {
      const refused = error instanceof OutputRefused ? error : null;
      // A file moved to its place is not there to be put again: what the step made is said.
      if (refused && refused.written.length > 0 && files.some((file) => file.temporary !== undefined)) throw error;
      // The document moved on: nothing was put, and it is read again. For any other reason the line is put alone, below, where what cannot be is kept.
      if (refused?.refusal.outcome !== "stale" || i === TRIES - 1) why = error instanceof Error ? error.message : String(error);
    }
  }
  await putInUnit(libraryRoot, dir, files);
  return why === null ? stay : `; ⚠️ the takes that were the line before are not this one (${why}): pva_register_take`;
}
