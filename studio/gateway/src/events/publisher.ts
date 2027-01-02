// ---------------------------------------------------------------------------
// Event publisher — pushes stage transitions to the event bus
// ---------------------------------------------------------------------------
// Reads a unit's stages from the execution service and emits an event for each
// one that changed state since it was last read.
//
// Which units: the ones whose journal changed. ProductionWatch calls
// `pollForEpisode` when the workspace watcher reports a unit's
// journal/events.jsonl, so a stage moved by the agent, the CLI or this gateway
// is read again at once, whoever moved it (#91: before that nothing called
// `pollForEpisode`, the interval polled no unit, and no stage event was ever
// published). The interval stays as a net under a missed file event, for the
// units that changed in the last half hour.
//
// When the gateway starts, the server has the publisher read every unit that
// keeps a journal once (`prime`), publishing nothing: that is the state the
// first change is compared to. From then on a unit read for the first time
// outside priming says each of its stages, from `unknown` (#236): one made
// since the start, one whose journal was made since, and one that changed
// before priming reached it or whose priming read failed. Before `prime` is
// called (a publisher a test makes) the first reading of a unit says nothing.
// A unit is read once at a time: a reading asked while one runs follows it.
//
// A claim that lapses writes nothing in the journal, so no file event wakes
// the publisher: a reading that finds a live claim reads the unit again when
// the claim's time runs out, and a claim that was live and is now expired is
// said as `stage.claim-lapsed`, before the stage's own event (#236).
//
// The take a stage stands on is compared too: choosing another take moves no
// state when the stage has no review gate, and is said as
// `stage.take-selected` (#244).
//
// A review asked for or answered is said as `review.requested` or
// `review.answered` (#209): the unit's review records are read with its
// status, and each one added since the last reading is said, in order. A
// rejection moves no state (the stage still waits for its review), so it was
// said by nothing before. A unit's first reading outside priming says the
// last review record of each of its stages, as it says its stages.
//
// A stage that follows its files is decided on too (ADR-0099), and a change
// of those files undoes the decision with no line in the journal: said as
// `review.invalidated`, with the code the status gives.
//
// It used to poll `RuntimeClient.status`, which shells out to `vpr status`,
// and matched stages across polls with `previous.find(p => p.id === s.id)`.
// The status report names its stages `stageId`, so `s.id` was `undefined` on
// both sides: every stage matched the first one in the list, and every event
// this class published named `stageId: undefined`. Nothing caught it because
// nothing tested this file.
// ---------------------------------------------------------------------------

import type { EventBus } from "./bus.js";
import { createEvent } from "./bus.js";
import type { WorkspaceWatcher } from "./watcher.js";
import type { EpisodeRef } from "../runtime/client.js";
import { makeExecutionService, DEFAULT_PIPELINE } from "../runtime/service.js";
import type { ExecutionService, StageReviewReport } from "@studio/runtime";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { readReviewRecords, type UnitReviewRecord } from "../runtime/reviews.js";

/** How long after a unit's journal last changed the interval keeps reading it. */
const WATCH_FOR_MS = 30 * 60_000;

export interface EventPublisherOptions {
  bus: EventBus;
  /** How often to poll the execution service (ms). Default 10s. */
  pollMs?: number;
  /**
   * Where the library lives. The server resolves this once; required,
   * because a publisher that fell back to `AVG_LIBRARY_ROOT ?? "./library"`
   * would poll a different tree from the one the gateway serves whenever the
   * root came from `libraryRoots` rather than the environment.
   */
  libraryRoot: string;
  /**
   * The operator's credential (avg-qr4.3), threaded through to the execution
   * service like `libraryRoot`. This poll only reads status — it never
   * writes a review — but the review gate needs the key to verify a human
   * receipt it finds. `null` for a caller with none.
   *
   * Required, not optional, for the reason `makeExecutionService` gives: an
   * optional key is an invitation for one caller to keep quietly passing
   * `undefined` while every other one threads the resolved key. The review
   * gate verifies human receipts with it, so the caller that forgot would
   * report every operator approval as unverifiable — awaiting review
   * forever — and nobody would notice until an operator asked why.
   */
  operatorKey: string | null;
  /** How a unit's status is read; the execution service's by default. Given by tests that hold a reading. */
  readStatus?: (ref: EpisodeRef, pipeline: string) => ReturnType<ExecutionService["status"]>;
  /** How a unit's review records are read; its journal's by default (#209). */
  readReviews?: (ref: EpisodeRef) => Promise<UnitReviewRecord[]>;
}

