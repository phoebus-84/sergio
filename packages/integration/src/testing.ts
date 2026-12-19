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
// set, is refused. What they do is kept in `ledger`, for the test to read.
//
// A path is decided as the studio decides it, on its real place: a
// symbolic link that leads out of the unit is refused, one that stays in it
// is followed. Still looser than the studio: `read` does not hold the opened
// file to the one checked, the budget is the fake's, not a unit's settings,
// and the words of a budget's or a path's refusal are not the studio's.
//
// It is not the studio: the studio's own test runs the real services on a
// scratch library (studio/agent/tests/integration-services.test.ts).
// ---------------------------------------------------------------------------

import { readFile, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative as relativeTo, resolve, sep } from "node:path";
import type { Amount, PaidRequest, Spend, ToolCall, Unit, UnitToolCall } from "./index.js";

/** One line of the fake ledger. */
export type FakeLedgerEntry =
  | { type: "reserved"; request: PaidRequest }
  | { type: "settled"; request: PaidRequest; cost: Amount; basis: "provider" | "estimate"; providerRequestId?: string }
  | { type: "released"; request: PaidRequest; reason: string };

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
}

/** A call with fake services, and what they did. */
export type FakeCall<C> = C & { ledger: FakeLedgerEntry[] };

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

/** A call of a tool that works in no unit. */
export function fakeCall(options: FakeCallOptions = {}): FakeCall<ToolCall> {
  return {
    toolCallId: options.toolCallId ?? "call-1",
    signal: options.signal,
    onUpdate: options.onUpdate,
    services: { keys: fakeKeys(options) },
    ledger: [],
  };
}

/** A call of a tool that works in `unit` (a real folder: the tool writes into it). */
export function fakeUnitCall(unit: Unit, options: FakeUnitCallOptions = {}): FakeCall<UnitToolCall> {
  const ledger: FakeLedgerEntry[] = [];
  const spent = (): number => ledger.reduce((sum, e) => sum + (e.type === "settled" ? e.cost.amount : 0), 0);
  const open = (): number => {
    let total = 0;
    for (const e of ledger) if (e.type === "reserved") total += e.request.estimate.amount;
    for (const e of ledger) if (e.type !== "reserved") total -= e.request.estimate.amount;
    return total;
  };
  return {
    toolCallId: options.toolCallId ?? "call-1",
    signal: options.signal,
    onUpdate: options.onUpdate,
    unit,
    ledger,
    services: {
      keys: fakeKeys(options),
      paths: fakePaths(unit),
      money: {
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
            out = await perform({ sending: () => { phase = "sent"; }, refused: () => { phase = "refused"; } });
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
