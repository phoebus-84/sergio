// Who asks the disk for a look at a library, and what a silent disk holds.
// Kept alongside look-threads.mjs so TypeScript consumers get the same contract.

/** A thread that looks: one question after another, many in one message (`askAll`), or, a test's own, one at a time (`ask`). */
export interface LookThread {
  ask?(question: unknown, answered: (error: Error | null, value?: unknown) => void): void;
  /** `each` is told of each answer in its turn, and `done` once no more comes. */
  askAll?(questions: readonly unknown[], each: (error: Error | null, value?: unknown) => void, done: (error: Error | null) => void): void;
  /** Which of the questions is under way. */
  at?(): number;
  /** Those after the one under way are not to be answered. */
  leaveRest?(): void;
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
