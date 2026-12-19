// ---------------------------------------------------------------------------
// This process's rented runs, and stopping them when it ends (ADR-0060)
// ---------------------------------------------------------------------------
// The one record of the runs this process has in flight, and whether it is
// closing: kept here only, so runRented (rented.ts), a prepared image's build
// (rented-render.ts) and the operator's list (rented-admin.ts) read the same.
// ---------------------------------------------------------------------------

import { MachineError, stopOpenLeases, type ClosedLease, type Lease } from "@av/machines";
import { stopCommand } from "./rented-ledger.js";

// --- When the process ends ------------------------------------------------

/** A rented run of this process not yet settled: what stopRentedOnExit waits for, and names if it cannot. */
interface RunInFlight {
  machine: string;
  lease: Lease | null;
  /** Its reservations, "<ledger> <reserveId>", once made. */
  reserved: string[];
  done: Promise<void>;
}
const IN_FLIGHT = new Set<RunInFlight>();
/** Why this process is closing, once it is: no run starts after it. */
let closing: string | null = null;

/** How long an exit waits for a run whose machine is gone to settle its cost (a local write). */
export const RENTED_SETTLE_WAIT_MS = 30_000;
/** How long an exit waits when the machine is not shown gone yet (a second Ctrl-C while it is deleted): the run's reservation stays open. */
export const RENTED_LEAVE_WAIT_MS = 2_000;

export interface RentedClose {
  /** Every machine this process rented that was still running: stopped, or not and why. */
  closed: ClosedLease[];
  /** What may still be running or unsettled, one line each, naming its lease or reservation: to say on the way out. */
  left: string[];
}

/**
 * For a process about to end (the MCP server closing, Pi quitting): stops
 * every machine this process rented, through @av/machines' stopOpenLeases
 * (each run's work aborted, the machine deleted and its lease removed, the
 * run rejecting with `interrupted`), then waits (settleWaitMs at most) until
 * those runs have settled what each machine lived in its ledger. From the
 * first call on, no new run starts. A machine that cannot be shown deleted
 * keeps its lease and its reservation open: `left` names it, and how to stop
 * it. It never exits the process: await it, then exit.
 */
export async function stopRentedOnExit(reason: string, options: { settleWaitMs?: number } = {}): Promise<RentedClose> {
  closing ??= reason;
  const closed = await stopOpenLeases(reason);
  const waiting = [...IN_FLIGHT];
  if (waiting.length > 0) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(waiting.map((r) => r.done)), new Promise<void>((r) => (timer = setTimeout(r, options.settleWaitMs ?? RENTED_SETTLE_WAIT_MS)))]);
    clearTimeout(timer);
  }
  const left = [
    ...closed.filter((c) => !c.stopped).map((c) => `${c.machine}${c.id ? ` (${c.provider ?? "its provider"} ${c.id})` : ""} may still be running: ${c.problem ?? "it could not be shown deleted"}; ` +
      (c.file ? `its lease stays in ${c.file} and its reservation open until the operator stops it (${stopCommand(c.id)})` : `look for it in its provider's console`)),
    ...[...IN_FLIGHT].map((r) => `the run on ${r.machine}${r.lease ? ` (lease ${r.lease.id})` : ""} had not settled its cost when the process ended` +
      (r.reserved.length > 0 ? `: its reservation stays open (${r.reserved.join("; ")})` : "")),
  ];
  return { closed, left };
}

/**
 * Pi's session_shutdown and the MCP server's close (which emits it with no
 * reason): the process ends on "quit" or no reason, and every rented machine
 * is stopped (stopRentedOnExit); `say` gets what was stopped and what is
 * left. A session switch ("new", "resume", "fork") or a reload keeps the
 * process and its runs: null.
 */
export async function closeRentedOnShutdown(
  reason: string | undefined, say: (line: string, level: "info" | "error") => void = (line) => void process.stderr.write(`${line}\n`),
): Promise<RentedClose | null> {
  if (reason !== undefined && reason !== "quit") return null;
  const out = await stopRentedOnExit(reason === "quit" ? "Pi is quitting" : "the studio is closing");
  const stopped = out.closed.filter((c) => c.stopped).length;
  if (stopped > 0) say(`stopped ${stopped} rented machine${stopped > 1 ? "s" : ""} this process had started, each run's real cost settled in its ledger`, "info");
  for (const line of out.left) say(line, "error");
  return out;
}

/** What a run in flight tells stopRentedOnExit: its lease once made, its reservations once made. */
export interface InFlightRun {
  lease: Lease | null;
  /** "<ledger> <reserveId>", one per payer. */
  reserved: string[];
}

/**
 * Runs `run` as one of this process's rented runs (runRented's, and a
 * prepared image's build): refused once the process is closing; while it
 * runs, stopRentedOnExit waits for it to settle, or names what it left.
 */
export async function inFlight<T>(machine: string, run: (entry: InFlightRun) => Promise<T>): Promise<T> {
  if (closing) throw new MachineError("interrupted", `${closing}: no rented machine starts now (${machine} was not started, nothing reserved)`);
  let finish: () => void = () => undefined;
  const entry: RunInFlight = { machine, lease: null, reserved: [], done: new Promise<void>((r) => (finish = r)) };
  IN_FLIGHT.add(entry);
  try {
    return await run(entry);
  } finally {
    IN_FLIGHT.delete(entry);
    finish();
  }
}

/** Why this process is closing (stopRentedOnExit was called), or null: a run that has reserved and not started yet starts nothing then. */
export function rentedClosing(): string | null {
  return closing;
}

/** The leases this process's runs in flight hold: a lease of this process not among them is left. */
export function leasesInFlight(): Set<string> {
  return new Set([...IN_FLIGHT].map((r) => r.lease?.id).filter((id): id is string => id !== undefined));
}
