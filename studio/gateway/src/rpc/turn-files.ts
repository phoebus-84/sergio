// ---------------------------------------------------------------------------
// What an agent writes by itself in a turn, recorded when the turn ends (ADR-0090)
// ---------------------------------------------------------------------------
// The session managers say when a unit's agent begins to work and when it has
// nothing left to do; nothing else is asked of a harness. Between the two the
// unit's baseline is on disk (contracts turn-files.mjs), and at the end what
// the agent wrote with its own tools, or a shell, is in the unit's journal.
//
// A manager waits for `begin` before it hands the agent its words, so that the
// baseline is of the files as they were. Several messages the agent answers in
// one stretch of work are one turn here: one baseline, one step in the history.
// Neither call ever fails a turn: what goes wrong is said in the log.
// ---------------------------------------------------------------------------

import { openTurns, reconcileTurn, takeBaseline, type BaselineLimits } from "@studio/contracts/src/turn-files.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import { unitFromKey, unitKeyOf, type UnitRef } from "../agent/session-record.js";

/** What a session manager tells of its units' turns, each unit by its key. */
export interface TurnFiles {
  /** The agent is about to work on the unit, or already does: resolves once the unit's baseline is whole. The turn already begun, if one is. Never rejects. */
  begin(unit: string): Promise<void>;
  /** The agent has nothing left to do on the unit, and once `gone` has settled writes nothing more. Nothing when no turn is begun. */
  end(unit: string, gone?: Promise<unknown>): void;
}

/** A manager given none records nothing. */
export const NO_TURN_FILES: TurnFiles = { begin: () => Promise.resolve(), end: () => {} };

export interface TurnKeeperOptions {
  /** The library the gateway serves. */
  root: string;
  warn?: (message: string) => void;
  limits?: Partial<BaselineLimits>;
}

interface Unit {
  /** The turn begun and not ended, by its id. */
  open: string | null;
  /** The baseline of the turn begun. */
  ready: Promise<void>;
  /** The turn whose baseline was last taken, until it is recorded: on disk it can be removed. */
  taken: string | null;
  /** Everything asked for the unit so far: one thing at a time. */
  last: Promise<void>;
}

export class TurnKeeper implements TurnFiles {
  private readonly units = new Map<string, Unit>();

  constructor(private readonly options: TurnKeeperOptions) {}

  begin(key: string): Promise<void> {
    const ref = unitFromKey(key);
    if (!ref) return Promise.resolve();
    const unit = this.of(key);
    if (unit.open !== null) return unit.ready;
    const id = `turn_${ulid()}`;
    unit.open = id;
    unit.ready = this.then(key, "the files of the unit could not be noted as a turn began: what the agent writes by itself in it is not recorded", async () => {
      await this.finish(ref);
      unit.taken = (await takeBaseline(this.options.root, ref, id, this.options.limits)) ? id : null;
    });
    return unit.ready;
  }

  end(key: string, gone?: Promise<unknown>): void {
    const unit = this.units.get(key);
    const ref = unitFromKey(key);
    if (!ref || !unit?.open) return;
    unit.open = null;
    void this.then(key, "what the agent wrote by itself in its turn is not recorded yet", async () => {
      await gone?.catch(() => undefined);
      await this.finish(ref);
    });
  }

  /** Records the turns a gateway that stopped without ending them left on disk. */
  async recover(units: readonly UnitRef[]): Promise<void> {
    for (const ref of units) {
      if ((await openTurns(this.options.root, ref)).length === 0) continue;
      // A turn begun since finishes what was left before it takes its own baseline.
      if (this.units.get(unitKeyOf(ref))?.open) continue;
      await this.then(unitKeyOf(ref), "what the agent wrote before the gateway stopped is not recorded yet", () => this.finish(ref));
    }
  }

  /** Ends every turn begun, and waits until what was asked is done. */
  async close(): Promise<void> {
    for (const key of [...this.units.keys()]) this.end(key);
    await Promise.all([...this.units.values()].map((unit) => unit.last));
  }

  /** Records every turn whose baseline is on disk: called when none is begun, or before the one that is has taken its own. */
  private async finish(ref: UnitRef): Promise<void> {
    const { root, warn } = this.options;
    const unit = this.of(unitKeyOf(ref));
    const ids = new Set([...(unit.taken ? [unit.taken] : []), ...await openTurns(root, ref)]);
    unit.taken = null;
    for (const id of ids) await reconcileTurn(root, ref, id, { warn });
  }

  private of(key: string): Unit {
    let unit = this.units.get(key);
    if (!unit) this.units.set(key, (unit = { open: null, ready: Promise.resolve(), taken: null, last: Promise.resolve() }));
    return unit;
  }

  /** After what the unit was asked before; a failure is said, with `lost`, and stops nothing. */
  private then(key: string, lost: string, work: () => Promise<void>): Promise<void> {
    const unit = this.of(key);
    const done = unit.last.then(work).catch((error: unknown) => {
      this.options.warn?.(`${key}: ${lost}: ${error instanceof Error ? error.message : String(error)}`);
    });
    unit.last = done;
    return done;
  }
}
