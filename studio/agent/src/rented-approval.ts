// ---------------------------------------------------------------------------
// A rented run's cap, its time limit and the operator's approval (ADR-0060)
// ---------------------------------------------------------------------------
// The cap to ask for (the estimate and a margin, never under the start and a
// floor, and the machine's stop after it), the least cap that approves a run,
// the time limit a ceiling buys, the `approvedUsd` parameter every tool that
// can start a rented machine takes, and the check runRented (rented.ts) and
// the tools' own early checks make before anything is reserved.
//
// An approval is of a price: what is asked of a person names the machine's cap
// per hour as the machines file has it then. The terms that were asked are kept,
// a file each machine, and a run is held to them (ADR-0115): of a machine whose
// block of the file is another one by now, nothing starts, and it is asked again.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { Type } from "typebox";
import type { Machine } from "@av/machines";
import { readBudget, type BudgetEnvelope } from "@studio/contracts/src/budget.mjs";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import type { RentedEstimate } from "./rented-estimates.js";
import { APPROVALS_RELATIVE, readRecord, recordAt, writeRecord } from "./rented-records.js";

/** The cap to approve is the estimate and this share more: a slower machine of the same type, a slower image pull. */
export const RENTED_CAP_MARGIN = 0.25;
/** …and never less than the start plus this: a short job (a one-frame preview) is not killed while its program starts. */
export const RENTED_FLOOR_SECONDS = 300;

/** The longest a rented machine may live (@av/machines' MAX_LEASE_SECONDS, a day): a longer limit is refused at the start. */
export const RENTED_MAX_SECONDS = 86_400;

/** The most a stop waits for a create in flight before deleting the machine (withRentedMachine's holdWaitSeconds). */
export const RENTED_HOLD_WAIT_SECONDS = 120;
/** What a provider may take to show a machine deleted. */
export const RENTED_DELETE_SECONDS = 60;
/**
 * A machine is billed until it is shown deleted, not until its time limit:
 * the limit leaves this much of the ceiling for the stop (the hold, the
 * delete), so a run stopped at its limit still costs no more than its ceiling.
 */
export const RENTED_STOP_SECONDS = RENTED_HOLD_WAIT_SECONDS + RENTED_DELETE_SECONDS;

/** Dollars as an approval names them: rounded up to the cent, so the amount said is never under the amount meant. */
export const centsUp = (usd: number): number => Math.ceil(Math.round(usd * 1e6) / 1e4) / 100;

/**
 * How long the machine may be billed at the cap to ask for: the estimate and a
 * quarter, never under its start, overhead and RENTED_FLOOR_SECONDS; and the
 * stop after it (RENTED_STOP_SECONDS), which the time limit leaves out.
 */
export function suggestedCapSeconds(e: RentedEstimate): number {
  return Math.min(RENTED_MAX_SECONDS, Math.ceil(Math.max(e.seconds * (1 + RENTED_CAP_MARGIN), e.startSeconds + e.overheadSeconds + RENTED_FLOOR_SECONDS)) + RENTED_STOP_SECONDS);
}

/** The cap to ask the operator for, in dollars up to the cent: what the machine costs at its cap per hour for suggestedCapSeconds. */
export function suggestedCap(e: RentedEstimate): number {
  return Math.max(0.01, centsUp((suggestedCapSeconds(e) * e.pricePerHour) / 3600));
}

/**
 * The most seconds a run may last: what its ceiling (the approved cap, never
 * more than the budget allows; default: suggestedCap) buys at the machine's
 * cap per hour, less the stop (RENTED_STOP_SECONDS: the machine is billed
 * until it is shown deleted), and never more than RENTED_MAX_SECONDS. Past
 * it the work is stopped and the machine deleted (withRentedMachine's
 * maxSeconds): at any price up to the cap, the run costs no more than its
 * ceiling.
 */
export function rentedTimeLimit(e: RentedEstimate, ceilingUsd = suggestedCap(e)): number {
  const perSecond = e.pricePerHour / 3600;
  if (!(perSecond > 0)) return Math.min(RENTED_MAX_SECONDS, Math.max(1, Math.ceil(e.seconds)));
  // rounded to the millisecond first: floating point would give 179.99999999999997 for 180
  const bought = Math.floor(Math.round((ceilingUsd / perSecond) * 1000) / 1000);
  return Math.min(RENTED_MAX_SECONDS, Math.max(1, bought - RENTED_STOP_SECONDS));
}

/**
 * The least cap that approves a run: its estimate, and the stop after it
 * (RENTED_STOP_SECONDS at the machine's cap), which the time limit leaves
 * out of the ceiling. A cap of just the estimate would stop the machine
 * before the work it estimates is done.
 */
