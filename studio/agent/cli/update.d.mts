/** The changelog's sections newer than release `from` (no leading v), down to it. */
export declare function changesSince(changelog: string, from: string): string;

/**
 * Moves a release checkout to the newest release tag (or `--to=<tag>`),
 * reinstalls and says what changed. Returns the exit code.
 */
export declare function update(
  args: string[],
  out?: { write(text: string): unknown },
  deps?: { root?: string; install?: (root: string) => void },
): number;
