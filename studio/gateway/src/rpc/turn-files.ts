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
// next takes a fresh one, and no turn is closed in silence: what is not
// recorded is said not to be, in the unit's journal.
// ---------------------------------------------------------------------------

import {
  closeUnrecorded, dropGone, letBe, reconcileTurn, takeBaseline, takeOver, turnsLeft,
  type Baseline, type BaselineLimits, type TakenOver, type TurnClock,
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

/**
 * How long a message to the agent waits for the turn before it to be recorded:
 * while a part of it is done every `idleMs`, and `mostMs` at most. What is not
 * by then is said not to be.
 */
export const NEXT_MESSAGE_WAITS = Object.freeze({ idleMs: 5_000, mostMs: 60_000 });
/** How long the end of a turn is tried again for a file another process holds, when no message waits. */
const TRY_FOR_MS = 40_000;
const TRY_EVERY_MS = 1_000;

/** How long a baseline is being taken before the conversation says so. */
const PREPARING_IS_SAID_MS = 1_000;

export interface TurnWait { unit: string; turn: string; phase: "recording" | "preparing"; state: "started" | "ended" }

export interface TurnKeeperOptions {
  /** The library the gateway serves. */
  root: string;
  warn?: (message: string) => void;
  limits?: Partial<BaselineLimits>;
  /**
   * Told when a message to a unit's agent waits, and when it no longer does:
   * for its last turn to be recorded, or for the next to be prepared, once that
   * has taken `PREPARING_IS_SAID_MS`.
   */
  say?: (unit: string, data: TurnWait) => void;
  /** The lease's length and the clocks, and how long the next message waits: a test's to give. */
  clock?: TurnClock;
  nextMessageWaits?: { idleMs: number; mostMs: number };
  preparingIsSaidMs?: number;
}

interface Unit {
  /** The turn begun and not ended, and the session it is of. */
  open: { id: string; by: UnitTurns } | null;
  /** The baseline of the turn begun. */
  ready: Promise<void>;
  /** The turn whose baseline was last taken, until it is recorded. */
  taken: Baseline | null;
  /** The turn ended and not all recorded, if one is. */
  ending: string | null;
  /** Everything asked for the unit so far: one thing at a time. */
  last: Promise<void>;
  /** Since when a message waits for what is being recorded, or the gateway stops, by performance.now(); null when none does. */
  waiting: number | null;
  /** When a part of it was last done. */
  progress: number;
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
    unit.waiting ??= performance.now();
    const { root, limits, clock, warn, preparingIsSaidMs = PREPARING_IS_SAID_MS } = this.options;
    // What is recorded now, or will be before this: the message waits from here on.
    const recording = unit.ending ? this.saying(key, unit.ending, "recording") : null;
    unit.ready = this.then(key, async () => {
      if (unit.taken) await this.record(ref, unit, true);
      recording?.();
      await this.recordLeft(ref, true);
      unit.waiting = null;
      let prepared: (() => void) | null = null;
      const late = setTimeout(() => { prepared = this.saying(key, id, "preparing"); }, preparingIsSaidMs);
      try {
        unit.taken = await takeBaseline(root, ref, id, { limits, clock });
        if (unit.taken && unit.taken.uncopied > 0) warn?.(`${key}: ${unit.taken.uncopied} texts of the unit were past what is copied as a turn begins: the earlier content of one the agent changes by itself in ${id} is not kept`);
      } catch (error) {
        await closeUnrecorded(root, ref, id, `What the agent writes by itself in this turn is not recorded: the unit's files could not be noted when it began (${messageOf(error)}).`, warn);
      } finally {
        clearTimeout(late);
        (prepared as (() => void) | null)?.();
      }
    });
    return unit.ready;
  }

  private end(key: string, by: UnitTurns, gone?: Promise<unknown>): void {
    const unit = this.units.get(key);
    const ref = unitFromKey(key);
    if (!ref || unit?.open?.by !== by) return;
    unit.ending = unit.open.id;
    unit.open = null;
    void this.then(key, async () => {
      await gone?.catch(() => undefined);
      await this.record(ref, unit, false);
    });
  }

  /**
   * Records the turns left on disk by a gateway that died; one whose gateway
   * lives, or may, is looked at again until it is gone. The mark of one whose
   * unit is in the library no more is removed.
   */
  async recover(units: readonly UnitRef[]): Promise<void> {
    await dropGone(this.options.root).catch((error: unknown) => this.options.warn?.(`the marks of turns could not be looked at: ${messageOf(error)}`));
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
      unit.waiting ??= performance.now();
    }
    await Promise.all([...this.units.values()].map((unit) => unit.last));
  }

  /** When what is being recorded has to be done: never, while nothing waits for it. */
  private until(unit: Unit): number {
    if (unit.waiting === null) return Infinity;
    const { idleMs, mostMs } = this.options.nextMessageWaits ?? NEXT_MESSAGE_WAITS;
    return Math.min(unit.waiting + mostMs, Math.max(unit.waiting, unit.progress) + idleMs);
  }

  /** Runs what a message waits for, saying that it does. */
  private async waited(key: string, turn: string, work: () => Promise<void>): Promise<void> {
    const done = this.saying(key, turn, "recording");
    try {
      await work();
    } finally {
      done();
    }
  }

  /** Says that a message waits, and answers what says that it no longer does. */
  private saying(key: string, turn: string, phase: TurnWait["phase"]): () => void {
    this.options.say?.(key, { unit: key, turn, phase, state: "started" });
    return () => this.options.say?.(key, { unit: key, turn, phase, state: "ended" });
  }

  /**
   * Records the turn whose baseline was last taken. What cannot be yet is
   * tried again while no message waits; with `last` it is said not to be
   * recorded. When that cannot be said either, the turn is let be: it is ended
   * as one that a dead gateway left.
   */
  private async record(ref: UnitRef, unit: Unit, last: boolean): Promise<void> {
    const { taken } = unit;
    if (!taken) {
      unit.ending = null;
      return;
    }
    const tries = performance.now() + TRY_FOR_MS;
    const late = () => last || performance.now() >= Math.min(tries, this.until(unit));
    for (;;) {
      const now = late();
      if (await this.reconcile(ref, unit, taken.id, { last: now })) break;
      if (now) {
        taken.lease.letGo();
        await letBe(this.options.root, ref, taken.id);
        this.watch(unitKeyOf(ref), ref);
        break;
      }
      // Not while a message waits that can wait no longer.
      for (let slept = 0; slept < TRY_EVERY_MS && !late(); slept += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    taken.lease.letGo();
    unit.taken = null;
    if (unit.ending === taken.id) unit.ending = null;
  }

  /** Ends a turn; false when it is left, with something to say yet. */
  private async reconcile(ref: UnitRef, unit: Unit, id: string, options: { last: boolean; dead?: TakenOver }): Promise<boolean> {
    const { root, warn } = this.options;
    const progress = () => { unit.progress = performance.now(); };
    try {
      return (await reconcileTurn(root, ref, id, { warn, until: () => this.until(unit), progress, ...options })).outcome === "closed";
    } catch (error) {
      if (!options.last) return false;
      return closeUnrecorded(root, ref, id, `What the agent wrote by itself in this turn could not all be recorded: ${messageOf(error)}.`, warn);
    }
  }

  /** The turns open on the unit that are not this gateway's. */
  private left(ref: UnitRef) {
    const { root, clock } = this.options;
    return turnsLeft(root, ref, { mine: this.units.get(unitKeyOf(ref))?.taken?.id ?? null, seen: this.seen, ...clock });
  }

  /**
   * Ends the turns a gateway that died left on the unit. One whose gateway
   * lives is its own to end. Before a turn of ours begins (`beginning`), what
   * such a one has to say until then is said in its name, and what cannot be is
   * put off: should it turn out to be dead, only that is still its.
   */
  private async recordLeft(ref: UnitRef, beginning: boolean): Promise<void> {
    const { root, clock, warn } = this.options;
    const key = unitKeyOf(ref);
    const unit = this.of(key);
    try {
      const { living, dead } = await this.left(ref);
      let kept = false;
      for (const id of dead) {
        const taken = await takeOver(root, ref, id, clock);
        if (!taken) continue; // another gateway is ending it, or has
        const end = async () => {
          if (await this.reconcile(ref, unit, id, { last: true, dead: taken })) return;
          kept = true;
          await letBe(root, ref, id);
        };
        await (beginning ? this.waited(key, id, end) : end());
      }
      for (const id of beginning ? living : []) {
        await this.waited(key, id, async () => {
          await reconcileTurn(root, ref, id, { warn, open: true, until: () => this.until(unit), progress: () => { unit.progress = performance.now(); } });
        });
      }
      if (living.length > 0 || kept) this.watch(key, ref);
      else this.watched.delete(key);
    } catch (error) {
      this.watch(key, ref);
      warn?.(`${key}: the turns left by another gateway could not be looked at, and will be again: ${messageOf(error)}`);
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
    if (!unit) this.units.set(key, (unit = { open: null, ready: Promise.resolve(), taken: null, ending: null, last: Promise.resolve(), waiting: null, progress: 0 }));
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
