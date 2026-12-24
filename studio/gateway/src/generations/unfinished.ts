// The steps of a unit a process was stopped in (ADR-0106), as the listing of
// its generations and its journal both say them: with what a client asks to
// finish each, so that no client has to know when that can be done.

import type { UnfinishedStep } from "@studio/contracts/bindings/ts/journal-answers.ts";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { unfinishedSteps } from "@studio/contracts/src/step-record.mjs";
import { unitFolder, type UnitRef } from "../agent/session-record.js";

const segment = encodeURIComponent;

export async function unfinishedOf(root: string, ref: UnitRef): Promise<UnfinishedStep[]> {
  const steps = await unfinishedSteps(unitFolder(root, ref)!).catch((error: unknown) => {
    // Its folder is a link: nothing of the engine's is there, and what would write there refuses it.
    if (error instanceof EngineFolderRefused) return [];
    throw error;
  });
  return steps.map(({ finishable, files, ...step }) => ({
    ...step, files: files as UnfinishedStep["files"],
    finish: finishable ? { method: "POST", path: `/api/channels/${segment(ref.channel)}/series/${segment(ref.series)}/episodes/${segment(ref.episode)}/generations/finish`, body: { step: step.step } } : null,
  }));
}
