// Who may change who decides (who-decides.mjs, ADR-0136).

import type { GuardedLibrary } from "./guarded-names.mjs";

/** A change of the library's files: those written, at their real places, null for gone and undefined for a content not known; and an entry taken away, or moved to `put`. */
export interface WhoDecidesChange {
  writes?: readonly { real: string; content: string | NodeJS.ArrayBufferView | null | undefined }[];
  op?: { taken: string; put: string | null } | undefined;
}
/** The first unit under way that a change has a person asked less of, with why, or null. `aside`: the unit set aside that had its name, or may have had it, its journal not read. */
export type WhoDecidesJudge = (
  root: string, key: (file: string) => string,
  change: { writes: { real: string; content: string | NodeJS.ArrayBufferView | null | undefined }[]; op?: { taken: string; put: string | null } | undefined },
) => { unit: string; why: string; aside?: { unit: string; unread: boolean }; /** The unit itself is moved or taken away, or, `record`, the file that says it is one; `unread`, its journal cannot be read. */ held?: { record: boolean; unread: boolean } } | null;

/** The judge that the process has: @studio/runtime's. With none, no file that says who decides is the agent's to change in a library that has a film or an episode. */
export declare function decidesBy(judge: WhoDecidesJudge): void;
/** Whether a file of the library, by its names, is a level's pipeline.yaml or settings.yaml, or in a folder of manifests. */
export declare function saysWhoDecides(file: string): boolean;
/** Whether a file so named says of the folder it is in that it is a unit: an episode's, a film's, a scene's or a shot's own record. */
export declare function isUnitRecord(file: string): boolean;
/** Whether a file written at `real` may change who decides, by its name or as a link has it read. */
export declare function mayDecide(look: GuardedLibrary, real: string): boolean;
/** Whether what a file so named would hold is read before it is written there. */
export declare function isReadForIt(file: string): boolean;
/** The same of one written at `real`, also where a link has it read as a level's settings. */
export declare function isReadAt(look: GuardedLibrary, real: string): boolean;
/** Why the agent may not make a change, asked as `named`; null when it may. */
export declare function whoDecidesChange(look: GuardedLibrary, named: string, change: WhoDecidesChange): string | null;
