/** The files bun loads by itself, for every NODE_ENV. */
export const ENV_FILES: readonly string[];
/** bun's own settings file. */
export const RUNTIME_SETTINGS: string;
/** What a .env of the start folder may name, each with what it is. */
export const FILE_NAMES: readonly (readonly [name: string, what: string])[];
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
/** The first name a .env text may not give, or gives a value that is not `plain`; undefined when there is none. */
export function foreignIn(text: string): { name: string; plain: boolean } | undefined;
/** A file of the start folder names what it may not, or gives a value that is not plain: nothing was asked. */
export class StartFolderError extends Error {
  constructor(name: string, file: string, plain?: boolean);
  readonly code: "host-refused";
  readonly variable: string;
  readonly file: string;
}
/** The folder this process started in. */
export const startFolder: string;
/** Another folder this process starts in: what its files hold is found now, and kept. */
export function alsoStartsIn(folder: string): void;
/** Refuses when a .env of the start folder names what it may not, or gives a value that is not plain. */
export function holdStart(): void;
/** The address `name` holds, for a credential or a token to be sent to; undefined when it is not set. Holds `holdStart`. */
export function ownAddress(name: string, env?: Record<string, string | undefined>): string | undefined;
/** What in `folder` decides what a program started there runs, or where it sends its login; null when nothing does. */
export function folderProblem(folder: string): { file: string; name?: string; why: string } | null;
/** What to tell a person of the studio folder they start agents in, or null: the file, the name in it, and what to do. */
export function folderWarning(folder: string): string | null;
/** An address as it may be shown: without the user and the password it may carry. */
export function shownAddress(address: unknown): string;
/** A text, with each address in it as it may be shown. */
export function shownIn(text: string): string;
