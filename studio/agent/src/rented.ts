// ---------------------------------------------------------------------------
// Every run on a rented machine, through one door (ADR-0060)
// ---------------------------------------------------------------------------
// A rented machine costs money every second it lives. Whatever the job (a
// Blender batch, speech, a render, a workflow on a rented GPU, LivePortrait,
// ACE), a tool runs it with `runRented`, which:
//
//   1. states the estimate (start + the job's fixed overhead + work, from
//      this installation's measured runs, else the tool's conservative
//      assumption) at the machine's cap, and the cap to approve (the estimate
//      with a margin, never less than the start plus RENTED_FLOOR_SECONDS);
//   2. starts nothing without the operator's approval: the call carries
//      `approvedUsd`, the cap the operator approved after being told the
//      estimate and the cap. Without it, or under the estimate, nothing is
//      reserved or started and the tool answers RentedApprovalNeeded's
//      answer (rentedApproval, approvalAnswer). A settings default may
//      choose a rented machine, never approve it;
//   3. reserves the run's ceiling, the approved cap (never more than the
//      budget has left), in the unit's spend ledger, the one
//      pva_budget_status reads (a run tied to no unit: the library's own
//      ledger; a batch of units sharing one machine: each unit its part, by
//      weight), and refuses before anything starts when even the estimate
//      does not fit the budget;
//   4. starts the machine with withRentedMachine (lease, SSH, always deleted,
//      also on an error or Ctrl-C), runs the work, and stops it when the
//      ceiling runs out (maxSeconds: the ceiling at the machine's cap per
//      hour, so the run can never cost more than was approved and reserved);
//   5. settles what it really cost (seconds × the provider's price) with its
//      detail: provider, machine, type, region, seconds, price per hour, job,
//      units, unit, lease;
//   6. records the run's start and per-unit times, for the next estimate.
//
// Ctrl-C deletes the machine (withRentedMachine) and the process exits only
// once the run has settled what the machine lived. A process that ends
// otherwise (the MCP server closing, Pi quitting) calls stopRentedOnExit
// first: every machine it rented is stopped (@av/machines' stopOpenLeases)
// and its run settled, or the lease left is named; from then on no run
// starts.
//
// A machine that could not be shown deleted may still be billing: its
// reservation (each payer's, for a batch) is not settled at the estimate but
// left open (counted against the budget), and the lease keeps where it is
// (`meta.spend`: one, or a batch's payers with their shares), so stopping the
// machine later (the operator's `sergio machines stop`, rented-admin.ts)
// settles its real cost there (stopAndSettle), each payer its share; a payer
// whose ledger cannot be written then is kept in .render/unsettled until it
// is. The lease also names the process that rented it (`meta.process`), so
// the operator's list tells a machine a live run holds from one left.
//
// Nothing about providers, types or prices is written here: they are the
// machines file's, and the measurements are the installation's.
// ---------------------------------------------------------------------------
//
// The door is in six files: this one (runRented, and the types of a run),
// rented-estimates.ts, rented-approval.ts, rented-ledger.ts, rented-records.ts
// and rented-exit.ts. This file re-exports the others, so a tool imports the
// door from here.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  MachineError, rentedMachine, withRentedMachine,
  type Lease, type Machine, type RentedSession, type StopReport, type WithRentedOptions,
} from "@av/machines";
import {
  formatMoney, LIBRARY_LEDGER_REF, RENTED_MACHINE_CAPABILITY, resolveBudgetEnvelope, resolveLibraryBudget, toMicros, withSpend,
  type SpendCall,
} from "@studio/contracts/src/budget.mjs";
import { rentDeps, studioMachines } from "./machines.js";
import { leastCap, RENTED_HOLD_WAIT_SECONDS, rentedCeiling, rentedTimeLimit, requireApproval, termsOf } from "./rented-approval.js";
import { estimateLine, recordSpeed, type RentedEstimate } from "./rented-estimates.js";
import { inFlight, RENTED_LEAVE_WAIT_MS, RENTED_SETTLE_WAIT_MS, rentedClosing, type InFlightRun } from "./rented-exit.js";
import { goneCommand, ledgerRelative, leaseSpends, nothingMade, readUnsettled, stopCommand, thisProcess, type LeaseSpend } from "./rented-ledger.js";
import { LEASES_RELATIVE, readLibraryLeases, UNREAD_WAY_OUT } from "./rented-records.js";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { heard } from "./coded-refusal.js";
import { withStagingTaken } from "./paid-work.js";
import { runActor, runStep } from "./run-context.js";

