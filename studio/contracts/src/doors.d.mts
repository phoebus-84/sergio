// Whether a file may be written where it would be, asked wherever one is.
// Kept alongside doors.mjs so TypeScript consumers get the same contract.

import type { EngineRecord } from "./engine-records.mjs";
import type { FilesBusyError } from "./file-locks.mjs";
import type { JournalActor } from "./journal.mjs";
import type { Guarded, GuardedLibrary } from "./guarded-names.mjs";
import type { WhoDecidesChange } from "./who-decides.mjs";

/** A write refused by one of the doors: `operator` for a person's file, `ENGINE_RECORD` for the engine's. Nothing was written. */
export declare class DoorRefused extends Error {
  constructor(code: "operator" | "ENGINE_RECORD" | "FORBIDDEN", message: string, details: { path: string; record?: string });
  readonly code: "operator" | "ENGINE_RECORD" | "FORBIDDEN";
  readonly details: { path: string; record?: string };
}
/** Say that this process is the agent's own: what writes in it with no context is the agent's. */
export declare function agentsProcess(): void;
/** Run `work` as asked by `by`, through `entry` (a route, a tool), as the step `step` whose lines `writer` writes when a person did not ask. Throws, and nothing is done, when `by` is neither. */
export declare function askedThrough<T>(asked: { by: "human" | "agent"; entry: string; touches?: readonly string[] | undefined; step?: string | undefined; writer?: JournalActor | undefined }, work: () => T): T;
/** Who asked for what is being served, the step it is, and who writes its lines when a person did not ask. */
export declare function whoAsks(): { origin: "human" | "agent"; step?: string | undefined; writer?: JournalActor | undefined };
/** Take a look at the library and do `work` with it. */
export declare function atTheDoors<T>(root: string, work: () => T): Promise<Awaited<T>>;
/** Throw (DoorRefused) when the agent may not change the file at `real`, a person's by any of its names. */
export declare function askForPerson(look: GuardedLibrary, asked: string, real: string, own?: Guarded): void;
/** What each of `files` is, whoever asks: the engine's record or a person's file, by any name that leads to it, what makes a film, what says what a unit is, a render a golden reference names, a cut the engine keeps a record of; null for any other. */
export declare function heldFiles(root: string, files: readonly string[]): Promise<(Guarded | "film-manifest" | "unit-manifest" | "kept-cut" | null)[]>;
/** Throw (DoorRefused) when what is being served may not change the file at `real`. */
export declare function askTheDoors(asked: string, real: string, options?: { own?: Guarded; quiet?: boolean; gone?: boolean; only?: boolean; tells?: boolean; brings?: boolean; /** It is a file that is written, and no folder. */ file?: boolean }): void;
/** Why the agent may not make what is not there yet at `real`, beside its being a guarded name: what makes a channel a film, or a person's file where a link leads to nothing yet; null when it may. */
export declare function refusedToMake(look: GuardedLibrary, real: string): string | null;
/** Throw (DoorRefused) when the entry at `entry`, asked as `asked`, is a cut that the engine keeps a record or a history of, or the folder it is in: the agent takes none away, nor puts another in its place. */
export declare function askForCut(asked: string, entry: string): void;
/** Throw (DoorRefused) when the agent would have a settings.yaml of a project say another budget than it does; `content` undefined: not known. */
export declare function askForBudget(look: GuardedLibrary, asked: string, real: string, content: string | Uint8Array | null | undefined): void;
/** Throw (DoorRefused) when the agent would have a person decide less in a film under way (ADR-0136). */
export declare function askWhoDecides(look: GuardedLibrary, asked: string, change: WhoDecidesChange): void;
/** The same of several files that one write puts, or of a folder moved whole (`op`), asked together once each was. */
export declare function askTogether(files: readonly { file: string; real: string; content: string | Uint8Array | undefined }[], whole?: { op?: { file: string; taken: string; put: string } }): void;
/** Throw (DoorRefused) when the agent would move or take away the folder at `entry`, and a unit is in it (ADR-0115). */
export declare function askNoUnit(asked: string, entry: string): void;
/** Something of the library was moved since it was looked at: looked at again, the same may pass. */
export declare class MovedMeanwhile extends FilesBusyError {}
/** How often the library is looked at for a work done in one go; a test may give its own. */
export declare const looks: { most: number };
/** Do `work`, which writes at once, by a look taken for it; the library is looked at again while something was moved meanwhile and nothing is written yet. */
export declare function inOneGo<T>(root: string, work: () => T): Promise<T>;
/** The engine's records that are a folder it keeps for itself, and no person's: what `enginesOwn` may write. */
export type OwnStore = Extract<EngineRecord, "media-copies" | "cut-history" | "sections">;
/** Throw (DoorRefused) when `file`, which is at `real`, is not in the store that the engine's own work (`enginesOwn`) writes; nothing for any other work. */
export declare function askWhereFrom(file: string, real: string): void;
/** Do `work` in one go for the engine itself, by a look taken for it, whatever request it is part of: it writes in `store`, a folder of the record `own` said by where it is on the disk, and is refused (DoorRefused) anywhere else, and through any link; what it moves there comes from there. In the agent's own process it is the agent's all the same. */
export declare function enginesOwn<T>(root: string, store: { own: OwnStore; store: string }, work: () => T): Promise<T>;
/** Whether an error is the doors' answer: a refusal, or what says to ask again (FILE_BUSY). */
export declare function isRefusal(error: unknown): boolean;
/** The library was there as what is served looked at it, and is not as it would write: nothing makes it again. */
export declare class LibraryGone extends FilesBusyError {}
/** Ask at once (`placeAsked`) for what is to be written beside something that takes a while, by a look taken for it, and then do that by the same look. */
export declare function askedFirst<T>(root: string, ask: () => void, work: () => T | Promise<T>): Promise<T>;
/** Why, of a refusal said about something that was made all the same: its message without that nothing was changed, and without to try again. */
export declare function reasonOf(message: string): string;
/** Move, take away or link what was asked for, at `file`, by `work`, at once, telling the library's other processes. */
export declare function movedHere<T>(file: string, work: () => T, how?: { judged?: boolean }): T;
/** Whether what is written at `real` may change who decides in the library that was looked at. */
export declare function mayDecideHere(real: string): boolean;
/** The library that what is being served has looked at; undefined where it has not. */
export declare function lookedAt(): string | undefined;
