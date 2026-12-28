/** The variable that names another folder for the browser, in the environment alone. */
export const BROWSER_DIR_ENV: 'SERGIO_BROWSER_DIR';
/** How ensure.mjs ends when there is no browser: it can be kept nowhere, or could not be fetched. */
export const NO_BROWSER_EXITS: Readonly<{'not-writable': 3; 'not-fetched': 4}>;
/** The folders the headless Chrome may be kept under, in the order they are looked in. Throws when SERGIO_BROWSER_DIR is no whole path. */
export function browserPlaces(home?: string, env?: Record<string, string | undefined>): string[];
/** Where Remotion keeps the browsers it fetches when it is started in `folder`. */
export function keptIn(folder: string): string;
/** Why what is in `folder` is not to be run, when it is the person's cache and not theirs alone; null when it may be. */
export function whyNotTheirs(folder: string): string | null;
/** The folder of a browser of that kind that was fetched whole and may be run, the first of the places; null when there is none. */
export function whereBrowserIs(mode?: 'headless-shell' | 'chrome-for-testing', home?: string, env?: Record<string, string | undefined>): string | null;
/** Makes `folder` ready to have a browser fetched into it; null when it is, else why not. */
export function whyNotInto(folder: string, mode?: 'headless-shell' | 'chrome-for-testing'): string | null;
