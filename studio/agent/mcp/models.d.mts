// What ../src/model-profiles.ts gives the gateway (ADR-0091), typed by hand: see models.mjs.
import type { ModelList, ModelQuery } from "@studio/contracts/src/model-profile.mjs";

/** Every model there is, by the question asked. Throws only on a channel or film that is not there. */
export declare function listModels(libraryRoot: string, question?: ModelQuery): ModelList;
