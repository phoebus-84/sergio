// ---------------------------------------------------------------------------
// What GET /health keeps of the parts that have to be asked
// ---------------------------------------------------------------------------
// The runtime is asked by running its doctor, and the providers by running
// FFmpeg and calling the speech worker. The route answers what was last said,
// with when, and asks nothing itself: the gateway asks as it starts, and a
// read that carries a credential has it asked again, behind the answer, once
// what is kept is a minute old.
// ---------------------------------------------------------------------------

import type { ComponentHealth } from "./index.js";

/** How old an answer is before a read with a credential has it asked again. */
export const HEALTH_KEPT_MS = 60_000;

/** The parts that are asked, as each says it is. */
export type AskedPart = "runtime" | "adapter";
type Said = Pick<ComponentHealth, "status" | "detail">;
export type PartProbe = (signal: AbortSignal) => Promise<Said>;

export class KeptHealth {
  private kept: Partial<Record<AskedPart, Said & { askedAt: string }>> = {};
  private asking: Promise<void> | null = null;
  private begunAt: number | null = null;
  private readonly stopped = new AbortController();

  constructor(private readonly probes: Record<AskedPart, PartProbe>, private readonly warn: (message: string) => void = () => {}) {}

  /** What the part last said, and when; `unknown` before it was asked. */
  part(name: AskedPart): ComponentHealth {
    const lastChecked = new Date().toISOString();
    const said = this.kept[name];
    return said ? { ...said, lastChecked } : { status: "unknown", detail: "Not asked yet.", askedAt: null, lastChecked };
  }

  /** Asks every part, behind whatever is going on: one asking at a time. */
  ask(): void {
    if (this.asking || this.stopped.signal.aborted) return;
    this.begunAt = Date.now();
    this.asking = Promise.all((Object.keys(this.probes) as AskedPart[]).map(async (name) => {
      let said: Said;
      try {
        said = await this.probes[name](this.stopped.signal);
      } catch (error) {
        if (this.stopped.signal.aborted) return;
        this.warn(`The ${name} could not be asked how it is: ${error instanceof Error ? error.message : String(error)}`);
        said = { status: "down", detail: "It could not be asked: the gateway's log says why." };
      }
      this.kept[name] = { ...said, askedAt: new Date().toISOString() };
    })).then(() => { this.asking = null; });
  }

  /** Asks again when the last asking began HEALTH_KEPT_MS ago or more. For a read that carries a credential. */
  askWhenOld(): void {
    if (this.begunAt === null || Date.now() - this.begunAt >= HEALTH_KEPT_MS) this.ask();
  }

  /** What is being asked is given up, its programs with it. */
  async stop(): Promise<void> {
    this.stopped.abort();
    await this.asking;
  }
}
