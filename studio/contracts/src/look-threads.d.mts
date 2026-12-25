// Who asks the disk for a look at a library, and what a silent disk holds.
// Kept alongside look-threads.mjs so TypeScript consumers get the same contract.

/** A thread that looks: one question at a time. */
export interface LookThread {
  ask(question: unknown, answered: (error: Error | null, value?: unknown) => void): void;
  /** How many calls on the disk it has begun. */
  beats(): number;
  /** Let the process end without it. */
  leave(): void;
  end(): void;
}
/** How a thread is begun; how long one call on the disk may take before the disk is silent; how long a person's change waits for the projects it is not of; how long one question holds others up. A test gives its own. */
export declare const threads: { begin: () => LookThread; silentMs: number; othersMs: number; slowMs: number };
/** A thread of its own, begun with these arguments of Node's. */
export declare function beginThread(execArgv?: readonly string[]): LookThread;
