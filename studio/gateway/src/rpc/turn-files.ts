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
//
// Each session speaks for itself, through its own `UnitTurns`: it ends no turn
// but its own, and once it is closed nothing it still hears begins or ends one.
//
// Neither call ever fails a turn. Whatever became of one turn's baseline, the
// next takes a fresh one, and a turn that is not recorded says so in the
// unit's journal.
// ---------------------------------------------------------------------------

import {
  closeTurn, reconcileTurn, sayUnrecorded, takeBaseline, takeOver, turnsLeft, type Baseline, type BaselineLimits, type TurnClock,
} from "@studio/contracts/src/turn-files.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import { LOCK_TTL_MS } from "@studio/contracts/src/lock-file.mjs";
import { unitFromKey, unitKeyOf, type UnitRef } from "../agent/session-record.js";

/** The turns of one session of a unit's agent. */
export interface UnitTurns {
  /** The agent is about to work, or already does: resolves once the unit's baseline is whole. The turn already begun, if one is. Never rejects. */
  begin(): Promise<void>;
  /** The agent has nothing left to do. Nothing when no turn of this session is begun. */
  end(): void;
  /** The session is over, and once `gone` has settled its agent writes nothing more: its turn ends, and it begins no other. */
  close(gone?: Promise<unknown>): void;
}

/** What a session manager is given: a word on the turns of each session it makes, the unit by its key. */
export interface TurnFiles {
  session(unit: string): UnitTurns;
}

/** A manager given none records nothing. */
export const NO_TURN_FILES: TurnFiles = { session: () => ({ begin: () => Promise.resolve(), end: () => {}, close: () => {} }) };

/** The longest a message to the agent waits for the turn before it to be recorded; what is not by then is said not to be. */
export const NEXT_MESSAGE_WAITS_MS = 10_000;
/** How long the end of a turn is tried again for a file another process holds, when no message waits. */
const TRY_FOR_MS = 40_000;
const TRY_EVERY_MS = 1_000;

export interface TurnKeeperOptions {
  /** The library the gateway serves. */
  root: string;
  warn?: (message: string) => void;
  limits?: Partial<BaselineLimits>;
  /** The lease's length and the clocks, and how long the next message waits: a test's to give. */
  clock?: TurnClock;
  nextMessageWaitsMs?: number;
}

interface Unit {
  /** The turn begun and not ended, and the session it is of. */
  open: { id: string; by: UnitTurns } | null;
  /** The baseline of the turn begun. */
  ready: Promise<void>;
  /** The turn whose baseline was last taken, until it is recorded. */
  taken: Baseline | null;
  /** Everything asked for the unit so far: one thing at a time. */
  last: Promise<void>;
  /** When what is being recorded has to be done, by performance.now(): a message waits, or the gateway stops. */
  by: number;
  /** Turns of another gateway said until our own began: once it dies, there is nothing more to say of them. */
  said: Set<string>;
}

