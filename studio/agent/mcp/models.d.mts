// What ../src/model-profiles.ts gives the gateway (ADR-0091), typed by hand: see models.mjs.
import type { ModelBinding, ModelRefusal } from "@studio/contracts/src/model-choice.mjs";
import type { ModelList, ModelQuery } from "@studio/contracts/src/model-profile.mjs";

/** Every model there is, by the question asked. Throws only on a channel or film that is not there. */
export declare function listModels(libraryRoot: string, question?: ModelQuery): ModelList;

/** The same, and, with a unit and a role, the model that would be chosen there now (`choice`). It reads files and whether a key is set. */
export declare function readModels(libraryRoot: string, question?: ModelQuery): Promise<ModelList>;

/** The model of each kind of work a run asks, as it is chosen for its unit now, or why none is: for the run's record. */
export declare function chooseModels(
  libraryRoot: string, unit: { channel: string; series?: string; episode?: string }, roles: string[], pipeline?: string,
): { role: string; binding?: ModelBinding; refused?: ModelRefusal & { role: string } }[];

/** Why any of these models, by role, cannot be what a pipeline.yaml says, each in a sentence; none when all can. */
export declare function badModels(libraryRoot: string, said: Readonly<Record<string, string>>, channel?: string): string[];
