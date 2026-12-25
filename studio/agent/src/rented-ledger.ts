// ---------------------------------------------------------------------------
// What a lease owes its ledgers, and settling it after the run (ADR-0060)
// ---------------------------------------------------------------------------
// A rented run keeps in its machine's lease who pays (`meta.spend`) and which
// process rented it (`meta.process`). A machine that could not be shown
// deleted is settled here when it is stopped later (stopAndSettle), each
// payer at its share; a payer whose ledger cannot be written then is kept in
// .render/unsettled until it is (settleUnsettled).
// ---------------------------------------------------------------------------

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MachineError, shellQuote, type Lease, type StopReport } from "@av/machines";
import { readBudget, settleSpend, toMicros, type EpisodeRef } from "@studio/contracts/src/budget.mjs";
import { runActor, runStep } from "./run-context.js";

/** Machines stopped whose cost is not yet settled in every ledger their lease named (stopAndSettle). */
export const UNSETTLED_RELATIVE = join(".render", "unsettled");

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
}

/** Where a payer's ledger is, or null when the lease names one outside the library. */
function ledgerOf(libraryRoot: string, spend: LeaseSpend): string | null {
  const dir = resolve(libraryRoot, spend.ledger);
  const inside = relative(resolve(libraryRoot), dir);
  return inside.startsWith("..") || isAbsolute(inside) ? null : dir;
}

/**
 * The first payer of a lease whose share of `cost` is more than what is
 * reserved for it, in dollars, or null: a payer whose reservation is closed or
 * not there is settled nothing. A ledger that cannot be read throws.
 */
export async function aboveReserved(libraryRoot: string, lease: Lease, cost: number): Promise<{ unit: string; share: number; reserved: number } | null> {
  for (const spend of leaseSpends(lease)) {
    const dir = ledgerOf(libraryRoot, spend);
    if (!dir) continue;
    const open = (await readBudget(dir)).open.find((r) => r.reserveId === spend.reserveId);
    const share = cost * (spend.share ?? 1);
    if (open && toMicros(share) > open.estimate.micros) return { unit: spend.unit, share, reserved: open.estimate.micros / 1e6 };
  }
  return null;
}

/** Ledger refusals that may pass on a later try; any other (already closed, invalid) never will. */
const RETRYABLE = new Set(["BUDGET_UNAVAILABLE", "BUDGET_UNRECORDED"]);

/**
 * Settles the real cost of a leased machine stopped after its run (a machine
 * the run could not show deleted, or a run whose process died) against the
 * reservations its lease names, each payer at its share. A lease without one,
 * or a reservation already closed, settles nothing and says why.
 */
export async function settleLeftover(libraryRoot: string, lease: Lease, report: StopReport): Promise<LeftoverSettlement> {
  const spends = leaseSpends(lease);
  if (spends.length === 0) return { settled: false, reason: "the lease names no reservation (started by an older studio, or not by a tool)" };
  const one = async (spend: LeaseSpend): Promise<LeftoverSettlement> => {
    const ledgerDir = ledgerOf(libraryRoot, spend);
    if (!ledgerDir) return { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: `the lease's ledger ${spend.ledger} is outside the library` };
    const share = spend.share ?? 1;
    const result = await settleSpend(ledgerDir, {
      episode: spend.episode, actor: runActor(), correlationId: runStep(), reserveId: spend.reserveId,
      cost: { currency: "USD", micros: toMicros(report.cost * share) }, basis: "provider", providerRequestId: lease.id,
      detail: {
        type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(report.seconds * 10) / 10,
        pricePerHour: lease.pricePerHour, cost: report.cost, lease: lease.id, ok: false, stoppedAfterRun: true,
        ...(spend.share !== undefined ? { share: spend.share, batchCost: report.cost } : {}),
      },
    });
    return result.ok
      ? { settled: true, ledger: spend.unit, reserveId: spend.reserveId }
      : { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: result.reason, ...(RETRYABLE.has(result.code) ? { retry: true } : {}) };
  };
  if (spends.length === 1) return one(spends[0]!);
  const parts: LeftoverSettlement[] = [];
  for (const spend of spends) parts.push(await one(spend));
  const failed = parts.filter((x) => !x.settled);
  return {
    settled: failed.length === 0, ledger: parts.map((x) => x.ledger).join(", "),
    ...(failed.length > 0 ? { reason: failed.map((x) => `${x.ledger}: ${x.reason}`).join("; ") } : {}),
    ...(failed.some((x) => x.retry) ? { retry: true } : {}),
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

const unsettledFile = (libraryRoot: string, id: string) => join(libraryRoot, UNSETTLED_RELATIVE, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

function writeUnsettled(libraryRoot: string, record: UnsettledStop): void {
  const file = unsettledFile(libraryRoot, record.lease.id);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Every stopped machine whose cost is still to settle (UNSETTLED_RELATIVE), oldest first. */
export function readUnsettled(libraryRoot: string): UnsettledStop[] {
  const dir = join(libraryRoot, UNSETTLED_RELATIVE);
  if (!existsSync(dir)) return [];
  const found: UnsettledStop[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    try {
      const record = JSON.parse(readFileSync(join(dir, name), "utf-8")) as UnsettledStop;
      if (record?.lease && typeof record.lease.id === "string") found.push(record);
    } catch {
      // a record cut short is not one: list and stop skip it
    }
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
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
    rmSync(unsettledFile(libraryRoot, lease.id), { force: true });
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
    rmSync(unsettledFile(libraryRoot, lease.id), { force: true });
    throw e;
  }
  writeUnsettled(libraryRoot, { lease: body, report, at });
  return { report, budget: await settleKeeping(libraryRoot, body, report) };
}

/** The operator's command for a lease whose machine they saw gone in its provider's console, when no stop can be asked. */
export const goneCommand = (lease: Pick<Lease, "id">): string => `run \`sergio machines gone ${shellQuote(lease.id)}\`, which closes its lease and settles what it cost`;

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
 * any lease was written, a time limit, a signal (both wait for a create in
 * flight, so with no lease nothing was made) or a request refused here.
 */
export function nothingMade(e: unknown, made: boolean): boolean {
  return e instanceof MachineError && (NEVER_STARTED.has(e.code) || (!made && NEVER_STARTED_UNLEASED.has(e.code)));
}