export * from "./rented-approval.js";
export * from "./rented-estimates.js";
export * from "./rented-exit.js";
export * from "./rented-ledger.js";
export * from "./rented-records.js";

export const IMAGES_RELATIVE = join(".render", "images.json");

/** A unit whose budget pays: an episode, or a film's shot, scene or film. */
export interface RentedUnit {
  channel: string;
  series: string;
  episode: string;
}

/** What the work gets: the rented session, and `ready()` to call once the machine is prepared (for the measurements). */
export interface RentedWork extends RentedSession {
  ready(): void;
}

export interface RentedRun<T> {
  libraryRoot: string;
  /** The rented machine of the machines file. */
  machine: string;
  /** The job type: "blender", "speech", "render", "comfyui", "liveportrait", "ace", … */
  job: string;
  /** How many units of work (frames, seconds of video, songs, close-ups): what the estimate counts. */
  units: number;
  /** What a unit is, for messages. */
  unitName?: string;
  /** Who pays; absent: the library's own ledger. */
  unit?: RentedUnit;
  /**
   * Several units share the machine (a batch of episodes on one start): each
   * reserves and is charged its part of the estimate and of the real cost, by
   * weight (seconds of video, frames). Instead of `unit`.
   */
  split?: { unit: RentedUnit; weight: number }[];
  estimate: RentedEstimate;
  /**
   * The cap in USD the operator approved for this run, after being told the
   * estimate and the cap. Without it, or under the estimate, nothing is
   * reserved or started: RentedApprovalNeeded is thrown. It is the run's
   * ceiling: reserved, and the machine's time limit at its cap per hour.
   */
  approvedUsd?: number;
  /** The role or recipe the machine's prepared image would have (images.json). */
  recipe?: string;
  fingerprint?: string;
  owner?: string;
  /** Aborting it stops the work and deletes the machine; what it lived is still settled. */
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /**
   * Told each reservation's id and the ledger it is in (the unit's name:
   * channel/series/episode, or "library"), once the ceiling is reserved:
   * once per payer, for a batch.
   */
  onReserved?: (reserveId: string, ledger: string) => void;
  /** Told the machine's lease once it answers, before the work starts. */
  onLease?: (lease: Lease) => void;
  work: (session: RentedWork) => Promise<T>;
}

export interface RentedOutcome<T> {
  result: T;
  machine: string;
  provider: string;
  type: string;
  region?: string;
  lease: string;
  seconds: number;
  pricePerHour: number;
  /** Dollars, as the provider charged. */
  cost: number;
  estimate: RentedEstimate;
  /** Seconds until the work called ready(). */
  startSeconds?: number;
  /** Where the cost was recorded. */
  ledger: string;
  /** What the run was allowed to cost (the approved cap, or less when the budget had less left), and so its time limit. */
  ceiling: { usd: number; seconds: number };
}

/** The rent options the tools use; tests replace the provider and SSH through setMachineDeps({ rent }). */
async function rentOptions(libraryRoot: string): Promise<Omit<WithRentedOptions, "onStopped">> {
  return { stateDir: join(libraryRoot, LEASES_RELATIVE), closeIt: goneCommand, ...(await rentDeps()) };
}

