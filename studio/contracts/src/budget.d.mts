// Type declarations for the spend ledger (avg-91o).
// Kept alongside budget.mjs so TypeScript consumers — the runtime, the
// gateway, Pi's tools — get the same contract it relies on at runtime.

import type { JournalActor, JournalEvent } from "./journal.mjs";
import type { ModelBinding } from "../bindings/ts/model-profile.ts";

/** Money as the contracts count it: integer millionths of an ISO currency. */
export interface Money {
  currency: string;
  micros: number;
}

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

/** A budget as settings.yaml declares it. */
export interface BudgetEnvelope {
  currency: string;
  limitMicros: number;
  warnAtMicros: number | null;
}

export type BudgetLevel = "episode" | "series" | "channel" | "shot" | "scene" | "film";

export interface LegacySpend {
  byCurrency: Record<string, number>;
  costed: number;
  uncosted: number;
}

export interface OpenReservation {
  reserveId: string;
  capability: string;
  provider: string;
  profile?: string;
  purpose?: string;
  estimate: Money;
  /** False when no price was known and the estimate is a placeholder 0. */
  priced: boolean;
  /** What the call was, beyond its price: a rented machine's provider, type, region, job, units. */
  detail?: Record<string, unknown>;
  at: string;
}

/** A rented machine's run in the ledger (capability RENTED_MACHINE_CAPABILITY). */
export interface RentedMachineSpend {
  reserveId: string;
  provider: string;
  purpose?: string;
  status: "open" | "settled" | "released";
  estimate: Money;
  cost?: Money;
  basis?: "provider" | "estimate";
  at: string;
  /** The reservation's detail with the settlement's over it: machine, type, region, seconds, pricePerHour, job, units, unit, lease. */
  detail: Record<string, unknown>;
}

export interface BudgetState {
  /** The budget's currency; with no budget, the first one the ledger saw. */
  currency: string | null;
  limitMicros: number | null;
  warnAtMicros: number | null;
  /** Settled costs, plus costs older productions wrote into assets/manifest.json. */
  spentMicros: number;
  /** Open reservations: estimates of calls that were never settled or released. */
  reservedMicros: number;
  committedMicros: number;
  remainingMicros: number | null;
  warn: boolean;
  exhausted: boolean;
  counts: {
    settled: number;
    /** Settled at the estimate, because the provider reported no cost. */
    estimated: number;
    released: number;
    open: number;
    /** Calls made with no known price; their spend is unknown, not zero. */
    unpriced: number;
  };
  open: OpenReservation[];
  legacy: { micros: number; costed: number; uncosted: number } | null;
  /** Every rented machine's run, open or closed. */
  rentedMachines: RentedMachineSpend[];
  /** Amounts in a currency other than `currency`, never summed into it. */
  otherCurrencies?: Record<string, number>;
}

export type LedgerRefusalCode =
  | "BUDGET_INVALID" | "BUDGET_CURRENCY" | "BUDGET_UNPRICED" | "BUDGET_EXCEEDED"
  | "BUDGET_UNRECORDED" | "BUDGET_UNAVAILABLE" | "BUDGET_UNREADABLE" | "BUDGET_NOT_OPEN";

/** Whose file cannot be read, and which, by its path inside the library: the `details` of a `BUDGET_UNREADABLE`, wherever it is answered. */
export interface BudgetFileAtFault { level: BudgetLevel | "library"; file: string }

export type LedgerResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; code: LedgerRefusalCode; reason: string; details?: BudgetFileAtFault };

export declare const PAID_CAPABILITIES: readonly string[];
export declare const BUDGET_LOCK_RESOURCE: "budget";
export declare const RENTED_MACHINE_CAPABILITY: "machine.rent";
export declare const LIBRARY_LEDGER_REF: Readonly<EpisodeRef>;
export declare function libraryLedgerDir(root: string): string;
export declare function resolveLibraryBudget(
  root: string,
  parse: (text: string) => unknown,
): Promise<{ envelope: BudgetEnvelope | null; from: "library" | null; ledgerDir: string }>;

export declare function newReserveId(now?: number): string;
export declare function toMicros(amount: number): number;
export declare function formatMoney(micros: number, currency: string | null): string;

export declare function envelopeFromSettings(doc: unknown): BudgetEnvelope | null;
/** The code of a budget that cannot be told until a person mends a file: asking again changes nothing. */
export declare const BUDGET_UNREADABLE: "BUDGET_UNREADABLE";
/** The code of a ledger another writer holds: the same request may go through in a moment. */
export declare const BUDGET_UNAVAILABLE: "BUDGET_UNAVAILABLE";
/** A file that says what may be spent, or what was, is there and cannot be read. Its message holds no path of the machine. */
export declare class BudgetUnreadable extends Error {
  code: "BUDGET_UNREADABLE";
  /** The level whose file it is; absent, as the two below, when who read a ledger did not say which library it is of. */
  level?: BudgetFileAtFault["level"];
  /** Its path inside the library. */
  file?: string;
  details?: BudgetFileAtFault;
}
/** Take what was spent before the ledger into the journal of the unit at `episodeDir`, where that is not done; with `always`, that there was nothing too. At once. Throws when the file cannot be read. */
export declare function carryOlder(episodeDir: string, episode: EpisodeRef, options?: { always?: boolean }): void;
/** What the text of a settings.yaml (null: there is none) says of a budget, in one spelling: null for nothing, `unreadable` when it cannot be told. */
export declare function budgetSaid(text: string | null, parse: (text: string) => unknown): string | null;
export declare function budgetSettingsFiles(root: string, ref: EpisodeRef): Array<{ file: string; level: BudgetLevel }>;
export declare function resolveBudgetEnvelope(
  root: string,
  ref: EpisodeRef,
  parse: (text: string) => unknown,
): Promise<{ envelope: BudgetEnvelope | null; from: BudgetLevel | null; ledgerDir: string }>;
/** The directory whose journal is a unit's spend ledger: the episode's own; in a film, the level that declares the budget (the film by default). */
export declare function budgetLedgerDir(root: string, ref: EpisodeRef, from?: BudgetLevel | null): string;