export function leastCap(e: RentedEstimate): number {
  return e.usd + (RENTED_STOP_SECONDS * e.pricePerHour) / 3600;
}

// ---------------------------------------------------------------------------
// The operator's approval (ADR-0060): checked here, for every tool
// ---------------------------------------------------------------------------

/** What every tool that can start a rented machine says of `approvedUsd` (pva_run_job too): one name, one meaning. */
export const APPROVED_USD_DESCRIPTION = "the cap in USD the operator approved for this run, after you told them the estimate and the cap";

/** The `approvedUsd` parameter of every tool that can start a rented machine. */
export const APPROVED_USD_PARAM = Type.Optional(Type.Number({
  exclusiveMinimum: 0,
  description: `${APPROVED_USD_DESCRIPTION[0]!.toUpperCase()}${APPROVED_USD_DESCRIPTION.slice(1)}. Only a rented machine needs it (a fixed workstation or local costs nothing per run); ` +
    "without it, or under the estimate and the machine's stop, nothing is started and the answer gives the estimate and the cap to ask for. A settings default may choose a rented machine, never approve it",
}));

/** Why a rented run did not start, and what to ask the operator: the tool's answer, not an error. */
export interface RentedApproval {
  started: false;
  /** `price-changed`: the machine is not as it was when a person was last asked about it. */
  approval: "needed" | "under-the-estimate" | "price-changed";
  machine: string;
  /** The machine's cap per hour: the most an hour can cost. */
  pricePerHour: number;
  /** Machines started together, when more than one. */
  machines?: number;
  /** What the run should cost and take (rounded up to the cent). */
  estimate: { usd: number; seconds: number; basis: RentedEstimate["basis"] };
  /** The cap to ask for: the most it may cost (rounded up to the cent), and how long each machine may then live. */
  cap: { usd: number; seconds: number };
  /** What the call carried, when it carried something under the estimate. */
  approvedUsd?: number;
  next: string;
}

/** Thrown by runRented (and the tools' own early checks) when the call carries no approval, or one under the estimate. Nothing was reserved or started. */
export class RentedApprovalNeeded extends Error {
  readonly code = "approval-needed";
  constructor(readonly answer: RentedApproval) {
    super(answer.next);
    this.name = "RentedApprovalNeeded";
  }
}

/** What a rented machine is by the machines file, in one word: another price, provider, type or image is another. */
export function termsOf(machine: Machine): string {
  return `sha256:${createHash("sha256").update(canonicalJson(machine.provision ?? null)).digest("hex")}`;
}

/** What a person was last asked to approve of a machine. */
interface Asked {
  machine: string;
  terms: string;
  pricePerHour: number;
  at: string;
}

