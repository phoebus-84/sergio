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
import { parse } from "yaml";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { DoorRefused, MovedMeanwhile, atTheDoors, inOneGo, isRefusal, reasonOf } from "@studio/contracts/src/doors.mjs";
import { takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { STYLE_BINDING, STYLE_DIR } from "@studio/contracts/src/style.mjs";
import { StyleError, applyStyle, folderFiles, syncStylePin, type StyleSummary, type StyleTarget } from "@studio/style";
import { unitKeyOf, type UnitRef } from "../agent/session-record.js";
import type { AppliedStyle, StyleNotApplied } from "../contracts/types.js";
import { withoutLibraryPlace } from "../errors/index.js";
import { MakingNotKnown, areThere, inLog, refuseAnothers, wayOut, type MadeUnit, type Placed } from "./create-units.js";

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
export function madeWithout(error: unknown, root: string, unit: string, log: FastifyBaseLogger): StyleNotApplied {
  const { code, why } = stoppedBy(error, root, log);
  return { code, message: `${unit} is made, without its style: ${why}. ${code === "style-exists" ? "" : "Its style alone is to be asked for: apply one to it."}`.trim() };
}

/** Said of a unit that is made and reads a style, of which its pin does not say so yet. */
export function madeUnpinned(error: unknown, root: string, unit: string, log: FastifyBaseLogger): StyleNotApplied {
  const { code, why } = stoppedBy(error, root, log);
  return { code, message: `${unit} is made, but which style it reads could not be noted: ${why}. It is noted when its style is next read for it.` };
}

/** Pin a film's scene or shot to the style it reads (ADR-0054); what could not be noted is said, and the unit is there. */
export async function pinned(root: string, ref: UnitRef, log: FastifyBaseLogger): Promise<{ styleNotApplied?: StyleNotApplied }> {
  try {
    await syncStylePin(root, ref);
    return {};
  } catch (error) {
    return { styleNotApplied: madeUnpinned(error, root, unitKeyOf(ref), log) };
  }
}

/** Whether a binding says another style than `id`: somebody else's then, put there meanwhile. */
function isAnothers(binding: string, id: string): boolean {
  try {
    const says = (parse(binding) as { template?: { id?: unknown } } | null)?.template?.id;
    return says !== undefined && says !== id;
  } catch {
    return true;
  }
}

/**
 * Take back what the style's application wrote in the unit this call made,
 * and nothing else: applyStyle copies the template's files into the unit's
 * style/ and writes its binding there (STYLE_BINDING), and says no list of
 * them, so a file is taken back when it is at a template file's place with
 * the template file's bytes, or is the binding. Then the folders under
 * style/, deepest first, each only when empty. A file another writer put
 * there stays, and so does its folder.
 */
async function undoStyle(root: string, dir: string, { path: template, id }: Pick<StyleSummary, "path" | "id">): Promise<string[]> {
  const styleDir = join(dir, STYLE_DIR);
  if (!existsSync(styleDir)) return [];
  const copies: string[] = [];
  for (const file of [...folderFiles(template).filter((f) => f !== STYLE_BINDING), STYLE_BINDING]) {
    const copy = join(styleDir, file);
    if (!existsSync(copy)) continue;
    if (file === STYLE_BINDING ? isAnothers(await readFile(copy, "utf-8"), id) : !(await readFile(copy)).equals(await readFile(join(template, file)))) continue;
    copies.push(copy);
  }
  const folders: string[] = [];
  const walk = async (at: string): Promise<void> => {
    folders.push(at);
    for (const entry of await readdir(at, { withFileTypes: true })) if (entry.isDirectory()) await walk(join(at, entry.name));
  };
  await walk(styleDir);
  const stayed: string[] = [];
  await inOneGo(root, () => {
    for (const copy of copies) {
      try {
        takeAway(copy);
      } catch (error) {
        if (error instanceof MovedMeanwhile || !isRefusal(error)) throw error; // refused, it stays, and so does its folder
      }
    }
    for (const folder of [...folders].reverse()) {
      try {
        takeFolder(folder, { empty: true });
      } catch (error) {
        if (error instanceof MovedMeanwhile) throw error;
        stayed.push(relative(root, folder));
      }
    }
  });
  return stayed;
}

/** A refusal after the unit was made and taken back, with what stayed of it because something else wrote into it. */
export class TakenBack extends Error {
  /** `stays`: what a person does about what stayed at the unit's own place; empty where nothing did. */
  constructor(readonly refusal: unknown, readonly left: string[], readonly stays: string) {
    super("taken back");
  }
}

/** Whether a unit that could not have its style is not to be either: the style does not hold, or one of its files is not the asker's to write. */
export const undoesTheUnit = (error: unknown): boolean => error instanceof StyleError || error instanceof DoorRefused;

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
  try {
    const { template, scaffold } = await atTheDoors(root, () => applyStyle(root, target, { style: chosen.id }, undefined, { withItsLevel: true }));
    return { style: { id: template.id, title: template.title, scaffold } };
  } catch (error) {
    refuseAnothers(root, placed, error);
    // Its binding is written last: the film has its style, and what failed is the note of it.
    if (!made && !had && existsSync(join(dir, STYLE_DIR, STYLE_BINDING))) {
      return { style: { id: chosen.id, title: chosen.title, scaffold: chosen.scaffold }, styleNotApplied: madeUnpinned(error, root, unit, log) };
    }
    // Looked at again: the unit and its style were made since.
    const styleLeft = had ? [] : await undoStyle(root, dir, chosen).catch((refused: unknown) => {
      if (!isRefusal(refused)) throw refused;
      return [relative(root, join(dir, STYLE_DIR))];
    });
    if (made && undoesTheUnit(error)) {
      const left = [...new Set([...styleLeft, ...(await made.undo())])].sort();
      refuseAnothers(root, placed, error);
      const whole = isWhole(root, made.createdFiles);
      if (whole === null) throw new MakingNotKnown(placed.kind, unit, error);
      if (!whole) throw new TakenBack(error, left, left.includes(relative(root, dir)) ? wayOut(root, placed.kind, dir) : "");
    }
    return { style: null, styleNotApplied: madeWithout(error, root, unit, log) };
  }
}
