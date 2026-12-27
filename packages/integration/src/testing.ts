// ---------------------------------------------------------------------------
// @av/integration/testing: a call with fake services, for an integration's tests
// ---------------------------------------------------------------------------
// An integration's tests never start the studio. This hands a tool a call
// whose services keep the contract of the studio's, in memory: money is
// reserved before `perform`; an estimate that is not a finite, non-negative
// amount, one in another currency than the budget's, or one over the budget
// is refused before `perform`; it is released when nothing was sent or the
// provider refused, settled otherwise, at the provider's cost when that is
// one; a path that leaves the unit is refused; a key not declared, or not
// set, is refused. A rented machine is not started without an approved cap
// of at least the estimate and the machine's stop (the error says the cap to
// ask for); the cap, within the budget, is reserved before it starts; the
// machine is cut at what the cap buys, deleted whatever happens, and settled
// at what it lived. What they do is kept in `ledger` and `machines`, for the
// test to read.
//
// A path is decided as the studio decides it, on its real place: a
// symbolic link that leads out of the unit is refused, one that stays in it
// is followed. Still looser than the studio: `read` does not hold the opened
// file to the one checked, the budget is the fake's, not a unit's settings,
// and the words of a budget's or a path's refusal are not the studio's. A
// rented machine's estimate is the integration's guess alone (the studio's
// measured runs are not), its cap to ask for is simpler than the studio's,
// and it lives `seconds` of a fake clock: nothing waits.
//
// It is not the studio: the studio's own test runs the real services on a
// scratch library (studio/agent/tests/integration-services.test.ts).
// ---------------------------------------------------------------------------

import { mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative as relativeTo, resolve, sep } from "node:path";
import {
  type FileService,
  RENTED_APPROVAL_NEEDED,
  type Amount, type PaidRequest, type RentedEstimate, type RentedOutcome, type RentedRequest, type RentedService, type RentedSession, type RentedWork,
  type Spend, type ToolCall, type Unit, type UnitToolCall,
} from "./index.js";

/** One line of the fake ledger. */
export type FakeLedgerEntry =
  | { type: "reserved"; request: PaidRequest }
  | { type: "settled"; request: PaidRequest; cost: Amount; basis: "provider" | "estimate"; providerRequestId?: string }
  | { type: "released"; request: PaidRequest; reason: string };

/** What a fake rented machine did: started, then deleted, whatever happened between. */
export type FakeMachineEntry =
  | { type: "started"; machine: string; lease: string }
  | { type: "deleted"; machine: string; lease: string; seconds: number };

/** A rented machine of the fake machines file. */
export interface FakeRentedMachine {
  provider?: string;
  roles?: string[];
  /** Its cap: the most an hour may cost, in USD. */
  maxPerHour: number;
  /** What an hour of it costs once rented; default the cap. */
  pricePerHour?: number;
  type?: string;
  region?: string;
}

/** What a command on a fake rented machine answers. */
export type FakeExec = (command: string, input: Parameters<RentedSession["exec"]>[1]) => Promise<{ code: number; stdout: string; stderr: string }> | { code: number; stdout: string; stderr: string };

export interface FakeRentedOptions {
  machines: Record<string, FakeRentedMachine>;
  /** Default: exit 0, nothing said. */
  exec?: FakeExec;
  /**
   * The unit has no budget of its own (a source): as the studio does, its
   * runs are paid from the library's ledger, recorded in `call.libraryLedger`
   * and named "library", never in the unit's `ledger` or held to `budget`
   * (the fake library has no budget).
   */
  library?: boolean;
  /** How long a run's machine lives, in seconds; default the estimate's. Past what the cap buys, the run is cut there. */
  seconds?: number | ((estimate: RentedEstimate) => number);
}

export interface FakeCallOptions {
  toolCallId?: string;
  signal?: AbortSignal;
  onUpdate?: (update: unknown) => void;
  /** The values of the keys that are set. */
  keys?: Record<string, string>;
  /** The keys the integration declared; omitted, every name is declared. */
  declared?: readonly string[];
}

