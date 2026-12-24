// Who goes next where one goes at a time: those that somebody waits on for an
// answer first, and what only fills a page, a preview, after them.

interface Waiting { go: () => Promise<void>; ready: () => Promise<void>; fail: (error: unknown) => void }

export class Line {
  private readonly first: Waiting[] = [];
  private readonly behind: Waiting[] = [];
  private serving = false;

  /** Do `work` when its turn comes and `ready` (the pace) resolves: before all that is `behind`, and after what asked before it. */
  take<T>(work: () => Promise<T>, { ready = async () => {}, behind = false }: { ready?: () => Promise<void>; behind?: boolean } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      (behind ? this.behind : this.first).push({ ready, fail: reject, go: () => work().then(resolve, reject) });
      if (!this.serving) void this.serve();
    });
  }

  private next(): Waiting | undefined {
    return this.first[0] ?? this.behind[0];
  }

  private async serve(): Promise<void> {
    this.serving = true;
    for (let next = this.next(); next; next = this.next()) {
      let failed: unknown;
      const ready = await next.ready().then(() => true, (error: unknown) => { failed = error; return false; });
      // One that came while this was waited for may go before it.
      if (ready && this.next() !== next) continue;
      (this.first.includes(next) ? this.first : this.behind).shift();
      if (ready) await next.go();
      else next.fail(failed);
    }
    this.serving = false;
  }
}
