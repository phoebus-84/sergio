// Type declarations for proven pairings (ADR-0102).
import type { ModelChooser, ModelPairing, ModelRefusal, ModelRule, ModelStanding, ShippedPairing } from "../bindings/ts/model-profile.ts";

export type { ModelChooser, ModelPairing, ModelPairings, ModelStanding, PairingEvidence, PairingSpend, ShippedPairing } from "../bindings/ts/model-profile.ts";

/** The folder of the library's own pairings, a file each. */
export declare const PAIRINGS_DIR: ".pairings";

/** A pairing's id, by what it proves: the name of its file. */
export declare function pairingId(pairing: Pick<ModelPairing, "pipeline" | "stage" | "stagePlan" | "role" | "model" | "revision">): string;

/** The library's own pairing of one model in one stage, by its name alone; `null` when there is none, or what is wrong with the file. */
export declare function readLibraryPairing(libraryRoot: string, proves: Parameters<typeof pairingId>[0]): { pairing: ModelPairing; problem?: undefined } | { file: string; problem: string; pairing?: undefined } | null;

/** A library's pairing as it may be shipped: the request's id by its digest. */
export declare function asShipped(pairing: ModelPairing): ShippedPairing;

/** The library's own pairings, and the files among them that are none, with why. */
export declare function readLibraryPairings(libraryRoot: string): { pairings: ModelPairing[]; problems: { file: string; problem: string }[] };

/** Keep a pairing in the library; not `made` when it is proven there already. Throws when it cannot be. */
export declare function keepPairing(libraryRoot: string, pairing: ModelPairing): { id: string; made: boolean; /** Of the one kept, now or before. */ approvedAt: string };

/** Take back a pairing just kept. */
export declare function dropPairing(libraryRoot: string, id: string): void;

/** A stage as it is now, by the pipeline that declares it. */
export interface ProvenIn { pipeline: string; stage: string; stagePlan: string }

/** Whether a model is proven for a kind of work in one of these stages. */
export declare function standingOf(asked: {
  role: string; model: string; /** Without one, nothing proves it. */ revision?: string | undefined;
  stages: readonly ProvenIn[]; shipped: readonly ShippedPairing[]; library: readonly ModelPairing[];
}): ModelStanding;

/** Whether what `heldBack` says is refused: the one line that turns it on. */
export declare const PAIRINGS_DECIDE: boolean;

/** Why a model may not be used here, or null when it may. */
export declare function heldBack(asked: { role: string; model?: string | undefined; rule: ModelRule; by: ModelChooser; standing: ModelStanding }): ModelRefusal | null;
