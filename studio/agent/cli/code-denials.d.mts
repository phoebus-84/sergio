/**
 * Claude Code permission rules that keep the producer from editing Sergio:
 * `Edit(//<root>/**)`, or, when `library` lives inside `root`, one rule for
 * each entry beside the library and beside every folder that holds it.
 * Both paths are real (links resolved) and absolute.
 */
export declare function codeDenials(root: string, library: string): string[];
