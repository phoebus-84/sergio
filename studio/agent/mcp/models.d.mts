// What ../src/model-profiles.ts gives the gateway (ADR-0091), typed by hand: see models.mjs.
import type { ModelList, ModelQuery } from "@studio/contracts/src/model-profile.mjs";

/** Every model there is, by the question asked. Throws only on a channel or film that is not there. */
export declare function listModels(libraryRoot: string, question?: ModelQuery): ModelList;

/** The same, and, with a unit and a role, the model that would be chosen there now (`choice`). It reads files and whether a key is set. */
export declare function readModels(libraryRoot: string, question?: ModelQuery): Promise<ModelList>;
