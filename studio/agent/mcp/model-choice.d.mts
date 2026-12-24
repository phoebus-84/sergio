// What ../src/model-choice.ts gives the runtime and the gateway (ADR-0096), typed by hand: see model-choice.mjs.
import type { ModelBinding, ModelRefusal } from "@studio/contracts/src/model-choice.mjs";
import type { ShippedPairing } from "@studio/contracts/src/model-pairings.mjs";

/** The model of each kind of work a run asks, as it is chosen for its unit now, or why none is: for the run's record. */
export declare function chooseModels(
  libraryRoot: string, unit: { channel: string; series?: string; episode?: string }, roles: string[], pipeline?: string,
): { role: string; binding?: ModelBinding; refused?: ModelRefusal & { role: string } }[];

/** Why any of these models, by role, cannot be what a pipeline.yaml says, each in a sentence; none when all can. */
export declare function badModels(libraryRoot: string, said: Readonly<Record<string, string>>, channel?: string): string[];

/** Why each of these pairings cannot ship, in a sentence; none when all can (ADR-0102). */
export declare function badPairings(pairings: readonly ShippedPairing[]): string[];
