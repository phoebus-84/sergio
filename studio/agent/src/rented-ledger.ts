// ---------------------------------------------------------------------------
// What a lease owes its ledgers, and settling it after the run (ADR-0060)
// ---------------------------------------------------------------------------
// A rented run keeps in its machine's lease who pays (`meta.spend`) and which
// process rented it (`meta.process`). A machine that could not be shown
// deleted is settled here when it is stopped later (stopAndSettle), each
// payer at its share; a payer whose ledger cannot be written then is kept in
// .render/unsettled until it is (settleUnsettled).
//
// What those files say is held to the reservation in the journal (ADR-0115):
// it is one made for that machine, or it is not closed; the share is the
// reservation's; the price is one the reservation allows, or the most it does;
// the time is no longer than since it was made; and the cost is worked out
// here from the two, never read.
// ---------------------------------------------------------------------------

import { rmSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { MachineError, shellQuote, type Lease, type StopReport } from "@av/machines";
import { readBudget, RENTED_MACHINE_CAPABILITY, settleSpend, toMicros, type BudgetState, type EpisodeRef, type OpenReservation } from "@studio/contracts/src/budget.mjs";
import { machineDeps } from "./machines.js";
import { readRecords, recordAt, UNSETTLED_RELATIVE, writeRecord, type Records } from "./rented-records.js";
import { runActor, runStep } from "./run-context.js";

/** Where a lease's run is paid: the ledger (relative to the library), the unit and the open reservation. */
export interface LeaseSpend {
  ledger: string;
  episode: EpisodeRef;
  reserveId: string;
  /** The unit, for messages: channel/series/episode, or "library". */
  unit: string;
  /** Its part of the machine's cost, when several units shared the machine (a batch); absent: all of it. */
  share?: number;
}

/**
 * How a machine left running is stopped (and its reservation settled): the
 * operator's command (studio/agent/cli/machines.ts). The agent cannot run
 * it: its messages ask the operator to.
 */
export const RENTED_STOP_HINT = "sergio machines stop";

/** The stop command for one lease, quoted as a message names it; without an id, `<lease>`. */
export const stopCommand = (id?: string): string => `\`${RENTED_STOP_HINT} ${id ?? "<lease>"}\``;

/** Which process rented a machine, kept in its lease (`meta.process`): a lease whose process has ended is left. */
export interface LeaseProcess {
  pid: number;
  host: string;
}

/** This process, as a lease it writes names it. */
export const thisProcess = (): LeaseProcess => ({ pid: process.pid, host: hostname() });

/** A ledger's folder as a lease keeps it: relative to the library, with forward slashes. */
export function ledgerRelative(libraryRoot: string, ledgerDir: string): string {
  return relative(libraryRoot, ledgerDir).split(sep).join("/");
}

function readLeaseSpend(spend: Partial<LeaseSpend> | undefined): LeaseSpend | null {
  if (!spend || typeof spend.ledger !== "string" || typeof spend.reserveId !== "string" || !spend.episode || typeof spend.episode !== "object") return null;
  const { channel, series, episode } = spend.episode as Partial<EpisodeRef>;
  if (typeof channel !== "string" || typeof series !== "string" || typeof episode !== "string") return null;
  return {
    ledger: spend.ledger, episode: { channel, series, episode }, reserveId: spend.reserveId, unit: typeof spend.unit === "string" ? spend.unit : `${channel}/${series}/${episode}`,
    ...(typeof spend.share === "number" && spend.share > 0 && spend.share <= 1 ? { share: spend.share } : {}),
  };
}

/** Every reservation a lease's run is paid from (meta.spend: one, or a batch's payers each with its share). */
export function leaseSpends(lease: Lease): LeaseSpend[] {
  const spend = (lease.meta as { spend?: Partial<LeaseSpend> | Partial<LeaseSpend>[] } | undefined)?.spend;
  const list = Array.isArray(spend) ? spend.map(readLeaseSpend) : [readLeaseSpend(spend)];
  return list.every((x): x is LeaseSpend => x !== null) ? list : [];
}

/** The reservation a lease's run is paid from, when the lease names one only (meta.spend). */
export function leaseSpend(lease: Lease): LeaseSpend | null {
  const spends = leaseSpends(lease);
  return spends.length === 1 ? spends[0]! : null;
}

export interface LeftoverSettlement {
  /** True when the open reservation (every one, for a batch) now holds the machine's real cost. */
  settled: boolean;
  /** The ledger it is in: channel/series/episode, or "library"; a batch's, joined. */
  ledger?: string;
  reserveId?: string;
  /** Why nothing was settled. */
  reason?: string;
  /** Not settled for a reason that may pass (the ledger locked or not writable): worth trying again. */
  retry?: boolean;
  /** A batch's payers, each settled at its share. */
  parts?: LeftoverSettlement[];
  /** What of the lease the reservation did not allow, and what was taken instead. */
  note?: string;
  /** The whole machine's cost it was settled at, in dollars. */
  cost?: number;
  /** Not settled now because its reservation was settled earlier for this very machine: `cost` is what is counted for it. */
  before?: true;
  /** Not settled because nothing says what it cost: an amount the operator says would do. */
  unpriced?: true;
}

/** How long a clock may differ, or a start take to be written down: what a machine may have lived before its reservation. */
const SLACK_SECONDS = 60;

/** What a machine lived and cost, of what its lease and its stop say, by what the reservation that pays for it allows. */
function heldTo(reservation: OpenReservation, lease: Lease, report: StopReport): { seconds: number; pricePerHour: number; cost: number; notes: string[] } | null {
  const notes: string[] = [];
  const most = Number(reservation.detail?.maxPerHour);
  const said = lease.pricePerHour as unknown;
  const isPrice = typeof said === "number" && Number.isFinite(said) && said > 0;
  if (!(most > 0) && !isPrice) return null;
  let pricePerHour = said as number;
  if (most > 0 && !(isPrice && said <= most * (1 + 1e-9))) {
    pricePerHour = most;
    notes.push(`its lease says a price of ${JSON.stringify(said) ?? "none"} an hour, which its reservation does not allow: taken at the reservation's cap, $${most}/h`);
  }
  // By this machine's clock; one set back since the reservation says nothing of how long ago it was.
  const since = ((machineDeps().rent?.now ?? Date.now)() - Date.parse(reservation.at)) / 1000;
  const longest = since >= 0 ? since + SLACK_SECONDS : Infinity;
  let seconds = report.seconds as unknown as number;
  if (!(typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 && seconds <= longest)) {
    if (longest === Infinity) return null;
    seconds = longest;
    notes.push(`its lease does not say when it started, or says a time before its reservation: taken since the reservation, ${Math.round(longest)} s`);
  }
  return { seconds, pricePerHour, cost: (seconds * pricePerHour) / 3600, notes };
}

/**
 * What one payer of a lease is settled at, or why it is not: what the lease
 * says, held to its reservation (heldTo), or what the operator says was
 * billed; `worked` is then what the first comes to, where it can be worked out.
 */
type Due =
  | { reason: string; retry?: true; before?: true; cost?: number; unpriced?: true }
  | { ledgerDir: string; reservation: OpenReservation | undefined; seconds: number; pricePerHour: number; cost: number; share: number; note?: string; worked?: number };

/** The operator's own word on a machine they saw gone (`sergio machines gone`, theirs alone): what they say was `billed`, in dollars, if they say it. */
export interface OperatorWord {
  billed?: number;
  /** That it is gone is their word too: its provider was not asked, or did not say. */
  gone?: true;
}

/**
 * How a reservation that is not open ended, as a lease that names it reads it:
 * settled for that lease's own machine (its settlement names the lease, or
 * none, as a run's whose cost could not be told, settled at what was
 * reserved), so what the machine cost is counted; or released, or settled for
 * another machine, so nothing says that it is.
 */
function closedFor(budget: BudgetState, spend: LeaseSpend, lease: Lease): Due | null {
  const run = budget.rentedMachines.find((r) => r.reserveId === spend.reserveId);
  if (!run) return null;
  const named = `reservation ${spend.reserveId}`;
  if (run.status === "released" || !run.cost) return { reason: `${named} was released: nothing is counted for it` };
  if ((run.detail.lease ?? lease.id) === lease.id && run.provider === lease.provider && run.detail.machine === lease.machine) {
    const usd = run.cost.micros / 1e6;
    return { reason: `${named} was settled earlier for this machine, at $${usd}`, before: true, cost: usd / (typeof run.detail.share === "number" ? run.detail.share : 1) };
  }
  return { reason: `${named} was settled for ${String(run.detail.lease ?? run.detail.machine)}, not for this machine` };
}

async function dueOf(libraryRoot: string, spend: LeaseSpend, lease: Lease, report: StopReport, word?: OperatorWord): Promise<Due> {
  const ledgerDir = resolve(libraryRoot, spend.ledger);
  const inside = relative(resolve(libraryRoot), ledgerDir);
  if (inside.startsWith("..") || isAbsolute(inside)) return { reason: `the lease's ledger ${spend.ledger} is outside the library` };
  let budget: BudgetState;
  try {
    budget = await readBudget(ledgerDir, { root: libraryRoot });
  } catch (e) {
    return { reason: `its ledger cannot be read (${e instanceof Error ? e.message : String(e)})`, retry: true };
  }
  const reservation = budget.open.find((r) => r.reserveId === spend.reserveId);
  if (reservation && !(reservation.capability === RENTED_MACHINE_CAPABILITY && reservation.provider === lease.provider && reservation.detail?.machine === lease.machine)) {
    return { reason: `reservation ${spend.reserveId} was not made for ${lease.machine} (${lease.provider}): it stays open, and what the machine cost is not recorded` };
  }
  const closed = reservation ? null : closedFor(budget, spend, lease);
  if (closed) return closed;
  // Of no machine's run, or not there: settleSpend says so, and records nothing.
  if (!reservation) return { ledgerDir, reservation, seconds: 0, pricePerHour: 0, cost: 0, share: 1 };
  const held = heldTo(reservation, lease, report);
  const share = typeof reservation.detail?.share === "number" ? reservation.detail.share : 1;
  if (word?.billed !== undefined) {
    const worked = held ? toMicros(held.cost) / 1e6 : undefined;
    const said = `counted at $${word.billed}, the operator's word of what was billed; ` +
      (worked !== undefined ? `its price until now comes to $${worked}` : "neither its lease nor its reservation says what it comes to");
    return {
      ledgerDir, reservation, seconds: held?.seconds ?? 0, pricePerHour: held?.pricePerHour ?? 0, cost: word.billed, share,
      note: [...(held?.notes ?? []), said].join("; "), ...(worked !== undefined ? { worked } : {}),
    };
  }
  if (!held) return { reason: "neither its lease nor its reservation says what the machine cost: look it up in the provider's console, and release or settle the reservation by hand", unpriced: true };
  return { ledgerDir, reservation, seconds: held.seconds, pricePerHour: held.pricePerHour, cost: held.cost, share, ...(held.notes.length > 0 ? { note: held.notes.join("; ") } : {}) };
}

/**
 * The first payer of a lease whose share of what the machine cost, as
 * settleLeftover would settle it, is more than what is reserved for it, in
 * dollars; or null.
 */
export async function aboveReserved(libraryRoot: string, lease: Lease, report: StopReport): Promise<{ unit: string; share: number; reserved: number } | null> {
  for (const spend of leaseSpends(lease)) {
    const due = await dueOf(libraryRoot, spend, lease, report);
    if ("reason" in due || !due.reservation) continue;
    const share = due.cost * due.share;
    if (toMicros(share) > due.reservation.estimate.micros) return { unit: spend.unit, share, reserved: due.reservation.estimate.micros / 1e6 };
  }
  return null;
}

/**
 * Ledger refusals after which the cost is still owed to the ledger: it was
 * held by another writer, could not be written, or cannot be read until a
 * person mends a file. The machine has run, so what it cost is kept to be
 * settled then (settleKeeping); any other (already closed, invalid) never will.
 */
const STILL_OWED = new Set(["BUDGET_UNAVAILABLE", "BUDGET_UNREADABLE", "BUDGET_UNRECORDED"]);

/**
 * Settles the real cost of a leased machine stopped after its run (a machine
 * the run could not show deleted, or a run whose process died) against the
 * reservations its lease names, each payer at its share. A lease without one,
 * or a reservation already closed, settles nothing and says why. `word` is
 * the operator's, and no file says it: what they say was billed is counted as
 * they say it, and the line says so beside what the lease's price comes to.
 */
export async function settleLeftover(libraryRoot: string, lease: Lease, report: StopReport, word?: OperatorWord): Promise<LeftoverSettlement> {
  const spends = leaseSpends(lease);
  if (spends.length === 0) return { settled: false, reason: "the lease names no reservation (started by an older studio, or not by a tool)" };
  const one = async (spend: LeaseSpend): Promise<LeftoverSettlement> => {
    const due = await dueOf(libraryRoot, spend, lease, report, word);
    if ("reason" in due) return { settled: false, ledger: spend.unit, reserveId: spend.reserveId, ...due };
    const { reservation, share, note, worked } = due;
    const isShared = reservation?.detail?.share !== undefined;
    const result = await settleSpend(due.ledgerDir, {
      root: libraryRoot,
      episode: spend.episode, actor: word ? "human" : runActor(), correlationId: runStep(), reserveId: spend.reserveId,
      cost: { currency: "USD", micros: toMicros(due.cost * share) }, basis: note || word?.gone ? "estimate" : "provider", providerRequestId: lease.id,
      detail: {
        type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(due.seconds * 10) / 10,
        pricePerHour: due.pricePerHour, cost: due.cost, lease: lease.id, ok: false, stoppedAfterRun: true,
        ...(isShared ? { share, batchCost: due.cost } : {}), ...(note ? { heldTo: note } : {}), ...(word?.billed !== undefined ? { billed: "as the operator says" } : {}), ...(word?.gone ? { gone: "as the operator says: its provider did not" } : {}), ...(worked !== undefined ? { worked } : {}),
      },
    });
    return result.ok
      ? { settled: true, ledger: spend.unit, reserveId: spend.reserveId, cost: due.cost, ...(note ? { note } : {}) }
      : { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: result.reason, ...(STILL_OWED.has(result.code) ? { retry: true } : {}) };
  };
  if (spends.length === 1) return one(spends[0]!);
  const parts: LeftoverSettlement[] = [];
  for (const spend of spends) parts.push(await one(spend));
  const failed = parts.filter((x) => !x.settled);
  const notes = [...new Set(parts.flatMap((x) => x.note ?? []))];
  const costs = parts.flatMap((x) => x.cost ?? []);
  return {
    ...(notes.length > 0 ? { note: notes.join("; ") } : {}), ...(costs.length > 0 ? { cost: Math.max(...costs) } : {}),
    settled: failed.length === 0, ledger: parts.map((x) => x.ledger).join(", "),
    ...(failed.length > 0 ? { reason: failed.map((x) => `${x.ledger}: ${x.reason}`).join("; ") } : {}),
    ...(failed.some((x) => x.retry) ? { retry: true } : {}),
    ...(failed.length > 0 && failed.every((x) => x.before) ? { before: true } : {}),
    ...(failed.some((x) => x.unpriced) ? { unpriced: true } : {}),
    parts,
  };
}

/** A stopped machine whose cost is not settled everywhere yet, kept until it is: its lease's meta.spend names what is left. */
export interface UnsettledStop {
  lease: Omit<Lease, "file">;
  /** What the machine lived; absent while its stop is under way (or if the process died during it). */
  report?: StopReport;
  at: string;
}

const unsettledFile = (libraryRoot: string, id: string) => recordAt(libraryRoot, UNSETTLED_RELATIVE, id);
const writeUnsettled = (libraryRoot: string, record: UnsettledStop): void => writeRecord(unsettledFile(libraryRoot, record.lease.id), record);
/** Takes a machine's unsettled record away: once its cost is written, or when its stop failed and its lease still says all. */
export const forgetUnsettled = (libraryRoot: string, id: string): void => rmSync(unsettledFile(libraryRoot, id), { force: true });

/** Every stopped machine whose cost is still to settle (UNSETTLED_RELATIVE), oldest first; and what is there and cannot be read. */
export function readUnsettled(libraryRoot: string): Records<UnsettledStop> {
  const { found, problems } = readRecords<UnsettledStop>(libraryRoot, UNSETTLED_RELATIVE, (value) =>
    typeof value?.lease?.id === "string" && typeof value.at === "string" && (value.report === undefined || (value.report !== null && typeof value.report === "object")));
  return { found: found.sort((a, b) => a.at.localeCompare(b.at)), problems };
}

/**
 * Settles what a stopped machine lived against the reservations its lease
 * names, and keeps on disk what could not be settled: a payer whose ledger
 * was locked or not writable stays in the machine's unsettled record (the
 * lease itself is gone with the machine), for settleUnsettled to retry. Every
 * other payer is settled once, never again.
 */
async function settleKeeping(libraryRoot: string, lease: Omit<Lease, "file">, report: StopReport): Promise<LeftoverSettlement> {
  const full = { ...lease, file: "" } as Lease;
  const budget = await settleLeftover(libraryRoot, full, report);
  const spends = leaseSpends(full);
  const parts = budget.parts ?? [budget];
  const left = spends.filter((spend) => parts.some((p) => p.reserveId === spend.reserveId && !p.settled && p.retry));
  if (left.length === 0) {
    forgetUnsettled(libraryRoot, lease.id);
    return budget;
  }
  const meta = (lease.meta ?? {}) as Record<string, unknown>;
  writeUnsettled(libraryRoot, { lease: { ...lease, meta: { ...meta, spend: Array.isArray(meta.spend) ? left : left[0] } }, report, at: new Date().toISOString() });
  return budget;
}

/**
 * Stops a leased machine (`stop`: stopRented, which removes the lease once it
 * is gone) and settles its real cost against the reservations the lease
 * names, without ever losing them: the unsettled record is written before the
 * stop and kept until every payer's settlement is written. A stop that fails
 * leaves the lease as it was, and no record.
 */
export async function stopAndSettle(libraryRoot: string, lease: Lease, stop: () => Promise<StopReport>): Promise<{ report: StopReport; budget: LeftoverSettlement }> {
  const { file: _file, ...body } = lease;
  const at = new Date().toISOString();
  writeUnsettled(libraryRoot, { lease: body, at });
  let report: StopReport;
  try {
    report = await stop();
  } catch (e) {
    forgetUnsettled(libraryRoot, lease.id);
    throw e;
  }
  writeUnsettled(libraryRoot, { lease: body, report, at });
  return { report, budget: await settleKeeping(libraryRoot, body, report) };
}

/** What to do, for a tool's message as for the operator's, about a lease whose machine they saw gone in its provider's console, when no stop can be asked. */
export const goneCommand = (lease: Pick<Lease, "id">): string => `ask the operator to run \`sergio machines gone ${shellQuote(lease.id)}\`, which closes its lease and settles what it cost`;

/** Tries again to settle a stopped machine's unsettled record (its machine already gone). */
export async function settleUnsettled(libraryRoot: string, record: UnsettledStop): Promise<LeftoverSettlement> {
  if (!record.report) {
    throw new Error(`${record.lease.machine} (${record.lease.id}) was being stopped when its process ended: what it lived is unknown. ` +
      `Look it up in ${record.lease.provider}'s console, settle its reservations by hand, then remove ${unsettledFile(libraryRoot, record.lease.id)}`);
  }
  return settleKeeping(libraryRoot, record.lease, record.report);
}

/** Errors that mean no machine was ever created: nothing was billed. */
const NEVER_STARTED = new Set(["no-capacity", "over-price", "no-credentials", "unknown-provider", "not-rented", "no-machine", "bad-machines-file"]);
/** Errors that mean so only while no lease was written: with one, a machine may exist. */
const NEVER_STARTED_UNLEASED = new Set(["time-limit", "interrupted", "host-refused", "refused-argument"]);

/**
 * Whether a rented start's error means nothing was made, so nothing billed
 * and its reservation is released: a start the provider refused, or, before
 * any lease was written, a time limit or a signal (both wait for a create in
 * flight, so with no lease nothing was made) or a request refused here; or one
 * its provider's own answer refused, or that failed before a machine was asked
 * for (`madeNothing`). Never one of which the answer to a launch was lost,
 * whatever refused it after.
 */
export function nothingMade(e: unknown, made: boolean): boolean {
  return e instanceof MachineError && e.madeNothing !== false && (NEVER_STARTED.has(e.code) || (!made && (e.madeNothing === true || NEVER_STARTED_UNLEASED.has(e.code))));
}
