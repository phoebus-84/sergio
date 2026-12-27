/**
 * A failure with a code a caller can act on: `ssh-unavailable`, `bad-machines-file`, `no-machine`, `tunnel-failed`, `lock-failed`;
 * for rented machines `not-rented`, `unknown-provider`, `no-credentials`, `no-capacity`, `over-price`, `provider-failed`,
 * `host-refused` (an address the provider's credential is not sent to), `refused-argument` (a value that is not one for the provider's program),
 * `stop-unverified`, `answer-unreadable`, `wrong-account`, `lease-left`, `interrupted`, `time-limit`; for prepared images `bad-images-file`, `bad-recipe`,
 * `recipe-failed`, `image-declared`, `image-failed`, `image-left`, `image-not-ours`; for the planner
 * `bad-measurements-file`, `bad-measurement`, `bad-estimates-file`.
 */
export class MachineError extends Error {
  constructor(readonly code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MachineError";
  }

  /**
   * Set on the error of a start that made nothing for certain: it was refused
   * before a machine was asked for, or the provider's own answer refused it.
   * False where a machine may have been made, whatever the error is: the answer
   * to a launch was lost, or could not be read. Absent, only the code says.
   */
  madeNothing?: boolean;
}

/** What another check refused (an error with a code of this kind), in this package's own error, with what to do about the machine after it. */
export function asMachineError(e: unknown, otherwise = ""): unknown {
  if (e instanceof MachineError || !(e instanceof Error) || (e as { code?: unknown }).code !== "host-refused") return e;
  return new MachineError("host-refused", `${e.message}${otherwise}`, { cause: e });
}

/**
 * The error of a start whose machine could not be deleted after it failed:
 * the start's own error stays the message and the cause, with what became of
 * the machine after it. Code `lease-left`: a machine may be running.
 */
export function leftRunning(cause: unknown, what: string, stopError: unknown, kept: string): MachineError {
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
  return new MachineError("lease-left", `${said(cause)}; and ${what} could not be deleted (${said(stopError)}): ${kept}`, { cause });
}