/**
 * The half of `StageStatusReport` this class compares between polls.
 *
 * `stageId`, not `id`: it is what the report carries, and a local interface
 * that renamed it was what let the mismatch above typecheck.
 */
interface StageState {
  stageId: string;
  state: string;
  lease: { state: "none" | "live" | "expired"; holder?: string; expiresAt?: string };
  /** The take it stands on, null when none: a choice of take moves no state, and is compared too (#244). */
  take: { attemptNumber: number; origin: "human" | "agent" | "policy"; locked: boolean } | null;
  /** Where the review of a stage that follows its files stands (ADR-0099); null on any other. */
  review: StageReviewReport | null;
}

/** The reviews that hold no longer: said when a stage's comes to be one. */
const FALLEN = new Set<string>(["changed", "invalid"]);

/** The longest a timer can wait: setTimeout's limit, about 24 days. A claim that long is read again then, and timed anew. */
const LONGEST_WAIT_MS = 2 ** 31 - 1;

/** How long after a claim's expiry its unit is read again: the runtime compares with its own clock. */
const AFTER_EXPIRY_MS = 50;

/** A unit's reading in progress: what it was asked as, and the one asked while it runs. */
interface ReadingSlot {
  current: { pipeline?: string; quiet: boolean };
  again: { pipeline?: string; quiet: boolean } | null;
  done: Promise<void>;
}

export class EventPublisher {
  private bus: EventBus;
  private pollMs: number;
  private libraryRoot: string;
  private operatorKey: string | null;
  private readStatus: NonNullable<EventPublisherOptions["readStatus"]>;
  private knownStages = new Map<string, StageState[]>();
  private readReviews: NonNullable<EventPublisherOptions["readReviews"]>;
  /** By unit: the review records its journal held at the last reading, each by what it says (#209). */
  private knownReviews = new Map<string, string[]>();
  private watched = new Map<string, { ref: EpisodeRef; pipeline?: string; touched: number }>();
  private interval: ReturnType<typeof setInterval> | null = null;
  /** Whether `prime` was called: from then on, a unit read for the first time outside priming says its stages. */
  private priming = false;
  /** By unit: the reading in progress, and whether another was asked while it ran (one at a time, coalesced). */
  private reading = new Map<string, ReadingSlot>();
  /** By unit: the timer that reads it again when its earliest live claim runs out. */
  private expiries = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  private stopped = false;

  constructor(options: EventPublisherOptions) {
    this.bus = options.bus;
    this.pollMs = options.pollMs ?? 10_000;
    this.libraryRoot = options.libraryRoot;
    this.operatorKey = options.operatorKey;
    this.readStatus = options.readStatus
      ?? ((ref, pipeline) => makeExecutionService(() => {}, this.libraryRoot, this.operatorKey).status(ref, pipeline));
    this.readReviews = options.readReviews ?? ((ref) => readReviewRecords(this.libraryRoot, ref, peopleOf(this.libraryRoot, ref.channel, { key: this.operatorKey })));
  }

  /** Start polling and watch for events. */
  start(_watcher: WorkspaceWatcher): void {
    // The watcher already publishes workspace events to the bus directly.
    // We just need to poll for pipeline state changes, of the episodes some
    // caller has asked about (pollForEpisode): the gateway knows no episode
    // of its own.
    this.interval = setInterval(() => {
      this.pollWatched().catch(() => { /* silent */ });
    }, this.pollMs);
  }

  /** Stop polling. */
  stop(): void {
    this.stopped = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    for (const { timer } of this.expiries.values()) clearTimeout(timer);
    this.expiries.clear();
  }

  /**
   * Read each unit once, publishing nothing: what its first change is
   * compared to. The units not given here are new to the gateway when they
   * are first read, and that reading says their stages.
   */
  async prime(units: EpisodeRef[], pipelineOf?: (ref: EpisodeRef) => Promise<string | undefined>): Promise<void> {
    this.priming = true;
    for (const ref of units) {
      if (this.stopped) return;
      const pipeline = pipelineOf ? await pipelineOf(ref).catch(() => undefined) : undefined;
      // Quiet: a unit no reading has kept yet is kept as it is now. A unit
      // read in the meantime (a change came first) is compared as usual, and
      // one whose reading fails stays unread, so its next reading says it.
      await this.pollStatus(ref, pipeline, true);
    }
  }

