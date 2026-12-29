// ---------------------------------------------------------------------------
// A unit that is made, and its style that is not (ADR-0054, ADR-0073)
// ---------------------------------------------------------------------------
// A unit is made in one go and its style in another. A unit that is there is
// never answered as refused: the answer is 201, and `styleNotApplied` says
// what of its style is not there, why, and what to do about it. The reason is
// a sentence of the package that refused, without what it says of having
// changed nothing and of trying again: the unit was made, and asking for it
// again does not style it.
// ---------------------------------------------------------------------------

import type { FastifyBaseLogger } from "fastify";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { DoorRefused, MovedMeanwhile, atTheDoors, inOneGo, isRefusal, reasonOf } from "@studio/contracts/src/doors.mjs";
import { takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { STYLE_BINDING, STYLE_DIR } from "@studio/contracts/src/style.mjs";
import { StyleError, applyStyle, folderFiles, syncStylePin, type StyleSummary, type StyleTarget } from "@studio/style";
import { unitKeyOf, type UnitRef } from "../agent/session-record.js";
import type { AppliedStyle, StyleNotApplied } from "../contracts/types.js";
import { withoutLibraryPlace } from "../errors/index.js";
import { MakingNotKnown, areThere, inLog, isAsWritten, isAt, isStillIt, refuseAnothers, wayOut, type MadeUnit, type Placed } from "./create-units.js";

/** What stopped a style, with the code a refusal would carry; what no one expected is logged, and said as the system's. */
function stoppedBy(error: unknown, root: string, log: FastifyBaseLogger): { code: string; why: string } {
  if (error instanceof StyleError || isRefusal(error)) {
    const { code, message } = error as { code: string; message: string };
    return { code, why: reasonOf(withoutLibraryPlace(message, root)) };
  }
  log.error(inLog(error), "the style of a new unit could not be written");
  return { code: "write-failed", why: "the system refused a write" };
}

/** Said of a unit that is made, and has no style of its own though one was asked for. */
export function madeWithout(error: unknown, root: string, unit: string, log: FastifyBaseLogger, left: readonly string[] = []): StyleNotApplied {
  const { code, why } = stoppedBy(error, root, log);
  // Somebody else gave it one first: it has that, and is not without.
  if (code === "style-exists") return { code, message: `${unit} is made, and the style asked for with it was not applied: ${why}.` };
  const stayed = left.length > 0 ? ` Of what was copied, ${left.join(", ")} stayed: something else wrote into it.` : "";
  return { code, message: `${unit} is made, without its style: ${why}.${stayed} Its style alone is to be asked for: apply one to it.` };
}

/** Said of a unit that is made and reads a style, of which its pin does not say so yet. */
export function madeUnpinned(error: unknown, root: string, unit: string, log: FastifyBaseLogger): StyleNotApplied {
  const { code, why } = stoppedBy(error, root, log);
  return { code, message: `${unit} is made, but which style it reads could not be noted: ${why}. It is noted when its style is next read for it.` };
}

/** Pin a film's scene or shot to the style it reads (ADR-0054); what could not be noted is said, and the unit is there. */
export async function pinned(root: string, ref: UnitRef, placed: Placed, log: FastifyBaseLogger): Promise<{ styleNotApplied?: StyleNotApplied }> {
  try {
    await syncStylePin(root, ref, undefined, { first: () => refuseAnothers(root, placed, undefined) });
    return {};
  } catch (error) {
    return { styleNotApplied: madeUnpinned(error, root, unitKeyOf(ref), log) };
  }
}

/**
 * Take back what the style's application wrote in the unit this call made,
 * and nothing else: the copies of the template's files, and the binding, by the
 * words it was written with (`bound`; null where it was not come to). Each is
 * taken only while it has those bytes, in the folder that was made: both are
 * asked just before it goes, once the library has been looked at. Then the
 * folders those files were in, deepest first, each only when empty. Whatever
 * else is there is somebody's, and stays. Answers what stayed: the files, and
 * the folders.
 */
async function undoStyle(root: string, placed: Placed, template: string, bound: string | null): Promise<string[]> {
  const styleDir = join(placed.dir, STYLE_DIR);
  const wrote = new Map<string, Buffer>();
  for (const file of folderFiles(template).filter((each) => each !== STYLE_BINDING)) wrote.set(join(styleDir, file), await readFile(join(template, file)));
  if (bound !== null) wrote.set(join(styleDir, STYLE_BINDING), Buffer.from(bound));
  const folders = new Set<string>([styleDir]);
  for (const file of wrote.keys()) for (let at = dirname(file); at.length > styleDir.length; at = dirname(at)) folders.add(at);
  const stayed = new Set<string>();
  const stays = (at: string) => stayed.add(relative(root, at));
  await inOneGo(root, () => {
    stayed.clear();
    if (isAt(styleDir) === false) return;
    for (const [file, bytes] of wrote) {
      if (isAt(file) === false) continue;
      // Another's unit that has the place is said as such by whoever asked for this (refuseAnothers).
      if (!isStillIt(placed) || !isAsWritten(file, bytes)) {
        stays(file);
        continue;
      }
      try {
        takeAway(file);
      } catch (error) {
        if (error instanceof MovedMeanwhile || !isRefusal(error)) throw error;
        stays(file); // and so does its folder
      }
    }
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
      if (!isStillIt(placed)) return void stays(folder);
      try {
        takeFolder(folder, { empty: true });
      } catch (error) {
        if (error instanceof MovedMeanwhile) throw error;
        stays(folder);
      }
    }
  });
  return [...stayed];
}