/** What `assets/manifest.json` says was spent before the ledger; null for nothing. Throws when the file is there and cannot be read. Asked until the journal says it (`spend-carried`, or `older` on the first reservation). */
export declare function readLegacySpend(episodeDir: string, opts?: { root?: string }): Promise<LegacySpend | null>;
export declare function deriveBudget(
  events: JournalEvent[],
  opts?: { envelope?: BudgetEnvelope | null; legacy?: LegacySpend | null },
): BudgetState;
/** Add a person's signed decision to a unit's journal: near its end it leaves the room counted for each reservation still open. Null when it did not land. */
export declare function appendDecision(episodeDir: string, event: Parameters<typeof import("./journal.mjs").appendJournalEvent>[1], options?: { told?: (why: import("./journal.mjs").JournalNotAdded) => void }): ReturnType<typeof import("./journal.mjs").appendJournalEvent>;
export declare function readBudget(episodeDir: string, opts?: { envelope?: BudgetEnvelope | null; /** The library the ledger is of: what names a file of it that cannot be read. */ root?: string }): Promise<BudgetState>;

/** A spend's ModelBinding: the model chosen for the call, and why it (ADR-0096). */
type Bound = ModelBinding | Readonly<Record<string, unknown>>;

/** What a ledger says of one reservation, and what it was for; null when it is not on it. Throws BudgetUnreadable. */
export declare function reservationIn(episodeDir: string, reserveId: string, opts?: { root?: string }): Promise<{ state: "open" | "settled" | "released"; purpose: string | null; estimate: Money | null } | null>;

export interface ReserveInput {
  episode: EpisodeRef;
  /** The library the ledger is of: what a refusal names a file of it by. Without it a ledger that cannot be read is refused all the same, with no `details`. */
  root?: string;
  actor?: JournalActor;
  /** The step the spend is part of: the run that asked for it (ADR-0088). */
  correlationId?: string;
  capability: string;
  provider: string;
  profile?: string;
  purpose?: string;
  estimate: Money;
  priced?: boolean;
  /** Why no price is known, for the refusal under a budget to say. */
  unpricedBecause?: string;
  envelope?: BudgetEnvelope | null;
  now?: () => number;
  detail?: Record<string, unknown>;
}

/** withSpend's: a reservation, and the model it is for, which the line that closes it says. */
export interface SpendInput extends ReserveInput {
  binding?: Bound | undefined;
}

interface CloseInput {
  episode: EpisodeRef;
  /** As in `ReserveInput`. */
  root?: string;
  actor?: JournalActor;
  /** The step the spend is part of: the run that asked for it (ADR-0088). */
  correlationId?: string;
  reserveId: string;
  now?: () => number;
  /** The model the call was for, and why it: said by the line, whether the call worked or not. */
  binding?: Bound | undefined;
}

/** What the line of a spend says of undoing what it paid for (ADR-0088). */
export declare const SPENT_FOR_GOOD: string;
/** From here on, this process reserves nothing: whoever asks is thrown `why` (ADR-0093). */
export declare function reserveNothingHere(why: string): void;
export declare function reserveSpend(episodeDir: string, input: ReserveInput): Promise<LedgerResult<{ reserveId: string }>>;
export declare function settleSpend(
  episodeDir: string,
  input: CloseInput & { cost: Money; basis: "provider" | "estimate"; providerRequestId?: string; detail?: Record<string, unknown> },
): Promise<LedgerResult>;
export declare function releaseSpend(episodeDir: string, input: CloseInput & { reason: string }): Promise<LedgerResult>;

export declare class SpendRefused extends Error {
  code: LedgerRefusalCode;
  details?: BudgetFileAtFault;
  constructor(reason: string, code: LedgerRefusalCode, details?: BudgetFileAtFault);
}

export interface SpendCall {
  reserveId: string;
  /** The request is about to leave: from here a failure may have been billed. */
  sending(): void;
  /** The provider answered with a refusal: it did no work. */
  refused(): void;
  /** The work may still be running and billing: a throw leaves the reservation open, to be settled by whoever stops it. */
  keepOpen(): void;
}

export declare function withSpend<T>(
  episodeDir: string,
  reservation: SpendInput,
  perform: (call: SpendCall) => Promise<{ value: T; cost?: Money | null; providerRequestId?: string; detail?: Record<string, unknown> }>,
  opts?: { onLedgerError?: (error: Error) => void },
): Promise<T>;