export interface FakeUnitCallOptions extends FakeCallOptions {
  /** What the unit may spend, all calls together; omitted, no budget. */
  budget?: Amount;
  /** The rented machines `services.rented` knows; omitted, none. */
  rented?: FakeRentedOptions;
}

/** Seconds a stop takes (the studio's hold and delete): the time limit leaves them out of what the cap buys. */
export const FAKE_RENTED_STOP_SECONDS = 180;

const cents = (usd: number): number => Math.ceil(Math.round(usd * 1e6) / 1e4) / 100;

/** A call with fake services, and what they did: money in `ledger` (the library's rented runs, for a unit with none, in `libraryLedger`), rented machines in `machines`. */
export type FakeCall<C> = C & { ledger: FakeLedgerEntry[]; libraryLedger: FakeLedgerEntry[]; machines: FakeMachineEntry[] };

function fakeKeys(options: FakeCallOptions) {
  return {
    async get(name: string): Promise<string> {
      if (options.declared && !options.declared.includes(name)) throw new Error(`the integration did not declare the key ${name}`);
      // The keys given, and nothing every object inherits (constructor, toString…).
      const value = options.keys && Object.hasOwn(options.keys, name) ? options.keys[name] : undefined;
      if (!value) throw new Error(`${name} env var not set`);
      return value;
    },
  };
}

/** A path with every link resolved, whether or not it is there yet: the real path of its nearest ancestor that is, then the rest. */
async function realPathOf(target: string, depth = 0): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || depth > 32) return target;
    const link = await readlink(target).catch(() => null);
    const parent = dirname(target);
    // A link's target is read from the real folder the link is in: its `..` climbs from there.
    if (link !== null) return realPathOf(resolve(await realPathOf(parent, depth + 1), link), depth + 1);
    return parent === target ? target : join(await realPathOf(parent, depth + 1), basename(target));
  }
}

const outsideOf = (dir: string, full: string): boolean => {
  const rel = relativeTo(dir, full);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
};

/** The fake unit's paths: refused by their text, then by their real place. */
function fakePaths(unit: Unit) {
  const inside = async (relative: string): Promise<string> => {
    const full = resolve(unit.dir, relative);
    if (!relative || relative.includes("..") || outsideOf(resolve(unit.dir), full)) throw new Error(`Path "${relative}" escapes the unit`);
    const real = await realPathOf(full);
    const realDir = await realPathOf(resolve(unit.dir));
    if (outsideOf(realDir, real)) throw new Error(`Path "${relative}" escapes the unit through a symbolic link`);
    // As the studio gives it: links below the unit's folder resolved, under the folder as it was given.
    return join(resolve(unit.dir), relativeTo(realDir, real));
  };
  return { inside, read: async (relative: string): Promise<Buffer> => readFile(await inside(relative)) };
}

/** What is being made now, by its place: of one process, where the studio's is of every one of the machine. */
const making = new Set<string>();