/** Keep what a person is now told of these machines: the price they approve is this one. An answer is given though it cannot be kept, and that is said. */
export function noteAsked(libraryRoot: string, estimates: readonly RentedEstimate[]): void {
  for (const { machine, terms, pricePerHour } of new Map(estimates.map((e) => [e.machine, e])).values()) {
    if (terms === undefined) continue;
    try {
      writeRecord(recordAt(libraryRoot, APPROVALS_RELATIVE, machine), { machine, terms, pricePerHour, at: new Date().toISOString() } satisfies Asked);
    } catch (e) {
      console.warn(`rented approval: what was asked of ${machine} was not kept: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** The price a person was last asked about, of the first of these machines that is not as it was then; null when each is, or was never asked about. */
function changedSinceAsked(libraryRoot: string, estimates: readonly RentedEstimate[]): Asked | null {
  for (const { machine, terms } of estimates) {
    if (terms === undefined) continue;
    const asked = readRecord<Asked>(libraryRoot, recordAt(libraryRoot, APPROVALS_RELATIVE, machine), (value) => typeof value?.terms === "string" && typeof value.pricePerHour === "number");
    if (asked && asked.terms !== terms) return asked;
  }
  return null;
}

/**
 * Whether `approvedUsd` approves a run of these estimates (one per machine
 * started together): null when it does, else what to ask the operator, which
 * is kept as what they were asked. A number under the estimate, or none, never
 * starts anything; nor does one given for the machine at other terms.
 */
export function rentedApproval(libraryRoot: string, estimates: readonly RentedEstimate[], approvedUsd: number | undefined, what = "this run"): RentedApproval | null {
  if (estimates.length === 0) return null;
  const usd = estimates.reduce((n, e) => n + e.usd, 0);
  const least = estimates.reduce((n, e) => n + leastCap(e), 0);
  const given = typeof approvedUsd === "number" && Number.isFinite(approvedUsd) && approvedUsd > 0 ? approvedUsd : undefined;
  // a cent's millionth of slack: an amount said to the cent is not refused for floating point
  const isEnough = given !== undefined && given + 1e-9 >= least;
  const changed = isEnough ? changedSinceAsked(libraryRoot, estimates) : null;
  if (isEnough && !changed) return null;
  noteAsked(libraryRoot, estimates);
  const leastSaid = centsUp(least).toFixed(2);
  const first = estimates[0]!;
  const machine = [...new Set(estimates.map((e) => e.machine))].join(", ");
  const estimate = { usd: centsUp(usd), seconds: Math.round(Math.max(...estimates.map((e) => e.seconds))), basis: estimates.every((e) => e.basis === "measured") ? "measured" as const : "assumed" as const };
  const cap = { usd: centsUp(estimates.reduce((n, e) => n + suggestedCap(e), 0)), seconds: Math.max(...estimates.map((e) => rentedTimeLimit(e))) };
  const several = estimates.length > 1 ? `${estimates.length} rented ${machine} started together` : `the rented ${machine}`;
  const said = `${what} would start ${several} at up to $${first.pricePerHour}/h: about ${estimate.seconds} s and $${estimate.usd.toFixed(2)} (${estimate.basis}); ` +
    `the cap to ask for is $${cap.usd.toFixed(2)} (the machine is stopped once that is spent, after ${cap.seconds} s at most)`;
  const next = changed
    ? `Nothing was reserved or started: ${changed.machine} is not as it was when the operator was asked about it: at up to $${changed.pricePerHour}/h then, and now at up to $${first.pricePerHour}/h${changed.pricePerHour === first.pricePerHour ? ", with something else of its provision changed in the machines file" : ""}. ` +
      `${said[0]!.toUpperCase()}${said.slice(1)}. Tell the operator what changed, the estimate and the cap; once they approve it as it is now, call again with approvedUsd set to the cap they approved (at least $${leastSaid}).`
    : given === undefined
    ? `Nothing was reserved or started: ${said}. Tell the operator the estimate and the cap; once they approve, call again with the same arguments and approvedUsd set to the cap they approved (at least $${leastSaid}: the estimate and the machine's stop).`
    : `Nothing was reserved or started: approvedUsd $${given} is under $${leastSaid}, the estimate and the machine's stop. ${said[0]!.toUpperCase()}${said.slice(1)}. Ask the operator for a cap of at least $${leastSaid} (the estimate and the machine's stop), then call again with approvedUsd set to it.`;
  return {
    started: false, approval: changed ? "price-changed" : given === undefined ? "needed" : "under-the-estimate", machine, pricePerHour: first.pricePerHour,
    ...(estimates.length > 1 ? { machines: estimates.length } : {}), estimate, cap, ...(given !== undefined ? { approvedUsd: given } : {}), next,
  };
}

/** Throws RentedApprovalNeeded unless `approvedUsd` approves these estimates. */
export function requireApproval(libraryRoot: string, estimates: readonly RentedEstimate[], approvedUsd: number | undefined, what?: string): void {
  const asked = rentedApproval(libraryRoot, estimates, approvedUsd, what);
  if (asked) throw new RentedApprovalNeeded(asked);
}

/** A tool's answer for a run that waits for the operator's approval (not an error); null for any other throw. */
export function approvalAnswer(e: unknown): { content: { type: "text"; text: string }[]; details: Record<string, unknown> } | null {
  if (!(e instanceof RentedApprovalNeeded)) return null;
  return { content: [{ type: "text", text: JSON.stringify(e.answer, null, 2) }], details: e.answer as unknown as Record<string, unknown> };
}

/** Who pays for a run, as runRented resolves it: the budget, the ledger and the share of the run. */
interface Payer {
  envelope: BudgetEnvelope | null;
  ledgerDir: string;
  share: number;
}

/**
 * A run's ceiling: what it may cost at most, so what is reserved and what
 * sets its time limit. The approved cap, but never more than any payer's
 * budget has left for its share; never under the least cap (leastCap: the
 * estimate and the stop; a budget that cannot take even that refuses the
 * reservation, as before).
 */
export async function rentedCeiling(libraryRoot: string, payers: readonly Payer[], leastUsd: number, approvedUsd: number): Promise<{ usd: number; budgetBound: boolean }> {
  let room = Infinity;
  for (const p of payers) {
    // a budget in another currency refuses a USD reservation itself
    if (!p.envelope || p.envelope.currency !== "USD") continue;
    const budget = await readBudget(p.ledgerDir, { envelope: p.envelope, root: libraryRoot });
    const remaining = Math.max(0, p.envelope.limitMicros - budget.committedMicros) / 1e6;
    room = Math.min(room, p.share > 0 ? remaining / p.share : Infinity);
  }
  const usd = Math.max(leastUsd, Math.min(approvedUsd, room));
  return { usd, budgetBound: room < approvedUsd };
}