export class TurnKeeper implements TurnFiles {
  private readonly units = new Map<string, Unit>();
  /** What was seen of other gateways' leases, from one look to the next. */
  private readonly seen = new Map<string, unknown>();
  /** Units with a turn of another gateway that lived when it was looked at. */
  private readonly watched = new Map<string, UnitRef>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: TurnKeeperOptions) {}

  session(key: string): UnitTurns {
    let closed = false;
    const turns: UnitTurns = {
      begin: () => (closed ? Promise.resolve() : this.begin(key, turns)),
      end: () => { if (!closed) this.end(key, turns); },
      close: (gone) => {
        if (closed) return;
        closed = true;
        this.end(key, turns, gone);
      },
    };
    return turns;
  }

  private begin(key: string, by: UnitTurns): Promise<void> {
    const ref = unitFromKey(key);
    if (!ref) return Promise.resolve();
    const unit = this.of(key);
    if (unit.open?.by === by) return unit.ready;
    // Another session's, which did not say it was over.
    if (unit.open) this.end(key, unit.open.by);
    const id = `turn_${ulid()}`;
    unit.open = { id, by };
    unit.by = Math.min(unit.by, performance.now() + (this.options.nextMessageWaitsMs ?? NEXT_MESSAGE_WAITS_MS));
    const { root, limits, clock } = this.options;
    unit.ready = this.then(key, async () => {
      await this.record(ref, unit, true);
      await this.recordLeft(ref, true);
      unit.by = Infinity;
      try {
        unit.taken = await takeBaseline(root, ref, id, { limits, clock });
      } catch (error) {
        await sayUnrecorded(root, ref, id, "turn", `What the agent writes by itself in this turn is not recorded: the unit's files could not be noted when it began (${messageOf(error)}).`, this.options.warn);
      }
    });
    return unit.ready;
  }

  private end(key: string, by: UnitTurns, gone?: Promise<unknown>): void {
    const unit = this.units.get(key);
    const ref = unitFromKey(key);
    if (!ref || unit?.open?.by !== by) return;
    unit.open = null;
    void this.then(key, async () => {
      await gone?.catch(() => undefined);
      await this.record(ref, unit, false);
    });
  }

  /** Records the turns left on disk by a gateway that died; one whose gateway lives, or may, is looked at again until it is gone. */
  async recover(units: readonly UnitRef[]): Promise<void> {
    for (const ref of units) {
      if (nothing(await this.left(ref))) continue;
      await this.then(unitKeyOf(ref), () => this.recordLeft(ref, false));
    }
  }

  /** Ends every turn begun, and waits until what was asked is done, not longer than a message would. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const [key, unit] of this.units) {
      if (unit.open) this.end(key, unit.open.by);
      unit.by = Math.min(unit.by, performance.now() + (this.options.nextMessageWaitsMs ?? NEXT_MESSAGE_WAITS_MS));
    }
    await Promise.all([...this.units.values()].map((unit) => unit.last));
  }

  /**
   * Records the turn whose baseline was last taken. What cannot be yet is
   * tried again while no message waits; with `last` it is said not to be
   * recorded, and so is what fails for another reason: the turn ends.
   */
  private async record(ref: UnitRef, unit: Unit, last: boolean): Promise<void> {
    const { taken } = unit;
    if (!taken) return;
    const until = () => unit.by;
    const tries = performance.now() + TRY_FOR_MS;
    const late = () => last || performance.now() >= Math.min(tries, unit.by);
    while ((await this.reconcile(ref, taken.id, { last: late(), until })) === "left") {
      // Not while a message waits that can wait no longer.
      for (let slept = 0; slept < TRY_EVERY_MS && !late(); slept += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    taken.lease.letGo();
    unit.taken = null;
  }

  private async reconcile(ref: UnitRef, id: string, options: { last: boolean; until?: () => number }): Promise<"ended" | "left"> {
    const { root, warn } = this.options;
    try {
      const outcome = await reconcileTurn(root, ref, id, { warn, ...options });
      return outcome && outcome.left > 0 ? "left" : "ended";
    } catch (error) {
      if (!options.last) return "left";
      await sayUnrecorded(root, ref, id, "part", `What the agent wrote by itself in this turn could not all be recorded: ${messageOf(error)}.`, warn);
      await closeTurn(root, ref, id).catch(() => undefined);
      return "ended";
    }
  }

  /** The turns on disk that are not this gateway's. */
  private left(ref: UnitRef) {
    const { root, clock } = this.options;
    return turnsLeft(root, ref, { mine: this.units.get(unitKeyOf(ref))?.taken?.id ?? null, seen: this.seen, ...clock });
  }

  /**
   * Ends the turns a gateway that died left on the unit. One whose gateway
   * lives is its own to end. Before a turn of ours begins (`beginning`), what
   * such a one has to say until then is said in its name, so that what our
   * agent does after is not taken for its, nor the reverse, should it turn out
   * to be dead.
   */
  private async recordLeft(ref: UnitRef, beginning: boolean): Promise<void> {
    const { root, clock, warn } = this.options;
    const key = unitKeyOf(ref);
    const unit = this.of(key);
    const until = () => unit.by;
    try {
      const { living, dead } = await this.left(ref);
      for (const id of dead) {
        if (!(await takeOver(root, ref, id, clock))) continue; // another gateway is ending it, or has
        if (unit.said.delete(id)) await closeTurn(root, ref, id);
        else await this.reconcile(ref, id, { last: true, until });
      }
      if (beginning) {
        for (const id of living.filter((each) => !unit.said.has(each))) {
          await reconcileTurn(root, ref, id, { warn, open: true, until });
          unit.said.add(id);
        }
      }
      if (living.length > 0) this.watch(key, ref);
      else this.watched.delete(key);
    } catch (error) {
      warn?.(`${key}: the turns left by another gateway could not be looked at: ${messageOf(error)}`);
    }
  }

  /** Looks at the unit again, a few times a lease, until no other gateway has a turn on it. */
  private watch(key: string, ref: UnitRef): void {
    this.watched.set(key, ref);
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.watched.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      for (const [each, unit] of this.watched) void this.then(each, () => this.recordLeft(unit, false));
    }, (this.options.clock?.ttlMs ?? LOCK_TTL_MS) / 3);
    this.timer.unref();
  }

  private of(key: string): Unit {
    let unit = this.units.get(key);
    if (!unit) this.units.set(key, (unit = { open: null, ready: Promise.resolve(), taken: null, last: Promise.resolve(), by: Infinity, said: new Set() }));
    return unit;
  }

  /** After what the unit was asked before; a failure is said, and stops nothing. */
  private then(key: string, work: () => Promise<void>): Promise<void> {
    const unit = this.of(key);
    const done = unit.last.then(work).catch((error: unknown) => {
      this.options.warn?.(`${key}: what the agent writes by itself could not be recorded: ${messageOf(error)}`);
    });
    unit.last = done;
    return done;
  }
}

const nothing = ({ living, dead }: { living: string[]; dead: string[] }): boolean => living.length + dead.length === 0;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
