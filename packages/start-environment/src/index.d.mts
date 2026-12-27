/** The files bun loads by itself, for every NODE_ENV. */
export const ENV_FILES: readonly string[];
/** bun's own settings file. */
export const RUNTIME_SETTINGS: string;
/** What a .env of the start folder may name, each with what it is. */
export const FILE_NAMES: readonly (readonly [name: string, what: string])[];
/** Of FILE_NAMES, the harness's: a .env may hold them, and the engine's own reading leaves them there. */
export const HARNESS_NAMES: readonly string[];
/** Addresses nothing secret is sent to: the engine reads them by itself. */
export const OPEN_ADDRESSES: readonly string[];
/** Names that decide what a program loads or whom it believes, and mean nothing when empty. */
export const EMPTY_WHEN_UNSET: readonly string[];
/** Whether a .env of the start folder may name `name`. */
export function mayBeInAFile(name: string): boolean;
/** Whether `name` is an address, by its shape, that something secret may be sent to. */
export function isAddress(name: string): boolean;
/** The names a .env text gives a value. */
export function namesIn(text: string): Set<string>;
/** The names of a .env text that are one of FILE_NAMES but for the case of their letters, each with how it is written. */
export function otherCaseIn(text: string): { name: string; written: string }[];
/** What is said of such a name, after its file's. */
export function otherCaseWords(one: { name: string; written: string }): string;
/** What a .env text holds that it may not: a name, or a sign (a `$`, a backtick, a `\`) and its line, wherever it is. */
export interface Foreign { name?: string; sign?: string; line?: number; /** What is wrong with the file itself: "is a link", "is larger than 64 KB"… */ is?: string }
/** The first of them; undefined when there is none. */
export function foreignIn(text: string): Foreign | undefined;
/** A file of the start folder holds what it may not: nothing was asked. */
export class StartFolderError extends Error {
  constructor(foreign: Foreign, file: string);
  readonly code: "host-refused";
  readonly variable: string | undefined;
  readonly line: number | undefined;
  readonly file: string;
}
/** The folder this process started in. */
export const startFolder: string;
/** Another folder this process starts in: what its files hold is found now, and kept. */
export function alsoStartsIn(folder: string): void;
/** Refuses when a .env of the start folder holds what it may not. */
export function holdStart(): void;
/** Whether `holdStart` refuses. */
export function isHeld(): boolean;
/** The address `name` holds, for a credential or a token to be sent to; undefined when it is not set. Holds `holdStart`. */
export function ownAddress(name: string, env?: Record<string, string | undefined>): string | undefined;
/** What in `folder` decides what a program started there runs, or where it sends its login; null when nothing does. */
export function folderProblem(folder: string): { file: string; why: string; remedy?: string; elsewhere?: (what: string) => string } | null;
/** What to tell a person of the studio folder they start agents in, or null: the file, the name in it, and what to do. */
export function folderWarning(folder: string): string | null;
/** An address as it may be shown: without the user and the password it may carry. */
export function shownAddress(address: unknown): string;
/** A text, with each address in it as it may be shown. */
export function shownIn(text: string): string;
