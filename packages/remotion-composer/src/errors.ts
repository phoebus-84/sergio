export type ComposerErrorCode =
  | 'invalid-timeline'
  | 'unknown-kit'
  | 'bad-kit'
  | 'bad-props'
  | 'wrong-profile'
  | 'missing-asset'
  | 'hash-mismatch'
  | 'render-failed'
  | 'loudness-failed'
  | 'bad-sheet'
  | 'sheet-failed'
  | 'no-browser';

export interface ComposerProblem {
  code: ComposerErrorCode;
  message: string;
  /** JSON path into the timeline, e.g. $.tracks[1].items[0].props.fit */
  path: string;
}

export class ComposerError extends Error {
  constructor(
    readonly code: ComposerErrorCode,
    message: string,
    readonly problems: ComposerProblem[] = [],
  ) {
    super(message);
    this.name = 'ComposerError';
  }
}

/** Why there is no headless Chrome to draw with: only the first may pass by itself. */
export type NoBrowserWhy = 'not-fetched' | 'not-writable' | 'does-not-start';

const NO_BROWSER: Record<NoBrowserWhy, string> = {
  'not-fetched': 'the headless Chrome that videos are drawn with is not on this machine and could not be downloaded: connect the machine to the internet and render again, or set SERGIO_BROWSER_DIR to a folder that has it',
  'not-writable': 'the headless Chrome that videos are drawn with is not on this machine, and there is no folder it can be kept in: set SERGIO_BROWSER_DIR, in the environment Sergio is started with, to a folder that can be written, by its whole path, and render again',
  'does-not-start': 'the headless Chrome that videos are drawn with is on this machine and does not start: install the system libraries Chrome needs (https://remotion.dev/docs/troubleshooting/browser-launch) and render again',
};

/**
 * There is no headless Chrome to draw with: nothing is wrong with the video.
 * The message is for a person, says what to do, and names no place of the
 * machine; what the program that looked for it said is the `cause`.
 */
export class NoBrowserError extends ComposerError {
  readonly details: {why: NoBrowserWhy};
  constructor(why: NoBrowserWhy, said: string) {
    super('no-browser', NO_BROWSER[why]);
    this.name = 'NoBrowserError';
    this.details = {why};
    this.cause = new Error(said);
  }
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What Remotion was asked for and did not do, by its own code: but for want of a browser, which is no fault of what was drawn. */
export const failedAs = (code: ComposerErrorCode, what: string, error: unknown): ComposerError =>
  (error instanceof NoBrowserError ? error : new ComposerError(code, `${what}: ${said(error)}`));