/** A refusal after the unit was made and taken back, with what stayed of it because something else wrote into it. */
export class TakenBack extends Error {
  /** `stays`: what a person does about what stayed at the unit's own place; empty where nothing did. */
  constructor(readonly refusal: unknown, readonly left: string[], readonly stays: string) {
    super("taken back");
  }
}

/**
 * Whether a unit that could not have its style is not to be either: the style
 * does not hold, or one of its files is not the asker's to write. Not where
 * somebody else gave it one first: the unit is made, and that style is theirs.
 */
export const undoesTheUnit = (error: unknown): boolean => (error instanceof StyleError && error.code !== "style-exists") || error instanceof DoorRefused;

/** Whether every file of a unit is still there after what this call wrote was to be taken back; null where the disk does not say. */
export const isWhole = (root: string, createdFiles: readonly string[]): boolean | null => areThere(createdFiles.map((file) => join(root, file)));

interface Made extends Placed {
  /** A channel or a series: taken back whole where its style undoes it. A film stays. */
  made?: Pick<MadeUnit, "createdFiles" | "undo">;
}

/** Apply the style asked for to the unit just made: what the answer says of it. Throws TakenBack where the unit is not to be. */
export async function applyToMade(root: string, target: StyleTarget, placed: Made, chosen: StyleSummary | null, log: FastifyBaseLogger): Promise<{ style: AppliedStyle | null; styleNotApplied?: StyleNotApplied }> {
  if (!chosen) return { style: null };
  const { dir, unit, made } = placed;
  const had = existsSync(join(dir, STYLE_DIR));
  let bound: string | null = null;
  /** Something of it may be written: until then nothing there is this call's, whatever bytes it has. */
  let began = false;
  try {
    const { template, scaffold } = await atTheDoors(root, () => applyStyle(root, target, { style: chosen.id }, undefined, { withItsLevel: true, first: () => { refuseAnothers(root, placed, undefined); began = true; }, bound: (text) => { bound = text; } }));
    return { style: { id: template.id, title: template.title, scaffold } };
  } catch (error) {
    refuseAnothers(root, placed, error);
    // Its binding is written last: the film has its style, and what failed is the note of it.
    if (!made && !had && bound !== null && existsSync(join(dir, STYLE_DIR, STYLE_BINDING))) {
      return { style: { id: chosen.id, title: chosen.title, scaffold: chosen.scaffold }, styleNotApplied: madeUnpinned(error, root, unit, log) };
    }
    // Looked at again: the unit and its style were made since.
    const style = join(dir, STYLE_DIR);
    const styleLeft = !began ? (!had && existsSync(style) ? [relative(root, style)] : []) : await undoStyle(root, placed, chosen.path, bound).catch((refused: unknown) => {
      if (!isRefusal(refused)) throw refused;
      return [relative(root, join(dir, STYLE_DIR))];
    });
    refuseAnothers(root, placed, error);
    if (made && undoesTheUnit(error)) {
      const left = [...new Set([...styleLeft, ...(await made.undo())])].sort();
      refuseAnothers(root, placed, error);
      const whole = isWhole(root, made.createdFiles);
      if (whole === null) throw new MakingNotKnown(placed.kind, unit, error);
      if (!whole) throw new TakenBack(error, left, left.includes(relative(root, dir)) ? wayOut(root, placed.kind, dir) : "");
    }
    return { style: null, styleNotApplied: madeWithout(error, root, unit, log, began ? styleLeft : []) };
  }
}
