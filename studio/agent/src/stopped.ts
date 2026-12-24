// ---------------------------------------------------------------------------
// Whether a tool ended because it was told to stop (ADR-0085)
// ---------------------------------------------------------------------------
// Asked of a person's run by the host that runs it, and of the agent's by what
// journals it (generations.ts).
// ---------------------------------------------------------------------------

/** The codes the studio's packages give a stop, and Node's own. */
const STOP_CODES = new Set(["cancelled", "PROCESS_CANCELLED", "aborted", "interrupted", "ABORT_ERR"]);
/** The words they say it in, for the tools that keep only an error's words. */
const STOP_WORDS = /\b(cancell?ed|aborted|interrupted|stopped)\b/i;

/**
 * Whether a failure is the stop that was asked: the signal's own error, one
 * with a stop's name or code, or an answer that says so. A tool that broke
 * for another reason after a stop was asked failed, and is not this.
 */
export function saysStopped(result: { isError: boolean; thrown?: unknown; details?: unknown; content?: readonly { type: string; text?: unknown }[] }, signal: AbortSignal): boolean {
  if (!result.isError || !signal.aborted) return false;
  for (let error = result.thrown, depth = 0; error && typeof error === "object" && depth < 5; error = (error as { cause?: unknown }).cause, depth++) {
    const { name, code } = error as { name?: unknown; code?: unknown };
    if (error === signal.reason || name === "AbortError" || (typeof code === "string" && STOP_CODES.has(code))) return true;
  }
  const code = (result.details as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string") return STOP_CODES.has(code);
  return (result.content ?? []).some((part) => part?.type === "text" && typeof part.text === "string" && STOP_WORDS.test(part.text));
}
