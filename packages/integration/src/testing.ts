// ---------------------------------------------------------------------------
// @av/integration/testing: a call with fake services, for an integration's tests
// ---------------------------------------------------------------------------
// An integration's tests never start the studio. This hands a tool a call
// whose services keep the contract of the studio's, in memory: money is
// reserved before `perform`, refused over a budget, released when nothing was
// sent or the provider refused, settled otherwise; a path that leaves the
// unit is refused; a key not declared, or not set, is refused. What they do
// is kept in `ledger`, for the test to read.
//
// It is not the studio: the studio's own test runs the real services on a
// scratch library (studio/agent/tests/integration-services.test.ts).
// ---------------------------------------------------------------------------

import { isAbsolute, join, relative as relativeTo, resolve } from "node:path";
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
      const value = options.keys?.[name];
      if (!value) throw new Error(`${name} env var not set`);
      return value;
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
      paths: {
        async inside(relative: string): Promise<string> {
          const full = resolve(unit.dir, relative);
          const rel = relativeTo(resolve(unit.dir), full);
          if (!relative || relative.includes("..") || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`Path "${relative}" escapes the unit`);
          return join(unit.dir, relative);
        },
      },
      money: {
        async paid<T>(request: PaidRequest, perform: (spend: Spend) => Promise<{ value: T; cost?: Amount | null; providerRequestId?: string }>): Promise<T> {
          const budget = options.budget;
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
          ledger.push({
            type: "settled", request,
            cost: out.cost ?? request.estimate,
            basis: out.cost ? "provider" : "estimate",
            ...(out.providerRequestId ? { providerRequestId: out.providerRequestId } : {}),
          });
          return out.value;
        },
      },
    },
  };
}
