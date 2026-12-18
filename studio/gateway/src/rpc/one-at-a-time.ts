// ---------------------------------------------------------------------------
// One message at a time, and a stop drops what waits
// ---------------------------------------------------------------------------
// A unit's session hands the agent one message at a time: the next is
// written once the agent has answered the one before (Pi: a second prompt
// inside the first one's preflight is swallowed; Codex: a turn/start or
// turn/steer is answered with the turn it went into, which the next needs).
// A stop drops what is still waiting to be written: it would run after the
// person stopped. Each message dropped is answered to its sender as not
// sent. Used by the Pi and the Codex sessions alike.
// ---------------------------------------------------------------------------

export class OneAtATime {
  /** The last message's hand-over, settled once the agent answered it. */
  private last: Promise<void> = Promise.resolve();
  /** Stops so far: a message queued before the last one is not written. */
  private drops = 0;

  /** `notSent`: what a sender dropped by a stop is told, in a person's words. */
  constructor(private readonly notSent: string) {}

  /** Runs `handOver` once every hand-over before it has settled, unless a stop came in between. */
  run<T>(handOver: () => Promise<T>): Promise<T> {
    const drops = this.drops;
    const done = this.last.then(() => {
      if (this.drops !== drops) throw new Error(this.notSent);
      return handOver();
    });
    this.last = done.then(() => {}, () => {});
    return done;
  }

  /** A stop: what is still waiting is not written. */
  drop(): void {
    this.drops += 1;
  }
}
