// The steps of a unit a process was stopped in (ADR-0106), as the listing of
// its generations and its journal both say them: with what a client asks to
// finish each, or to drop one that can be finished no more, so that no client
// has to know when either can be done.

import type { UnfinishedStep, UnitUnfinished } from "@studio/contracts/bindings/ts/journal-answers.ts";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { unfinishedSteps } from "@studio/contracts/src/step-record.mjs";
import { unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { LevelJournalRefused, levelJournal } from "@studio/contracts/src/level-journal.mjs";
import { addressOf, historyFolder, isOwnLevel, levelNamed } from "../journal/levels.js";

/** None in a unit that is not there. */
export async function unfinishedOf(root: string, ref: UnitRef): Promise<UnfinishedStep[]> {
  const dir = historyFolder(root, ref);
  if (dir === null) return [];
  // What stands in the place of a level's own journal is not gone into: who reads the journal says so.
  if (isOwnLevel(levelNamed(root, ref)) && !(await levelJournal(dir).then(() => true, (error: unknown) => {
    if (error instanceof LevelJournalRefused) return false;
    throw error;
  }))) return [];
  const steps = await unfinishedSteps(root, dir).catch((error: unknown) => {
    // Its folder leads out of the unit: nothing of the engine's is there, and what would write there refuses it.
    if (error instanceof EngineFolderRefused) return [];
    throw error;
  });
  const asks = (what: "finish" | "drop", step: string) => ({ method: "POST" as const, path: `${addressOf(root, ref)}/generations/${what}`, body: { step } });
  return steps.map(({ finishable, ...step }) => ({ ...step, finish: finishable ? asks("finish", step.step) : null, drop: finishable ? null : asks("drop", step.step) }));
}

/** The same of several units, a film's or a series', those that have any. */
export async function unfinishedAmong(root: string, units: readonly UnitRef[]): Promise<UnitUnfinished[]> {
  const found: UnitUnfinished[] = [];
  for (const ref of units) {
    const [first, ...rest] = await unfinishedOf(root, ref);
    if (first) found.push({ unit: unitKeyOf(ref), steps: [first, ...rest] });
  }
  return found;
}