  /** Poll one episode's status and emit stage events; the interval polls it for a while from then on. */
  async pollForEpisode(ref: EpisodeRef, pipeline?: string): Promise<void> {
    this.watched.set(`${ref.channel}/${ref.series}/${ref.episode}`, { ref, pipeline, touched: Date.now() });
    await this.pollStatus(ref, pipeline);
  }

  /** The units the interval still polls. */
  get watching(): string[] {
    return [...this.watched.keys()];
  }

  private async pollWatched(): Promise<void> {
    const idle = Date.now() - WATCH_FOR_MS;
    for (const [key, { ref, pipeline, touched }] of [...this.watched]) {
      // A unit nobody has written to for a while is left until its journal changes again.
      // What was read of it is kept, so that change is compared with it.
      if (touched < idle) this.watched.delete(key);
      else await this.pollStatus(ref, pipeline);
    }
  }

  /**
   * Read a unit and say what moved. One reading of a unit at a time: a
   * reading asked while one runs is run once after it, whatever number were
   * asked, and every caller is answered when that one is done. Two readings
   * side by side could say one transition twice, or keep the older reading.
   * `quiet` is priming's: it is kept only when every reading asked was quiet.
   */
  private pollStatus(target: EpisodeRef, pipeline?: string, quiet = false): Promise<void> {
    const key = `${target.channel}/${target.series}/${target.episode}`;
    const running = this.reading.get(key);
    if (running) {
      // A change asked about during priming's first reading may be in what
      // that reading reads: it is not kept in silence then.
      if (!quiet) running.current.quiet = false;
      running.again = { pipeline: pipeline ?? running.again?.pipeline, quiet: (running.again?.quiet ?? true) && quiet };
      return running.done;
    }
    const slot: ReadingSlot = { current: { pipeline, quiet }, again: null, done: Promise.resolve() };
    slot.done = (async () => {
      for (;;) {
        await this.readOnce(target, slot.current);
        if (!slot.again) break;
        slot.current = slot.again;
        slot.again = null;
      }
      this.reading.delete(key);
    })();
    this.reading.set(key, slot);
    return slot.done;
  }

  /** One reading; `asked.quiet` is looked at once the status is read, as a poll may clear it meanwhile. */
  private async readOnce(target: EpisodeRef, asked: { pipeline?: string; quiet: boolean }): Promise<void> {
    const pipeline = asked.pipeline;
    try {
      const result = await this.readStatus(target, pipeline ?? DEFAULT_PIPELINE);
      if (!result.ok) return;

      const stages: StageState[] = result.value.stages.map((s) => ({
        stageId: s.stageId,
        state: s.state,
        lease: s.lease,
        take: s.take ?? null,
        review: s.review ?? null,
      }));
      const key = `${target.channel}/${target.series}/${target.episode}`;
      const previous = this.knownStages.get(key);
      // Nothing read of it before: once the gateway has begun priming, a unit
      // read for the first time outside priming says its stages (a unit made
      // since the start, or one changed before priming reached it: saying
      // too much beats saying nothing). Priming's own first reading, and any
      // before `prime`, says nothing.
      const announce = previous !== undefined || (this.priming && !asked.quiet);

      if (announce) {
        // Detect transitions
        for (const s of stages) {
          const prev = previous?.find((p) => p.stageId === s.stageId);
          // A claim that was live and ran out, said on its own (#236).
          if (prev?.lease.state === "live" && s.lease.state === "expired") {
            this.bus.publish(createEvent("pipeline", "stage.claim-lapsed", {
              unit: key,
              stageId: s.stageId,
              ...(s.lease.holder ? { holder: s.lease.holder } : {}),
              ...(s.lease.expiresAt ? { expiresAt: s.lease.expiresAt } : {}),
              newState: s.state,
              episode: target.episode,
            }, target.episode));
          }
          if (!prev || prev.state !== s.state) {
            const eventType = s.state === "completed"
              ? "stage.completed"
              : s.state === "failed"
              ? "stage.failed"
              : s.state === "running"
              ? "stage.started"
              : "stage.changed";

            // `episode` (and the envelope's episodeSlug) is the unit's last
            // position alone, `_` for every film: `unit` says whose stage it is (#208).
            this.bus.publish(createEvent("pipeline", eventType, {
              unit: key,
              stageId: s.stageId,
              previousState: prev?.state ?? "unknown",
              newState: s.state,
              episode: target.episode,
              timestamp: new Date().toISOString(),
            }, target.episode));
          }
          // A decision that no longer holds (ADR-0099): the files it was
          // made on changed under it, which writes nothing in the journal.
          if (s.review && FALLEN.has(s.review.state) && prev?.review?.state !== s.review.state) {
            this.bus.publish(createEvent("pipeline", "review.invalidated", {
              unit: key,
              stageId: s.stageId,
              code: s.review.state,
              ...(s.review.decision ? { decision: s.review.decision } : {}),
              ...(s.review.at ? { at: s.review.at } : {}),
              reason: `"${s.stageId}" ${s.review.reason ?? "has a decision that does not hold"}`,
              episode: target.episode,
            }, target.episode));
          }
          // Another take chosen, by a person, the agent or a completion that
          // selected itself: said whether or not the state moved (#244).
          if (prev && s.take && s.take.attemptNumber !== prev.take?.attemptNumber) {
            this.bus.publish(createEvent("pipeline", "stage.take-selected", {
              unit: key,
              stageId: s.stageId,
              attempt: s.take.attemptNumber,
              previousAttempt: prev.take?.attemptNumber ?? null,
              origin: s.take.origin,
              locked: s.take.locked,
              episode: target.episode,
            }, target.episode));
          }
        }
      }

      this.knownStages.set(key, stages);
      this.timeExpiry(key, target, pipeline, stages);
      await this.sayReviews(key, target, announce);
    } catch { /* the episode could not be read */ }
  }

