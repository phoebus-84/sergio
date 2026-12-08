/**
 * A failure with a code a caller can act on: `ssh-unavailable`, `bad-machines-file`, `no-machine`, `tunnel-failed`, `lock-failed`;
 * for rented machines `not-rented`, `unknown-provider`, `no-credentials`, `no-capacity`, `over-price`, `provider-failed`,
 * `stop-unverified`, `lease-left`, `interrupted`, `time-limit`; for prepared images `bad-images-file`, `bad-recipe`,
 * `recipe-failed`, `image-declared`, `image-failed`, `image-left`, `image-not-ours`; for the planner
 * `bad-measurements-file`, `bad-measurement`, `bad-estimates-file`.
 */
export class MachineError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "MachineError";
  }
}
