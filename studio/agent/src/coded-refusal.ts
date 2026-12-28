// ---------------------------------------------------------------------------
// A refusal's code, said by every tool the same (#427, #433)
// ---------------------------------------------------------------------------
// The budget refuses with a code, and with whose file is at fault, wherever it
// is asked; what draws, with `no-browser`, when it has none (#433). A tool that is refused says it in words of its own, in a batch or
// around a longer sentence, and the code would be lost there. So who meets
// such a refusal notes it here, and the run (run-context.ts) looks for its
// sentence in what the tool answered: only a failure that says the refusal
// takes its code, never one that failed for another reason after it.
//
// The agent is told in words alone, whatever harness it is in: the code goes
// before them. Who reads an answer whole finds it in `details` too.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import { BudgetUnreadable, SpendRefused } from "@studio/contracts/src/budget.mjs";

/** What refused, for an answer's `details`: its code, and what is beside it. */
export type RefusalSaid = Record<string, unknown> & { code: string };

const noted = new AsyncLocalStorage<{ message: string; said: RefusalSaid }[]>();

/**
 * Why there is no headless Chrome to draw with, beside its code, when that is
 * what `error` says (NoBrowserError of @av/remotion-composer): empty for any
 * other. Where it was looked for is said here, on this process's own output: an
 * answer names no place of the machine.
 */
export function noBrowserDetails(error: unknown): { why?: string } {
  const { code, details, cause } = (error ?? {}) as { code?: unknown; details?: { why?: unknown }; cause?: unknown };
  if (code !== "no-browser" || typeof details?.why !== "string") return {};
  if (cause instanceof Error) console.warn(`no-browser: ${cause.message}`);
  return { why: details.why };
}

/** What a refusal says of itself, when it is one that has a code every tool says. */
function codeOf(error: unknown): { message: string; said: RefusalSaid } | null {
  const { why } = noBrowserDetails(error);
  if (why) return { message: (error as Error).message, said: { code: "no-browser", why } };
  if (!(error instanceof BudgetUnreadable || error instanceof SpendRefused)) return null;
  return { message: error.message, said: { code: error.code, ...error.details } };
}

/** Run a call of a tool, hearing the refusals it meets. */
export const hearingRefusals = <T>(call: () => T): T => noted.run([], call);

/** Do what may be refused, and have the run hear it when it is. */
export async function heard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const refusal = codeOf(error);
    if (refusal) noted.getStore()?.push(refusal);
    throw error;
  }
}

/** The refusal a failure is of: the error's own, or the last one met whose sentence is in what the tool said. */
export function refusalSaid(words: string, error?: unknown): RefusalSaid | null {
  return (codeOf(error) ?? noted.getStore()?.filter(({ message }) => words.includes(message)).at(-1))?.said ?? null;
}

/** A failure's words with the code before them, unless they say it. */
export const withCode = (words: string, { code }: RefusalSaid): string => (words.includes(code) ? words : `${code}: ${words}`);

/** Where a thrown failure carries what refused it, to the host that answers with it. */
const REFUSAL = Symbol.for("@studio/agent/refusal");
/** The failure, saying what refused it: its code before the words, and all of it for the host. */
export function refusedAs(error: Error, said: RefusalSaid): Error {
  error.message = withCode(error.message, said);
  return Object.defineProperty(error, REFUSAL, { value: said, configurable: true });
}
export const refusalCarried = (error: unknown): RefusalSaid | null => (error instanceof Error ? (error as { [REFUSAL]?: RefusalSaid })[REFUSAL] ?? null : null);