  /**
   * Say the review records added since the unit's last reading (#209). The
   * journal is only appended to, but for one that took the place of another
   * that a person set aside (ADR-0142): it begins with some of the other's, and
   * those after the last of them are new. One that holds none of what was read is
   * another file (restored, rewritten), and is kept as it is, unsaid. A
   * unit read for the first time says the last record of each stage when its
   * stages are said, and nothing when they are not.
   */
  private async sayReviews(key: string, target: EpisodeRef, announce: boolean): Promise<void> {
    let records: UnitReviewRecord[];
    try {
      records = await this.readReviews(target);
    } catch {
      return; // unread: the next reading compares with what was read before.
    }
    const known = this.knownReviews.get(key);
    const now = records.map(({ stageId, decision, at, origin }) => `${at} ${decision} ${origin} ${stageId}`);
    this.knownReviews.set(key, now);
    if (!announce) return;
    let added: UnitReviewRecord[];
    if (known === undefined) {
      const last = new Map<string, UnitReviewRecord>();
      for (const record of records) last.set(record.stageId, record);
      added = records.filter((record) => last.get(record.stageId) === record);
    } else {
      const isLonger = known.every((one, i) => now[i] === one);
      const read = new Set(isLonger ? [] : known);
      const last = isLonger ? known.length - 1 : now.map((one) => read.has(one)).lastIndexOf(true);
      added = isLonger || last >= 0 ? records.slice(last + 1) : [];
    }
    for (const record of added) {
      const common = { unit: key, stageId: record.stageId };
      const said = { at: record.at, origin: record.origin, ...(record.note !== undefined ? { note: record.note } : {}), episode: target.episode };
      if (record.decision === "requested") {
        this.bus.publish(createEvent("pipeline", "review.requested", { ...common, ...said }, target.episode));
      } else {
        this.bus.publish(createEvent("pipeline", "review.answered", { ...common, decision: record.decision, ...said, ...(record.who ? { who: record.who } : {}) }, target.episode));
      }
    }
  }

  /** Read the unit again when its earliest live claim runs out; forget the timer when it has none. */
  private timeExpiry(key: string, target: EpisodeRef, pipeline: string | undefined, stages: StageState[]): void {
    const expiries = stages
      .filter((s) => s.lease.state === "live" && s.lease.expiresAt)
      .map((s) => Date.parse(s.lease.expiresAt!))
      .filter((at) => Number.isFinite(at));
    const at = expiries.length > 0 ? Math.min(...expiries) : null;
    const timed = this.expiries.get(key);
    if (timed && timed.at === at) return;
    if (timed) clearTimeout(timed.timer);
    this.expiries.delete(key);
    if (at === null || this.stopped) return;
    const wait = Math.min(LONGEST_WAIT_MS, Math.max(0, at - Date.now()) + AFTER_EXPIRY_MS);
    const timer = setTimeout(() => {
      if (this.expiries.get(key)?.timer === timer) this.expiries.delete(key);
      this.pollStatus(target, pipeline).catch(() => { /* silent */ });
    }, wait);
    timer.unref?.();
    this.expiries.set(key, { at, timer });
  }
}
