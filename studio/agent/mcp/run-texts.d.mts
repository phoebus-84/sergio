// Types of ./run-texts.mjs: the parameters of a run that are too long for its line, kept as files (ADR-0105).

import type { LeftOut } from "@studio/contracts/bindings/ts/journal-event.ts";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";

/** Which file each of these texts of a run's parameters is kept in, by its place; `prompt` for an asset's own, which the run writes itself. */
export declare function filesOfTexts(tool: string, params: Record<string, unknown>, run: string, places: readonly string[]): Map<string, { path: string; prompt: boolean }>;
/** A run's parameters as its lines say them, each text too long for one kept first in the unit at `dir`. Never throws. */
export declare function keepTexts(dir: string, run: { tool: string; params: Record<string, unknown>; run: string }, by: ChangeBy): Promise<{ params: Record<string, unknown>; left?: LeftOut }>;
