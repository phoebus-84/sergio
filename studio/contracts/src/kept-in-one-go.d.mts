// What is written in one go in a channel's or a series' own files, in its history.
// Kept alongside kept-in-one-go.mjs so TypeScript consumers get the same contract.

/**
 * Do `work` in one go (doors.mjs `inOneGo`), as a change of the files of the
 * channel or the series that the folder `dir` is, or is in: each kept before it
 * is replaced, and said in the level's journal, as the step of what is being
 * served. For a folder of a film or an episode, `inOneGo` and nothing more, but
 * where `unit` names it.
 * `places`: the files and folders below `dir` it writes, held while it does.
 */
export declare function keptInOneGo<T>(root: string, dir: string, places: readonly string[], work: () => T, options?: {
  /** Folders of the level where the work sets aside a copy of what it replaces: what is made there is not said. */
  aside?: readonly string[];
  /** The film's unit that `dir` is the folder of: its journal says what was changed. */
  unit?: { channel: string; series: string; episode: string } | null | undefined;
  /** Of a file it makes, by its path in the level: what that is a copy of, said in its line. */
  copied?: { path: string; from: { channel: string; path: string; revision: string } } | null | undefined;
  /** Told of a line that could not be written: the console by default. */
  warn?: (message: string) => void;
}): Promise<T>;
