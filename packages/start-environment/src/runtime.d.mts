/** The empty file the engine carries, by which a runtime of its own is told that it has no settings and no environment files. */
export const EMPTY_FILE: string;
/**
 * The command that starts a program of the engine's own with the runtime this process is run by: on bun, first the options by
 * which neither the settings nor the environment files of a folder are read. `args`: the runtime's own options, the program, its arguments.
 */
export function ownRuntime(args: readonly string[], options?: { command?: string; isBun?: boolean; empty?: string }): { command: string; args: string[] };