/** The fake unit's files: written at their place, with no history kept. */
function fakeFiles(paths: ReturnType<typeof fakePaths>, unit: Unit): FileService {
  return {
    async put(files) {
      const placed = [];
      for (const file of files) placed.push({ file, at: await paths.inside(file.path) });
      for (const { file, at } of placed) {
        await mkdir(dirname(at), { recursive: true });
        if (file.temporary !== undefined) await rename(file.temporary, at);
        else await writeFile(at, file.content!);
      }
    },
    async alone(relative, work) {
      const at = await paths.inside(relative);
      if (making.has(at)) throw new Error(`${relative} is being made by another call`);
      making.add(at);
      try { return await work(); } finally { making.delete(at); }
    },
    async making(work) {
      await mkdir(resolve(unit.dir), { recursive: true });
      const folder = await mkdtemp(join(resolve(unit.dir), ".making-"));
      try {
        return await work(folder);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

/** A call of a tool that works in no unit. */
export function fakeCall(options: FakeCallOptions = {}): FakeCall<ToolCall> {
  return {
    toolCallId: options.toolCallId ?? "call-1",
    signal: options.signal,
    onUpdate: options.onUpdate,
    services: { keys: fakeKeys(options) },
    ledger: [],
    libraryLedger: [],
    machines: [],
  };
}

/**
 * The fake rented door: the contract of the studio's, on a fake clock and the fake ledger.
 * It cannot tell what kind of unit the call is in: without `rented.library` it pays from the
 * unit's budget, as the studio does for an episode. A test of a tool in a unit with no budget
 * of its own (a source) sets `rented.library`, or it sees a ledger the studio will not use.
 */
function fakeRented(
  unit: Unit, options: FakeUnitCallOptions, unitLedger: FakeLedgerEntry[], libraryLedger: FakeLedgerEntry[], machines: FakeMachineEntry[], unitRoom: () => number, signal: AbortSignal | undefined,
): RentedService {
  const rented = options.rented ?? { machines: {} };
  // Who pays, as the studio decides it: the unit, or for a unit with no budget of its own the library.
  const ledger = rented.library ? libraryLedger : unitLedger;
  const room = rented.library ? () => Infinity : unitRoom;
  const ledgerName = rented.library ? "library" : unit.label;
  let leases = 0;
  const machineOf = (name: string): FakeRentedMachine => {
    const m = Object.hasOwn(rented.machines, name) ? rented.machines[name] : undefined;
    if (!m) throw new Error(`there is no rented machine "${name}"`);
    return m;
  };
  const estimate = async (work: RentedWork): Promise<RentedEstimate> => {
    const m = machineOf(work.machine);
    const overheadSeconds = Math.max(0, work.assumed.overheadSeconds ?? 0);
    const workSeconds = work.units * work.assumed.secondsPerUnit;
    const seconds = work.assumed.startSeconds + overheadSeconds + workSeconds;
    return {
      machine: work.machine, job: work.job, units: work.units, startSeconds: work.assumed.startSeconds, overheadSeconds, workSeconds, seconds,
      pricePerHour: m.maxPerHour, usd: (seconds * m.maxPerHour) / 3600, basis: "assumed",
    };
  };
  const leastCap = (e: RentedEstimate) => e.usd + (FAKE_RENTED_STOP_SECONDS * e.pricePerHour) / 3600;
  const limitOf = (e: RentedEstimate, ceiling: number) => Math.max(1, Math.floor((ceiling * 3600) / e.pricePerHour) - FAKE_RENTED_STOP_SECONDS);
  return {
    async machine(name) {
      const m = machineOf(name);
      return { name, provider: m.provider ?? "fake", roles: [...(m.roles ?? [])], maxPerHour: m.maxPerHour };
    },
    estimate,
    describe: (e, unitName = "units") => `${e.machine}: about ${Math.round(e.seconds)} s for ${e.units} ${unitName}, about $${e.usd.toFixed(3)} at its cap of $${e.pricePerHour}/h`,
    async run<T>(request: RentedRequest, work: (session: RentedSession) => Promise<T>): Promise<RentedOutcome<T>> {
      const m = machineOf(request.machine);
      const e = await estimate(request);
      const least = leastCap(e);
      const approved = request.approvedUsd;
      // The approval first: without it nothing is reserved or started, and the error says the cap to ask for.
      if (typeof approved !== "number" || !Number.isFinite(approved) || approved <= 0 || approved + 1e-9 < least) {
        const cap = { usd: Math.max(0.01, cents(least * 1.25)), seconds: 0 };
        cap.seconds = limitOf(e, cap.usd);
        const answer = {
          started: false, approval: approved === undefined ? "needed" : "under-the-estimate", machine: request.machine, pricePerHour: e.pricePerHour,
          estimate: { usd: cents(e.usd), seconds: Math.round(e.seconds), basis: e.basis }, cap, ...(approved !== undefined ? { approvedUsd: approved } : {}),
          next: `Nothing was reserved or started: ask the operator for a cap of at least $${cents(least).toFixed(2)}, then call again with approvedUsd set to it`,
        };
        throw Object.assign(new Error(answer.next), { code: RENTED_APPROVAL_NEEDED, answer });
      }
      // The ceiling: the approved cap, never more than the budget has left; a budget that cannot take the least cap refuses.
      if (!rented.library && options.budget && options.budget.currency !== "USD") {
        throw new Error(`The budget is in ${options.budget.currency} and this call is priced in USD; they cannot be compared, so it was not reserved`);
      }
      const left = room();
      if (left + 1e-9 < least) throw new Error(`over the budget: the run needs at least ${least} USD, ${left} left`);
      const ceiling = Math.min(approved, left);
      const limitSeconds = limitOf(e, ceiling);
      const paid: PaidRequest = {
        capability: "rented-machine", provider: m.provider ?? "fake", model: request.machine,
        purpose: `${request.job} ×${request.units} ${request.unitName ?? "units"} on ${request.machine}`, estimate: { amount: ceiling, currency: "USD" },
      };
      if (signal?.aborted) throw new Error(`cancelled: ${request.machine} was not started, nothing reserved`);
      ledger.push({ type: "reserved", request: paid });
      const lease = `fake-lease-${++leases}`;
      const price = m.pricePerHour ?? m.maxPerHour;
      machines.push({ type: "started", machine: request.machine, lease });
      request.onLog?.(`${request.machine} is up (${lease})`);
      const stop = new AbortController();
      const onAbort = () => stop.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      const asked = typeof rented.seconds === "function" ? rented.seconds(e) : (rented.seconds ?? e.seconds);
      const cut = asked > limitSeconds;
      const seconds = Math.min(asked, limitSeconds);
      let readyAt: number | undefined;
      const session: RentedSession = {
        lease: { id: lease, type: m.type ?? "fake-type", ...(m.region ? { region: m.region } : {}), pricePerHour: price },
        signal: stop.signal,
        ledger: ledgerName,
        async exec(command, input) {
          if (stop.signal.aborted || input?.signal?.aborted) throw new Error(`interrupted: ${command} was not run`);
          return (rented.exec ?? (() => ({ code: 0, stdout: "", stderr: "" })))(command, input);
        },
        ready: () => void (readyAt ??= Math.min(seconds, e.startSeconds)),
      };
      let result: T | undefined;
      let failure: unknown;
      try {
        // a run its cap cannot buy: the work is stopped at the limit, whatever it does then
        if (cut) stop.abort(new Error("time-limit"));
        result = await work(session);
      } catch (error) {
        failure = error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
      if (cut) failure = Object.assign(new Error(`${request.machine} ran past what its ceiling of $${ceiling} buys (${limitSeconds} s)`), { code: "time-limit" });
      // Deleted whatever happened, and settled at what it lived.
      const cost = (seconds * price) / 3600;
      machines.push({ type: "deleted", machine: request.machine, lease, seconds });
      ledger.push({ type: "settled", request: paid, cost: { amount: cost, currency: "USD" }, basis: "provider", providerRequestId: lease });
      if (failure !== undefined) {
        const said = `${request.machine} was deleted after ${Math.round(seconds)} s; it cost $${cost.toFixed(4)}, recorded in the ${ledgerName} ledger`;
        if (failure instanceof Error) {
          failure.message = `${failure.message} (${said})`;
          throw failure;
        }
        throw new Error(`${String(failure)} (${said})`);
      }
      return {
        result: result as T, machine: request.machine, provider: m.provider ?? "fake", type: session.lease.type, ...(m.region ? { region: m.region } : {}),
        lease, seconds, pricePerHour: price, cost, estimate: e, ...(readyAt !== undefined ? { startSeconds: readyAt } : {}),
        ledger: ledgerName, ceiling: { usd: ceiling, seconds: limitSeconds },
      };
    },
  };
}

/** A call of a tool that works in `unit` (a real folder: the tool writes into it). */
export function fakeUnitCall(unit: Unit, options: FakeUnitCallOptions = {}): FakeCall<UnitToolCall> {
  const paths = fakePaths(unit);
  const ledger: FakeLedgerEntry[] = [];
  const libraryLedger: FakeLedgerEntry[] = [];
  const machines: FakeMachineEntry[] = [];
  const spent = (): number => ledger.reduce((sum, e) => sum + (e.type === "settled" ? e.cost.amount : 0), 0);
  const open = (): number => {
    let total = 0;
    for (const e of ledger) if (e.type === "reserved") total += e.request.estimate.amount;
    for (const e of ledger) if (e.type !== "reserved") total -= e.request.estimate.amount;
    return total;
  };
  const room = (): number => (options.budget ? options.budget.amount - spent() - open() : Infinity);
  return {
    toolCallId: options.toolCallId ?? "call-1",
    signal: options.signal,
    onUpdate: options.onUpdate,
    unit,
    ledger,
    libraryLedger,
    machines,
    services: {
      keys: fakeKeys(options),
      paths,
      files: fakeFiles(paths, unit),
      models: { own: (when, model) => ({ when, model }) },
      rented: fakeRented(unit, options, ledger, libraryLedger, machines, room, options.signal),
      money: {
        async fetch(address: string, signal?: AbortSignal): Promise<Buffer> {
          // The studio's asks only over https, and at a public address.
          if (!/^https:\/\//i.test(address)) throw new Error(`${address.split("?")[0]} is not asked over https`);
          const answer = await fetch(address, signal ? { signal } : {});
          if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
          return Buffer.from(await answer.arrayBuffer());
        },
        async paid<T>(request: PaidRequest, perform: (spend: Spend) => Promise<{ value: T; cost?: Amount | null; providerRequestId?: string }>): Promise<T> {
          const budget = options.budget;
          // What the studio refuses before it reserves (toMicros, reserveSpend), in its words.
          const { amount, currency } = request.estimate;
          if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw new Error(`A price must be a non-negative number, not ${String(amount)}`);
          if (budget && currency !== budget.currency) {
            throw new Error(`The budget is in ${budget.currency} and this call is priced in ${currency}; they cannot be compared, so it was not reserved`);
          }
          if (budget && spent() + open() + request.estimate.amount > budget.amount + 1e-9) {
            throw new Error(`over the budget: ${request.estimate.amount} ${request.estimate.currency} asked, ${budget.amount - spent() - open()} left`);
          }
          ledger.push({ type: "reserved", request });
          let phase = "before" as "before" | "sent" | "refused";
          let out: { value: T; cost?: Amount | null; providerRequestId?: string };
          try {
            out = await perform({ reserveId: `rsv_${String(ledger.length).padStart(26, "0")}`, sending: () => { phase = "sent"; }, refused: () => { phase = "refused"; } });
          } catch (error) {
            if (phase === "sent") ledger.push({ type: "settled", request, cost: request.estimate, basis: "estimate" });
            else ledger.push({ type: "released", request, reason: String((error as Error)?.message ?? error) });
            throw error;
          }
          // A cost that is not one (negative, not a number) is no report, as in the studio (providerCost).
          const cost = out.cost && typeof out.cost.amount === "number" && Number.isFinite(out.cost.amount) && out.cost.amount >= 0 ? out.cost : null;
          ledger.push({
            type: "settled", request,
            cost: cost ?? request.estimate,
            basis: cost ? "provider" : "estimate",
            ...(out.providerRequestId ? { providerRequestId: out.providerRequestId } : {}),
          });
          return out.value;
        },
      },
    },
  };
}