/** Throws when something kept of the library's rented machines is there and cannot be read: what runs, or what is owed, is then not known, and no other machine starts on it (ADR-0115). */
export function refuseWhileUnread(libraryRoot: string): void {
  const problems = [...readLibraryLeases(libraryRoot).problems, ...readUnsettled(libraryRoot).problems];
  if (problems.length > 0) throw new MachineError("bad-record", `no rented machine starts while a record of one cannot be read: ${problems.join("; ")}. ${UNREAD_WAY_OUT}. Nothing was reserved or started`);
}

/** Throws when the machine, as the file is now, is not the one the estimate was made of. */
export function holdToEstimate(machine: Machine, estimate: RentedEstimate): void {
  if (estimate.terms === undefined || estimate.terms === termsOf(machine)) return;
  throw new MachineError("price-changed", `${machine.name} changed since its cost was worked out: at up to $${estimate.pricePerHour}/h then, and $${machine.provision!.maxPerHour}/h in the machines file now. Nothing was reserved or started: ask again`);
}

/** The lease that names a reservation, for a message: none when it cannot be told. */
export const leaseOf = (libraryRoot: string, reserveId: string | undefined): Lease | undefined =>
  readLibraryLeases(libraryRoot).found.find((lease) => leaseSpends(lease).some((spend) => spend.reserveId === reserveId));

/**
 * Runs `work` on the rented machine, its ceiling reserved before and its real
 * cost settled after in the unit's ledger (or the library's). Throws
 * `RentedApprovalNeeded` before anything is reserved when the call carries no
 * approved cap (or one under the estimate), and `SpendRefused` before anything
 * starts when the estimate does not fit the budget.
 */
export async function runRented<T>(run: RentedRun<T>): Promise<RentedOutcome<T>> {
  rentedMachine(studioMachines(run.libraryRoot), run.machine);
  refuseWhileUnread(run.libraryRoot);
  requireApproval(run.libraryRoot, [run.estimate], run.approvedUsd);
  // A place to work in each unit it is for, proven, before a machine is started or anything reserved (paid-work.ts).
  const units = run.split?.filter((s) => s.weight > 0).map((s) => s.unit) ?? (run.unit ? [run.unit] : []);
  const dirs = units.map((unit) => episodePath(run.libraryRoot, unit.channel, unit.series, unit.episode));
  return withStagingTaken(dirs, () => heard(() => inFlight(run.machine, (entry) => runApproved(run, run.approvedUsd!, entry))));
}

