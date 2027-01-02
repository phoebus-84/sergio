// The older spend of a unit, taken in before the agent touches the file it is in (ADR-0115).
// Kept alongside older-spend.mjs so TypeScript consumers get the same contract.

import type { GuardedLibrary } from "./guarded-names.mjs";

/** Whether what is about to be written as an assets/manifest.json says that something was spent, or cannot be told to say nothing. */
export declare function saysSpend(content: string | Uint8Array): boolean;
/** Whether a level's folder has a ledger, or may have: an episode's, a film's, a scene's, a shot's. */
export declare function hasLedger(level: { kind: string }): boolean;
/** Take in, before a change of the agent's at the real place `real`, the older spend it would touch: what is there, or that there is nothing; of a change that brings no spend (`brings` false), only what is there. Throws when that cannot be read. */
export declare function carryTouched(look: GuardedLibrary, real: string, options?: { brings?: boolean | (() => boolean) }): void;
/** Take in the older spend of every unit in the folder at the real place `real`, which is about to be moved. Throws when that cannot be read. */
export declare function carryMoved(look: GuardedLibrary, real: string): void;