async function runApproved<T>(run: RentedRun<T>, approvedUsd: number, entry: InFlightRun): Promise<RentedOutcome<T>> {
  const machines = studioMachines(run.libraryRoot);
  const machine = rentedMachine(machines, run.machine);
  holdToEstimate(machine, run.estimate);
  const provider = machine.provision!.provider;
  const nameOf = (u: RentedUnit) => `${u.channel}/${u.series}/${u.episode}`;
  // Who pays, and how much of it: one unit (or the library), or a batch's units by weight.
  const split = (run.split ?? []).filter((s) => s.weight > 0);
  const totalWeight = split.reduce((n, s) => n + s.weight, 0);
  const payers = split.length > 0
    ? await Promise.all(split.map(async (s) => ({ ...(await resolveBudgetEnvelope(run.libraryRoot, s.unit, (t) => loadYaml(t))), ref: s.unit, unitName: nameOf(s.unit), share: s.weight / totalWeight })))
    : [run.unit
      ? { ...(await resolveBudgetEnvelope(run.libraryRoot, run.unit, (t) => loadYaml(t))), ref: run.unit, unitName: nameOf(run.unit), share: 1 }
      : { ...(await resolveLibraryBudget(run.libraryRoot, (t) => loadYaml(t))), ref: LIBRARY_LEDGER_REF, unitName: "library", share: 1 }];
  const shared = payers.length > 1;
  const unitName = shared ? payers.map((p) => p.unitName).join(", ") : payers[0]!.unitName;
  // The run's ceiling: the approved cap, within what the budget has left. Reserved, and its time limit at the machine's cap.
  const ceiling = await rentedCeiling(run.libraryRoot, payers, leastCap(run.estimate), approvedUsd);
  const limitSeconds = rentedTimeLimit(run.estimate, ceiling.usd);
  run.onLog?.(`estimate: ${estimateLine(run.estimate, run.unitName)}${shared ? `; shared by ${payers.length} units by ${run.unitName ?? "units"}` : ""}`);
  const ceilingSaid = formatMoney(toMicros(ceiling.usd), "USD");
  run.onLog?.(`approved: $${approvedUsd}${ceiling.budgetBound ? `, of which the budget has ${ceilingSaid} left` : ""}; ` +
    `${ceilingSaid} reserved, and ${run.machine} is stopped after ${limitSeconds} s if not done`);

  // cancelled before anything was reserved: nothing to start, nothing to settle
  run.signal?.throwIfAborted();
  const options = await rentOptions(run.libraryRoot);
  const clock = options.now ?? Date.now;
  let stopped: (StopReport & { lease: Lease }) | null = null;
  /** The lease as soon as the provider made the machine, before it answers: a start that fails after it was billed from then. */
  let created: Lease | null = null;
  let readyAt: number | null = null;
  const settleDetail = (lease: Lease, report: StopReport, extra: Record<string, unknown> = {}) => ({
    type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(report.seconds * 10) / 10,
    pricePerHour: lease.pricePerHour, cost: report.cost, lease: lease.id,
    ...(lease.image ? { image: lease.image.source } : {}),
    ...(readyAt !== null ? { startSeconds: Math.round((readyAt - Date.parse(lease.started)) / 100) / 10 } : {}),
    ...extra,
  });

  type Done = { result: T } & StopReport & { lease: Lease };
  type Outcome = { ok: true; done: Done } | { ok: false; error: unknown; report: StopReport & { lease: Lease } };
  /** The whole machine's run: what it gave, what it cost in dollars, its settle detail. */
  type Whole = { value: Outcome; usd: number; providerRequestId: string; detail: Record<string, unknown> };
  const onLedgerError = (e: Error) => console.warn(`spend ledger: ${e.message}`);
  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

  // One reservation per payer, nested: each refuses before anything starts when its part does not fit.
  const nest = async (i: number, spends: SpendCall[]): Promise<Whole> => {
    if (i === payers.length) return perform(spends);
    const p = payers[i]!;
    return withSpend<Whole>(p.ledgerDir, {
      root: run.libraryRoot,
      episode: p.ref, actor: runActor(), correlationId: runStep(), capability: RENTED_MACHINE_CAPABILITY, provider, profile: run.machine,
      purpose: `${run.job} ×${run.units} ${run.unitName ?? "units"} on ${run.machine}${shared ? ` (${Math.round(p.share * 100)}% of a batch of ${payers.length})` : ""}`,
      estimate: { currency: "USD", micros: toMicros(ceiling.usd * p.share) }, priced: true, envelope: p.envelope,
      detail: {
        kind: "rented-machine", provider, machine: run.machine, job: run.job, units: run.units, ...(run.unitName ? { unitName: run.unitName } : {}),
        unit: p.unitName, estimateSeconds: Math.round(run.estimate.seconds), estimateUsd: round6(run.estimate.usd * p.share), maxPerHour: run.estimate.pricePerHour, estimateBasis: run.estimate.basis,
        approvedUsd, ceilingUsd: round6(ceiling.usd), limitSeconds,
        ...(shared ? { share: round6(p.share), batch: payers.map((q) => q.unitName) } : {}),
      },
    }, async (spend) => {
      const whole = await nest(i + 1, [...spends, spend]);
      return {
        value: whole, cost: { currency: "USD", micros: toMicros(whole.usd * p.share) }, providerRequestId: whole.providerRequestId,
        detail: shared ? { ...whole.detail, share: round6(p.share), batchCost: whole.usd, batch: payers.map((q) => q.unitName) } : whole.detail,
      };
    }, { onLedgerError });
  };

  // On a signal nobody else listens to, withRentedMachine exits the process once the machine is deleted:
  // not before this run has settled what it lived. A second exit (a second signal) is at once.
  const exitNow = options.exit ?? ((code: number) => process.exit(code));
  let pendingExit: { code: number; timer: NodeJS.Timeout } | null = null;
  let exited = false;
  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    if (pendingExit) clearTimeout(pendingExit.timer);
    exitNow(code);
  };
  const exitAfterSettling = (code: number) => {
    if (pendingExit) return exitOnce(code);
    // the machine shown gone: settling is a local write; else it may still be deleting, and the reservation stays open
    pendingExit = { code, timer: setTimeout(() => exitOnce(code), stopped ? RENTED_SETTLE_WAIT_MS : RENTED_LEAVE_WAIT_MS) };
  };

  const perform = async (spends: SpendCall[]): Promise<Whole> => {
    // the process began closing while this run reserved: released, nothing started
    const closing = rentedClosing();
    if (closing) throw new MachineError("interrupted", `${closing}: no rented machine starts now (${run.machine} was not started)`);
    for (const s of spends) s.sending();
    entry.reserved = spends.map((s, i) => `${payers[i]!.unitName} ${s.reserveId}`);
    spends.forEach((s, i) => run.onReserved?.(s.reserveId, payers[i]!.unitName));
    // Kept in the lease: whoever stops a machine left running settles its real cost there, each payer its share.
    const paidBy: LeaseSpend[] = spends.map((s, i) => ({
      ledger: ledgerRelative(run.libraryRoot, payers[i]!.ledgerDir), episode: { ...payers[i]!.ref }, reserveId: s.reserveId, unit: payers[i]!.unitName,
      ...(shared ? { share: round6(payers[i]!.share) } : {}),
    }));
    try {
      const done = await withRentedMachine(machines, run.machine, (session) => {
        entry.lease = session.lease;
        run.onLease?.(session.lease);
        return run.work({ ...session, ready: () => void (readyAt ??= clock()) });
      }, {
        ...options,
        // The provider's own progress (types tried, the pod waiting for its address) goes to the tool's log.
        ...(run.onLog ? { deps: { ...(options.deps ?? {}), log: options.deps?.log ?? run.onLog } } : {}),
        ...(run.owner ? { owner: run.owner } : {}),
        ...(run.signal ? { signal: run.signal } : {}),
        maxSeconds: limitSeconds,
        holdWaitSeconds: RENTED_HOLD_WAIT_SECONDS,
        meta: { spend: shared ? paidBy : paidBy[0], process: thisProcess() },
        images: { file: join(run.libraryRoot, IMAGES_RELATIVE), recipe: run.recipe ?? run.job, ...(run.fingerprint ? { fingerprint: run.fingerprint } : {}) },
        onStopped: (report) => void (stopped = report),
        onLease: (lease) => {
          created = lease;
          entry.lease = lease;
        },
        exit: exitAfterSettling,
      });
      return { value: { ok: true as const, done }, usd: done.cost, providerRequestId: done.lease.id, detail: settleDetail(done.lease, done, { ok: true }) };
    } catch (e) {
      // A start that failed after the provider made the machine: startRented deleted it itself (onStopped never ran);
      // it billed at most from its lease's start to now.
      const made = created as Lease | null;
      const lived = made && !(e instanceof MachineError && e.code === "lease-left")
        ? { lease: made, seconds: Math.max(0, (clock() - Date.parse(made.started)) / 1000), cost: (Math.max(0, (clock() - Date.parse(made.started)) / 1000) * made.pricePerHour) / 3600 }
        : null;
      const left = (stopped as (StopReport & { lease: Lease }) | null) ?? lived;
      if (!left) {
        // Never created, nothing billed: released. A time limit or a signal waits for a create in flight, so with
        // no lease written nothing was made.
        if (nothingMade(e, made !== null)) for (const s of spends) s.refused();
        // Created and not shown gone: it may still be billing. Every payer's reservation stays open, the lease names them.
        else if (e instanceof MachineError && e.code === "lease-left") {
          for (const s of spends) s.keepOpen();
          const lease = leaseOf(run.libraryRoot, spends[0]?.reserveId);
          e.message = `${e.message}. The machine may still be running: its reservation of ${formatMoney(toMicros(ceiling.usd), "USD")} stays open in the ${unitName} ledger${shared ? "s by share" : ""} ` +
            `until it is stopped: ask the operator to run ${stopCommand(lease?.id)}, which settles what it really cost`;
        }
        // Else its fate is unknown (a create whose answer was lost): settled at the reservation.
        throw e;
      }
      return {
        value: { ok: false as const, error: e, report: left }, usd: left.cost, providerRequestId: left.lease.id,
        detail: settleDetail(left.lease, left, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : String(e) }),
      };
    }
  };

  let outcome: Outcome;
  try {
    outcome = (await nest(0, [])).value;
  } finally {
    // settled (or left open, said): the process may exit now, as the signal asked
    if (pendingExit) exitOnce((pendingExit as { code: number }).code);
  }

  if (!outcome.ok) {
    const e = outcome.error;
    const cut = e instanceof MachineError && e.code === "time-limit";
    if (cut && run.units > 0) {
      // A run its limit cut teaches the next estimate that its work took more than it was given: a floor, so the
      // next cap (a quarter more) gives it longer, never the same limit again.
      const lease = outcome.report.lease;
      const ready = readyAt as number | null;
      const startSeconds = ready !== null ? (ready - Date.parse(lease.started)) / 1000 : outcome.report.seconds;
      const workSeconds = ready !== null ? Math.max(0, outcome.report.seconds - startSeconds - run.estimate.overheadSeconds) : run.estimate.workSeconds;
      try {
        recordSpeed(
          run.libraryRoot, run.machine, run.job,
          { startSeconds, secondsPerUnit: Math.max(workSeconds, run.estimate.workSeconds) / run.units, ...(lease.image ? { image: lease.image.source } : {}), atLeast: true },
          { provider, type: lease.type },
        );
      } catch (err) {
        console.warn(`rented speeds: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const limit = cut ? `it ran past what its ceiling of ${ceilingSaid} buys (${limitSeconds} s): ` : "";
    const said = `${limit}${run.machine} was deleted after ${Math.round(outcome.report.seconds)} s; it cost ${formatMoney(toMicros(outcome.report.cost), "USD")}, recorded in the ${unitName} ledger${shared ? "s by share" : ""}`;
    if (e instanceof Error) {
      e.message = `${e.message} (${said})`;
      throw e;
    }
    throw new Error(`${String(e)} (${said})`);
  }
  const { done } = outcome;
  const ready = readyAt as number | null;
  if (ready !== null && run.units > 0) {
    const startSeconds = (ready - Date.parse(done.lease.started)) / 1000;
    // the job's stated overhead is not a unit's: a run of 1 frame and one of 48 pay it once each
    const workSeconds = Math.max(0, done.seconds - startSeconds - run.estimate.overheadSeconds);
    try {
      recordSpeed(
        run.libraryRoot, run.machine, run.job,
        { startSeconds, secondsPerUnit: workSeconds / run.units, ...(done.lease.image ? { image: done.lease.image.source } : {}) },
        { provider, type: done.lease.type },
      );
    } catch (e) {
      console.warn(`rented speeds: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    result: done.result, machine: run.machine, provider, type: done.lease.type, ...(done.lease.region ? { region: done.lease.region } : {}),
    lease: done.lease.id, seconds: done.seconds, pricePerHour: done.lease.pricePerHour, cost: done.cost, estimate: run.estimate,
    ...(ready !== null ? { startSeconds: (ready - Date.parse(done.lease.started)) / 1000 } : {}),
    ledger: unitName, ceiling: { usd: ceiling.usd, seconds: limitSeconds },
  };
}
